import { ErrorCode } from '@directus/errors';
import { readUsers, realtime, RemoveEventHandler, WebSocketClient } from '@directus/sdk';
import {
	ACTION,
	Avatar,
	ClientID,
	ClientMessage,
	Color,
	focusesConflict,
	getFocusField,
	getPartFocus,
	Item,
	ITEM_FOCUS,
	PrimaryKey,
	ServerError,
	ServerMessage,
	WS_TYPE,
} from '@directus/types';
import {
	applyJsonListChange,
	isDetailedUpdateSyntax,
	isJsonListChange,
	isObject,
	type JsonListChange,
} from '@directus/utils';
import { debounce, isEmpty, isEqual, isMatch, throttle } from 'lodash-es';
import { computed, type ComputedRef, type InjectionKey, onBeforeUnmount, onMounted, ref, Ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { sdk as baseSDK, SdkClient } from '@/sdk';
import { useFieldsStore } from '@/stores/fields';
import { useNotificationsStore } from '@/stores/notifications';
import { usePermissionsStore } from '@/stores/permissions';
import { useRelationsStore } from '@/stores/relations';
import { useServerStore } from '@/stores/server';
import { useSettingsStore } from '@/stores/settings';
import type { ContentVersionMaybeNew } from '@/types/versions';
import { notify } from '@/utils/notify';

type InitMessage = Extract<ServerMessage, { action: typeof ACTION.SERVER.INIT }>;
type JoinMessage = Extract<ServerMessage, { action: typeof ACTION.SERVER.JOIN }>;
type LeaveMessage = Extract<ServerMessage, { action: typeof ACTION.SERVER.LEAVE }>;
type UpdateMessage = Extract<ServerMessage, { action: typeof ACTION.SERVER.UPDATE }>;
type FocusMessage = Extract<ServerMessage, { action: typeof ACTION.SERVER.FOCUS }>;
type DiscardMessage = Extract<ServerMessage, { action: typeof ACTION.SERVER.DISCARD }>;

type NonInitServerAction = Exclude<ServerMessage['action'], typeof ACTION.SERVER.INIT>;

type ServerMessageHandler<A extends ServerMessage['action']> = (
	message: Extract<ServerMessage, { action: A }>,
) => void | Promise<void>;

type MessageHandlerMap = {
	[A in NonInitServerAction]: ServerMessageHandler<A>;
};

const SESSION_COLOR_KEY = 'collab-color';

/** Users by id, shared by every room so a page with a room per block asks for each user once. Cleared on reconnect. */
const userInfos = new Map<string, Promise<CollabUserFields | undefined>>();

function readUserInfos(ids: string[]): Promise<(CollabUserFields | undefined)[]> {
	const missing = [...new Set(ids)].filter((id) => !userInfos.has(id));

	if (missing.length) {
		const request = sdk
			.request(
				readUsers({
					filter: { id: { _in: missing } },
					fields: ['id', 'first_name', 'last_name', { avatar: ['id', 'modified_on'] }],
				}),
			)
			.then((infos) => infos as CollabUserFields[]);

		for (const id of missing) {
			userInfos.set(
				id,
				request.then(
					(infos) => {
						const info = infos.find((candidate) => candidate.id === id);
						// A user not returned (e.g. not readable yet) is asked for again next time
						if (!info) userInfos.delete(id);
						return info;
					},
					() => {
						// A failed read is asked for again next time
						userInfos.delete(id);
						return undefined;
					},
				),
			);
		}
	}

	return Promise.all(ids.map((id) => userInfos.get(id)!));
}

const sdk: SdkClient & WebSocketClient<unknown> = baseSDK.with(
	realtime({
		authMode: 'strict',
		connect: false,
		reconnect: {
			delay: 10000 + Math.floor(Math.random() * 5000),
			retries: Infinity,
		},
	}),
);

export type CollabUser = {
	id: string;
	first_name?: string;
	last_name?: string;
	connection: ClientID;
	color: Color;
	avatar?: Avatar;
};

/** What a user read returns; nullable fields, unlike CollabUser */
type CollabUserFields = {
	id: string;
	first_name?: string | null;
	last_name?: string | null;
	avatar?: { id: string; modified_on: string } | null;
};

export type CollabFieldContext = {
	onFieldUpdate: (value: unknown) => void;
	onFieldUnset: () => void;
	onFocus: () => void;
	onBlur: () => void;
	focusedBy: Ref<CollabUser | undefined>;
	/** For a list in a JSON field: who's on each entry, by entry id */
	partsFocusedBy?: ComputedRef<Record<string, CollabUser>>;
	/** Focus one entry of the field's list, or let go of it */
	onPartFocus?: (id: string | number | null) => void;
	/** Send the field's new list along with the change that made it, so others' edits to other entries stay */
	onFieldPatch?: (value: unknown, patch: JsonListChange) => void;
};

/**
 * What a form field gives an interface that edits a list in a JSON field entry by entry, like the block builder.
 * Calling `enable` makes the field stop focusing as a whole, so people can work on different entries at once.
 */
export type CollabParts = {
	enable: () => void;
	focusedBy: ComputedRef<Record<string, CollabUser>>;
	focus: (id: string | number | null) => void;
	/** The change the next value the interface emits comes from */
	patch: (change: JsonListChange) => void;
};

export const COLLAB_PARTS: InjectionKey<CollabParts> = Symbol('collab-parts');

export type CollabContext = {
	update: (changes: Item) => void;
	focusedFields: string[];
	registerField: (field: string) => CollabFieldContext;
};

const activeRooms: Record<string, number> = {};

sdk.onWebSocket('message', async (message: ServerMessage | ServerError) => {
	if (message.action === ACTION.SERVER.ERROR) {
		// Ignore join messages to not show them when the item doens't exist
		if (message.trigger === 'join') return;

		notify({
			title: message.message,
			code: message.code,
			showReload: true,
		});

		return;
	}
});

export function useCollab(
	collection: Ref<string>,
	item: Ref<PrimaryKey | null>,
	version: Ref<ContentVersionMaybeNew | null>,
	initialValues: Ref<Item | null>,
	edits: Ref<Item>,
	getItem: (opts?: { silent?: boolean }) => Promise<void>,
	active?: Ref<boolean>,
	options: {
		/** Keep a focus on the item as a whole while no field has it, so others see who's on the item */
		focusItem?: Ref<boolean>;
		/** Replaces leaving for the collection page when someone deletes the item */
		onDelete?: () => void;
		/** Skips the "item updated" toast when someone saves */
		quiet?: boolean;
		/** A draft the item is edited in as part of another item, which gets it a room apart from the item's own */
		scope?: Ref<string | null>;
		/** The JSON entry this form edits inside the page room, e.g. blocks.ab12 */
		entry?: Ref<string | null>;
		/** Renderless page observers also receive path edits. Ordinary item forms must never save them. */
		observePaths?: boolean;
		localFields?: Set<string>;
	} = {},
): {
	update: (changes: Item) => void;
	clearCollidingChanges: () => void;
	users: Ref<CollabUser[]>;
	collabContext: CollabContext;
	connected: Ref<boolean | undefined>;
	collabCollision: Ref<{ from: Item; to: Item } | undefined>;
	discard: () => void;
	focused: Ref<Record<ClientID, string>>;
	connectionId: Ref<ClientID | null>;
} {
	const serverStore = useServerStore();
	const settingsStore = useSettingsStore();
	const notificationsStore = useNotificationsStore();
	const permissionsStore = usePermissionsStore();
	const relationsStore = useRelationsStore();
	const fieldsStore = useFieldsStore();
	const connected = ref<boolean | undefined>(undefined);
	const { t } = useI18n();

	function roomField(field: string) {
		return options.entry?.value ? `${options.entry.value}.${field}` : field;
	}

	function localField(path: string) {
		const entry = options.entry?.value;
		if (options.observePaths) return path.includes('.') ? path : null;
		if (!entry) return path.includes('.') ? null : path;
		if (!path.startsWith(`${entry}.`)) return null;
		const field = path.slice(entry.length + 1);
		return field && !field.includes('.') ? field : null;
	}

	function roomChanges(changes: Item) {
		return Object.fromEntries(Object.entries(changes).map(([key, value]) => [roomField(key), value]));
	}

	const roomId = ref<string | null>(null);
	const connectionId = ref<ClientID | null>(null);
	let joining = false;
	let rejoinTimer: ReturnType<typeof setTimeout> | undefined;
	const users = ref<CollabUser[]>([]);
	const focused = ref<Record<ClientID, string>>({});
	const collidingLocalChanges = ref<Item | undefined>();
	const eventHandlers: RemoveEventHandler[] = [];
	let largestUpdateOrder = 0;
	const router = useRouter();

	const collabCollision = computed(() => {
		if (!collidingLocalChanges.value) return undefined;

		return {
			from: { ...initialValues.value, ...edits.value },
			to: { ...initialValues.value, ...edits.value, ...collidingLocalChanges.value },
		};
	});

	const messageHandlers = {
		[ACTION.SERVER.JOIN]: receiveJoin,
		[ACTION.SERVER.FOCUS]: receiveFocus,
		[ACTION.SERVER.LEAVE]: receiveLeave,
		[ACTION.SERVER.SAVE]: receiveSave,
		[ACTION.SERVER.UPDATE]: receiveUpdate,
		[ACTION.SERVER.DELETE]: receiveDelete,
		[ACTION.SERVER.DISCARD]: receiveDiscard,
	} satisfies MessageHandlerMap;

	function dispatchMessage<A extends NonInitServerAction>(action: A, message: Extract<ServerMessage, { action: A }>) {
		// Type-safe dispatch: satisfies ensures handlers match their action types at definition,
		// cast is needed because TS can't correlate dynamic key lookups with discriminated unions
		(messageHandlers[action] as ServerMessageHandler<A>)(message);
	}

	onMounted(async () => {
		if (
			serverStore.info?.websocket &&
			serverStore.info.websocket.collaborativeEditing &&
			settingsStore.settings?.collaborative_editing_enabled
		) {
			if (!(await sdk.isConnected())) {
				await sdk.connect();
			} else {
				connected.value = true;
			}
		}
	});

	onBeforeUnmount(() => {
		eventHandlers.forEach((eventHandler) => eventHandler());
		leave();
	});

	watch(
		[collection, item, version, () => options.scope?.value, () => options.entry?.value, () => active?.value, connected],
		() => {
			leave();
			join();
		},
		{ flush: 'post' },
	);

	watch(
		() => options.focusItem?.value,
		() => {
			if (roomId.value) onFocus(idleFocus());
		},
	);

	eventHandlers.push(
		sdk.onWebSocket('open', () => {
			// Names and avatars may have changed while disconnected
			userInfos.clear();
			connected.value = true;
		}),
	);

	eventHandlers.push(sdk.onWebSocket('close', disconnect));

	function disconnect() {
		connected.value = false;
		joining = false;
		releaseRoom();
	}

	/** Drops this composable's hold on its room; returns whether another one on the page still holds it */
	function releaseRoom() {
		let shared = false;

		if (roomId.value) {
			activeRooms[roomId.value] = (activeRooms[roomId.value] ?? 0) - 1;
			shared = Number(activeRooms[roomId.value]) > 0;
			if (!shared) delete activeRooms[roomId.value];
		}

		roomId.value = null;
		connectionId.value = null;
		users.value = [];
		focused.value = {};

		return shared;
	}

	const join = debounce(() => {
		if (
			(active && active.value === false) ||
			!connected.value ||
			roomId.value ||
			joining ||
			!collection.value ||
			item.value === '+' ||
			version.value?.id === '+'
		)
			return;

		joining = true;

		sdk.sendMessage({
			type: WS_TYPE.COLLAB,
			action: ACTION.CLIENT.JOIN,
			collection: collection.value,
			item: item.value ? String(item.value) : null,
			color: sessionStorage.getItem(SESSION_COLOR_KEY),
			version: version.value?.id ?? null,
			scope: options.scope?.value ?? null,
			initialChanges: options.observePaths ? {} : roomChanges(edits.value),
		});
	}, 10);

	function leave() {
		clearTimeout(rejoinTimer);
		join.cancel();
		joining = false;

		// Typing still waiting on the throttle belongs to this room, not the one joined next
		onFieldUpdate.flush();
		onFieldUnset.flush();
		onFocus.cancel();

		const room = roomId.value;
		const shared = releaseRoom();

		// If there is another use-collab going to the same room, don't disconnect yet.
		if (room && shared && options.entry?.value && connected.value) {
			sdk.sendMessage({ type: WS_TYPE.COLLAB, action: ACTION.CLIENT.FOCUS, room, field: null });
		}

		if (room && !shared && connected.value) {
			sdk.sendMessage({ type: WS_TYPE.COLLAB, action: ACTION.CLIENT.LEAVE, room });
		}
	}

	eventHandlers.push(
		sdk.onWebSocket('message', async (message: ServerMessage | ServerError) => {
			if (message.type !== 'collab') return;

			if (
				message.action === ACTION.SERVER.INIT &&
				message.collection === collection.value &&
				((!item.value && !message.item) || message.item == item.value) &&
				((!version.value && !message.version) || message.version === version.value?.id) &&
				(message.scope ?? null) === (options.scope?.value ?? null)
			) {
				receiveInit(message);
				return;
			}

			if (message.action === ACTION.SERVER.ERROR) {
				if (message.code === ErrorCode.ServiceUnavailable) {
					await Promise.all([serverStore.hydrate(), settingsStore.hydrate()]);
					sdk.disconnect();
				}

				return;
			}

			if (message) if (!roomId.value || roomId.value !== message.room) return;

			if (message.action in messageHandlers) {
				dispatchMessage(
					message.action as NonInitServerAction,
					message as Extract<ServerMessage, { action: NonInitServerAction }>,
				);
			}
		}),
	);

	// Cached so v-form gets the same context on every render and doesn't re-render each field
	const fieldContexts = new Map<string, CollabFieldContext>();

	const collabContext: CollabContext = {
		update,
		get focusedFields() {
			return options.entry?.value
				? Object.values(focused.value)
						.map(localField)
						.filter((field): field is string => !!field)
				: Object.values(focused.value);
		},
		registerField(field: string) {
			const cached = fieldContexts.get(field);
			if (cached) return cached;

			const focusedBy = computed(() => {
				const focusedBy = Object.entries(focused.value).find(
					([cid, f]) =>
						cid !== connectionId.value && (options.entry?.value ? focusesConflict(f, roomField(field)) : f === field),
				);

				if (!focusedBy) return;
				return users.value.find((user) => user.connection === focusedBy[0]);
			});

			const partsFocusedBy = computed(() => {
				const result: Record<string, CollabUser> = {};
				const prefix = getPartFocus(roomField(field), '');

				for (const [cid, focus] of Object.entries(focused.value)) {
					if (cid === String(connectionId.value) || !focus.startsWith(prefix)) continue;
					const user = users.value.find((user) => String(user.connection) === cid);
					if (user) result[focus.slice(prefix.length).split('.')[0]!] = user;
				}

				return result;
			});

			const context: CollabFieldContext = {
				onFieldUpdate: (value: unknown) => onFieldUpdate(roomField(field), value),
				onFieldUnset: () => onFieldUnset(roomField(field)),
				onBlur: () => onFocus(idleFocus()),
				focusedBy,
				onFocus: () => onFocus(roomField(field)),
				partsFocusedBy,
				onPartFocus: (id) => onFocus(id === null ? idleFocus() : getPartFocus(roomField(field), id)),
				onFieldPatch: (value, patch) =>
					options.entry?.value ? onFieldUpdate(roomField(field), value) : onFieldPatch(field, value, patch),
			};

			fieldContexts.set(field, context);
			return context;
		},
	};

	async function receiveInit(message: InitMessage) {
		if (joining === false) return;

		joining = false;
		roomId.value = message.room;
		connectionId.value = message.connection;

		activeRooms[roomId.value] = (activeRooms[roomId.value] ?? 0) + 1;

		const changes = Object.fromEntries(
			Object.entries(message.changes).flatMap(([path, value]) => {
				const field = localField(path);
				return field ? [[field, value]] : [];
			}),
		);

		if (options.observePaths) {
			edits.value = changes;
		} else if (options.entry?.value) {
			for (const field of options.localFields ?? []) {
				if (field in edits.value) changes[field] = edits.value[field];
			}

			edits.value = changes;
		} else if (!isMatch({ ...initialValues.value, ...edits.value }, changes)) {
			if (!isEmpty(edits.value)) collidingLocalChanges.value = edits.value;
			edits.value = changes;
		}

		if (message.users.length > 0) {
			const usersInfo = await readUserInfos(message.users.map((user) => user.user));

			users.value = message.users
				.map(({ color, connection }, index) => {
					const info = usersInfo[index];

					if (message.connection === connection) {
						sessionStorage.setItem(SESSION_COLOR_KEY, color);
					}

					return {
						...info,
						color,
						connection,
					};
				})
				.sort((a, b) => {
					if (a.connection === message.connection) return -1;
					if (b.connection === message.connection) return 1;
					return 0;
				}) as CollabUser[];
		}

		focused.value = message.focuses;

		if (idleFocus()) onFocus(idleFocus());
	}

	function idleFocus() {
		if (!options.focusItem?.value) return null;
		return roomField(ITEM_FOCUS);
	}

	function receiveUpdate(message: UpdateMessage) {
		const name = localField(message.field);
		if (!name || (options.entry?.value && options.localFields?.has(name))) return;
		message = { ...message, field: name };

		if (message.order > largestUpdateOrder) {
			largestUpdateOrder = message.order;
		} else {
			return;
		}

		if (isJsonListChange(message.patch)) {
			const field = message.field;

			// Into the loaded list as well as the edited one: the sender saves its own change, so a save from here
			// only sends this person's changes to the list, and their unsaved edits to other entries stay
			if (initialValues.value) {
				(initialValues.value as Record<string, any>)[field] = applyJsonListChange(
					initialValues.value[field],
					message.patch,
				);
			}

			if (field in edits.value) {
				const next = applyJsonListChange(edits.value[field], message.patch);
				const { [field]: _, ...rest } = edits.value;
				edits.value = isEqual(next, initialValues.value?.[field]) ? rest : { ...rest, [field]: next };
			}

			return;
		}

		if (isEqual(message.changes, initialValues.value?.[message.field])) {
			delete edits.value[message.field];
			return;
		}

		// Reconcile M2O objects if PKs match, update initialValue to full object
		// Clear "edited" state in UI without losing data received from others
		if (isObject(message.changes) && initialValues.value) {
			const relation = collection.value ? relationsStore.getRelationForField(collection.value, message.field) : null;

			if (relation?.related_collection) {
				const pkField = fieldsStore.getPrimaryKeyFieldForCollection(relation.related_collection)?.field;

				if (
					pkField &&
					isEqual(
						(message.changes as Record<string, any>)[pkField],
						(initialValues.value as Record<string, any>)[message.field],
					)
				) {
					(initialValues.value as Record<string, any>)[message.field] = message.changes;

					if (isEqual(message.changes, edits.value[message.field])) {
						delete edits.value[message.field];
					}

					return;
				}
			}
		}

		if (!isEqual(message.changes, edits.value[message.field])) {
			// Can't directly assign message.changes here because edits can be a computed value
			edits.value = { ...edits.value, [message.field]: message.changes };
		}
	}

	async function receiveDelete() {
		releaseRoom();

		if (options.onDelete) {
			options.onDelete();
			return;
		}

		notificationsStore.add({
			title: t('item_deleted'),
			persist: true,
		});

		router.push(
			item.value
				? { name: 'content-collection', params: { collection: collection.value } }
				: { name: 'no-collections' },
		);
	}

	async function receiveJoin(message: JoinMessage) {
		const existingInfo = users.value.find((user) => user.id === message.user);

		const user = existingInfo ?? (await readUserInfos([message.user]))[0] ?? {};

		users.value = [...users.value, { ...user, id: message.user, color: message.color, connection: message.connection }];
	}

	async function receiveLeave(message: LeaveMessage) {
		users.value = users.value.filter((user) => user.connection !== message.connection);

		delete focused.value[message.connection];

		if (message.connection === connectionId.value) {
			joining = false;
			releaseRoom();

			rejoinTimer = setTimeout(join, Math.random() * 1000 + 500);
		}
	}

	async function receiveSave() {
		await getItem({ silent: true });

		if (!initialValues.value) return;

		for (const field of Object.keys(edits.value)) {
			const initialValue = initialValues.value[field];
			const editValue = edits.value[field];

			if (isEqual(initialValue, editValue)) {
				delete edits.value[field];
			} else if (isDetailedUpdateSyntax(editValue) && !options.scope?.value) {
				// Draft-scoped rooms send DISCARD for the relational changes a save stored, and keep the rest
				delete edits.value[field];
			} else if (isObject(editValue)) {
				const relation = collection.value ? relationsStore.getRelationForField(collection.value, field) : null;

				if (relation?.related_collection) {
					const pkField = fieldsStore.getPrimaryKeyFieldForCollection(relation.related_collection)?.field;

					if (pkField && isEqual(editValue[pkField], initialValue)) {
						delete edits.value[field];
					}
				}
			}
		}

		// Skip the toast in auto-save (versioned) mode — every keystroke would surface it.
		if (version.value !== null || options.quiet) return;

		// Prevent duplicate messages on sender side, kinda hacky
		if (!notificationsStore.queue.some((notify) => notify.title === t('item_update_success')))
			notificationsStore.add({
				title: t('item_update_success'),
			});
	}

	async function receiveFocus(message: FocusMessage) {
		if (connectionId.value === message.connection) return;

		if (message.field) {
			focused.value[message.connection] = message.field;
		} else {
			delete focused.value[message.connection];
		}
	}

	async function receiveDiscard(message: DiscardMessage) {
		if (message.fields.includes('*')) {
			edits.value = options.entry?.value
				? Object.fromEntries(Object.entries(edits.value).filter(([key]) => options.localFields?.has(key)))
				: {};
		} else {
			for (const path of message.fields) {
				const field = localField(path);
				if (field && !(options.entry?.value && options.localFields?.has(field))) delete edits.value[field];
			}
		}
	}

	const onFieldUpdate = throttle((field: string, value: any) => {
		sendMessage({
			action: ACTION.CLIENT.UPDATE,
			changes: value,
			field: field,
		});
	}, 100);

	const onFieldUnset = throttle((field: string) => {
		sendMessage({
			action: ACTION.CLIENT.UPDATE,
			field: field,
		});
	}, 100);

	// Sent at once, not throttled: dropping a change between two others would lose an add or a delete for everyone
	function onFieldPatch(field: string, value: unknown, patch: JsonListChange) {
		sendMessage({
			action: ACTION.CLIENT.UPDATE,
			field,
			changes: value,
			patch,
		});
	}

	function update(changes: Item) {
		edits.value = Object.assign({}, edits.value, changes);

		sendMessage({
			action: ACTION.CLIENT.UPDATE_ALL,
			changes: roomChanges(changes),
		});
	}

	function clearCollidingChanges() {
		collidingLocalChanges.value = undefined;
	}

	const onFocus = debounce((field: string | null) => {
		if (
			field &&
			Object.entries(focused.value).some(
				([cid, focus]) => cid !== String(connectionId.value) && focusesConflict(focus, field),
			)
		)
			return;

		if (field && field !== ITEM_FOCUS && !fieldsStore.getField(collection.value, getFocusField(field))?.schema) return;

		sendMessage({
			action: ACTION.CLIENT.FOCUS,
			field: field,
		});
	}, 100);

	function discard() {
		if (options.entry?.value) {
			onFieldUpdate.flush();

			for (const key of options.localFields ?? Object.keys(edits.value)) {
				onFieldUnset(roomField(key));
				onFieldUnset.flush();
				delete edits.value[key];
			}

			return;
		}

		const permission = permissionsStore.getPermission(collection.value, 'update');

		if (!permission || permission.access === 'none') return;

		sendMessage({
			action: ACTION.CLIENT.DISCARD,
		});

		edits.value = {};
	}

	function sendMessage(message: Omit<ClientMessage, 'id'>) {
		if (!connected.value || !roomId.value) return;

		sdk.sendMessage({
			...message,
			type: WS_TYPE.COLLAB,
			room: roomId.value,
		});
	}

	return {
		update,
		users,
		collabContext,
		connected,
		collabCollision,
		clearCollidingChanges,
		discard,
		focused,
		connectionId,
	};
}
