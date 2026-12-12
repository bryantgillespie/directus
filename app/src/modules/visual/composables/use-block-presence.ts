import type { ClientID, PrimaryKey } from '@directus/types';
import { ITEM_FOCUS } from '@directus/types';
import type { InlineInputData, PresenceData, PresenceUser } from '@directus/visual-editing/types';
import { isEqual, uniqBy } from 'lodash-es';
import { computed, type ComputedRef, onBeforeUnmount, reactive, shallowRef, watch } from 'vue';
import api from '@/api';
import type { CollabContext, CollabUser } from '@/composables/use-collab';
import { useSaveRefresh } from '@/composables/use-save-refresh';
import type { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { useFieldsStore } from '@/stores/fields';
import { userName } from '@/utils/user-name';
import { formatUserAvatar } from '@/views/private/components/collab/utils';

export type BlockRoomState = {
	users: CollabUser[];
	focused: Record<ClientID, string>;
	connectionId: ClientID | null;
	edits: Record<string, any>;
	context: CollabContext;
};

/** How long a field's live value outlives the edit, so the last throttled update can't land after it's cleared */
const CLEAR_DELAY = 250;

/**
 * How long after our own save its echo waits. The site already refreshed for it, and a second render now
 * would compete with everyone else's refresh for the site's request budget.
 */
export const ECHO_DELAY = 1500;

/**
 * Collaboration in the visual editor, on top of the collab rooms the item form uses. Each block on the
 * page has its room joined, so the editor can show who's on which block and field, preview others'
 * unsaved typing on the canvas, and refresh when someone saves.
 */
export function useBlockPresence({
	blocks,
	scope,
	page,
	panelItem,
	sendPresence,
	sendPreview,
	refreshCanvas,
}: {
	blocks: ReturnType<typeof useBlockLists>;
	scope: () => PrimaryKey | null;
	page: () => { root: { collection: string; item: PrimaryKey }; state: BlockRoomState } | null;
	/** The item open in the fields panel, which previews its own edits, others' included */
	panelItem: ComputedRef<string | null>;
	sendPresence: (data: PresenceData) => void;
	sendPreview: (data: {
		collection: string;
		item: string | number;
		changes: Record<string, any>;
		paths?: boolean;
	}) => void;
	refreshCanvas: () => void;
}) {
	const fieldsStore = useFieldsStore();

	const states = shallowRef<Record<string, BlockRoomState>>({});
	/** Avatar images as data URLs, by asset URL; null while loading or if it failed */
	const avatarImages = reactive<Record<string, string | null>>({});
	/** Inline edits being saved, so their live value stays up for others until the save lands */
	const commits = new Map<string, Promise<unknown>>();
	const pendingClears = new Map<string, { timer?: ReturnType<typeof setTimeout> }>();

	function cancelClears() {
		for (const pending of pendingClears.values()) clearTimeout(pending.timer);
		pendingClears.clear();
		commits.clear();
	}

	watch(scope, cancelClears);

	const selectedItem = computed(() => {
		const selected = blocks.selected.value;
		const info = selected ? blocks.rowInfo.value[`${selected.key}:${selected.row}`] : null;
		return info ? roomKey(info.collection, info.item) : null;
	});

	/** JSON entries share their page room. Relational blocks each have their own. */
	const rooms = computed(() => {
		const byKey = new Map<string, { key: string; collection: string; item: string | number; selected: boolean }>();

		for (const list of blocks.lists.value) {
			if (blocks.isJsonList(list)) continue;

			for (const row of blocks.getRows(list)) {
				if (!scope() && blocks.draftRows.value[list.key]?.created[row]) continue;

				const info = blocks.rowInfo.value[`${list.key}:${row}`];
				if (!info) continue;

				const key = roomKey(info.collection, info.item);
				byKey.set(key, { key, collection: info.collection, item: info.item, selected: key === selectedItem.value });
			}
		}

		return [...byKey.values()];
	});

	const users = computed(() =>
		uniqBy(
			Object.values(states.value).flatMap((state) => state.users),
			'connection',
		),
	);

	const presence = computed<PresenceData>(() => {
		const data: PresenceData = {};

		for (const list of blocks.lists.value) {
			for (const row of blocks.getRows(list)) {
				const info = blocks.rowInfo.value[`${list.key}:${row}`];
				if (!info) continue;
				const json = blocks.isJsonList(list);
				const state = json ? page()?.state : states.value[roomKey(info.collection, info.item)];
				if (!state) continue;

				const here = Object.entries(state.focused).flatMap(([connection, field]) => {
					if (connection === state.connectionId) return [];
					const user = state.users.find((candidate) => candidate.connection === connection);
					if (!user) return [];

					const prefix = `${list.field}.${row}`;
					if (json && field !== prefix && !field.startsWith(`${prefix}.`)) return [];
					const local = json ? field.slice(prefix.length + 1) : field;
					if (json && local.includes('.')) return [];
					const onField = !local || local === ITEM_FOCUS ? null : local;

					const definition = json
						? blocks.getJsonField(list.collection, list.item, field)
						: fieldsStore.getField(info.collection, local);

					const { name, avatar_url } = formatUserAvatar(user);

					return [
						{
							name: userName(user),
							color: resolveColor(user.color),
							field: onField,
							fieldName: onField ? (definition?.name ?? onField) : null,
							avatar: {
								image: avatar_url ? loadAvatar(avatar_url) : null,
								initial: name?.substring(0, 1) ?? null,
								background: resolveColor('theme--background-normal'),
								foreground: resolveColor('theme--foreground-subdued'),
								font: resolveColor('theme--fonts--sans--font-family'),
							},
						} satisfies PresenceUser,
					];
				});

				if (here.length) (data[list.key] ??= {})[row] = here;
			}
		}

		return data;
	});

	watch(presence, (data) => sendPresence(data), { deep: true });

	const pagePreview = computed(() => {
		const current = page();
		if (!current) return null;
		const { collection, item } = current.root;

		const changes = Object.fromEntries(
			Object.entries(current.state.edits).filter(([path, value]) => {
				if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) return false;
				const field = blocks.getJsonField(collection, item, path);
				return field && !field.meta?.hidden;
			}),
		);

		return { collection, item, changes, paths: true };
	});

	watch(pagePreview, (next, previous) => {
		if (isEqual(next, previous)) return;
		if (next && Object.keys(next.changes).length) sendPreview(next);
		else if (previous && Object.keys(previous.changes).length) sendPreview({ ...previous, changes: {} });
	});

	let ownSaveEnd = 0;
	let echoTimer: ReturnType<typeof setTimeout> | undefined;

	watch(blocks.saving, (saving, wasSaving) => {
		if (wasSaving && !saving) ownSaveEnd = Date.now();
	});

	// Waits out our own saves and any outline drag (Sortable marks the dragged row), so neither gets the
	// lists swapped out from under it. The site holds it during its own drags and inline edits.
	const { schedule: refresh } = useSaveRefresh(() => {
		clearTimeout(echoTimer);

		if (blocks.saving.value || document.querySelector('.sortable-chosen')) {
			echoTimer = setTimeout(refresh, 100);
			return;
		}

		const echoWait = ownSaveEnd + ECHO_DELAY - Date.now();
		if (echoWait > 0) return void (echoTimer = setTimeout(refresh, echoWait));

		refreshCanvas();
	});

	// A save landing as the editor closes shouldn't refresh lists that are gone
	onBeforeUnmount(() => {
		cancelClears();
		clearTimeout(echoTimer);
	});

	return { rooms, users, onState, onRemove, onSaved: refresh, onInlineInput, trackCommit, resendPreviews };

	/** A freshly loaded site shows saved values, so others' unsaved typing goes to it again */
	function resendPreviews() {
		if (pagePreview.value && Object.keys(pagePreview.value.changes).length) sendPreview(pagePreview.value);

		for (const [key, state] of Object.entries(states.value)) {
			if (key === panelItem.value || !Object.keys(state.edits).length) continue;
			const [collection, item] = splitKey(key);
			sendPreview({ collection, item, changes: state.edits });
		}
	}

	function onState(key: string, state: BlockRoomState) {
		const previous = states.value[key];
		states.value = { ...states.value, [key]: state };

		const [collection, item] = splitKey(key);

		// Others' unsaved typing, shown on the canvas. The panel previews its own item, theirs included.
		if (key !== panelItem.value && !isEqual(previous?.edits ?? {}, state.edits)) {
			sendPreview({ collection, item, changes: state.edits });
		}
	}

	function onRemove(key: string) {
		const { [key]: _, ...rest } = states.value;
		states.value = rest;
	}

	/** Live typing from an inline edit on the canvas, shared like typing in a form field */
	function onInlineInput({ collection, item, field, value }: InlineInputData) {
		const key = roomKey(collection, item);
		const current = page();

		const state =
			current && key === roomKey(current.root.collection, current.root.item) && field.includes('.')
				? current.state
				: states.value[key];

		const field$ = state?.context.registerField(field);
		if (!field$) return;

		const id = `${key}:${field}`;
		clearTimeout(pendingClears.get(id)?.timer);
		pendingClears.delete(id);

		if (value !== null) {
			field$.onFocus();
			field$.onFieldUpdate(value);
			return;
		}

		field$.onBlur();

		const commit = commits.get(id) ?? Promise.resolve();
		commits.delete(id);

		const pending: { timer?: ReturnType<typeof setTimeout> } = {};
		pendingClears.set(id, pending);

		function scheduleClear() {
			if (pendingClears.get(id) !== pending) return;

			pending.timer = setTimeout(() => {
				pendingClears.delete(id);
				field$!.onFieldUnset();
			}, CLEAR_DELAY);
		}

		commit.then(scheduleClear, scheduleClear);
	}

	function trackCommit({ collection, item, field }: Omit<InlineInputData, 'value'>, save: unknown) {
		if (save instanceof Promise) commits.set(`${roomKey(collection, item)}:${field}`, save);
	}

	function loadAvatar(url: string) {
		if (url in avatarImages) return avatarImages[url]!;
		avatarImages[url] = null;

		api
			.get(url, { responseType: 'blob' })
			.then(({ data }) => {
				const reader = new FileReader();
				reader.onload = () => (avatarImages[url] = reader.result as string);
				reader.readAsDataURL(data);
			})
			.catch(() => {});

		return null;
	}
}

function roomKey(collection: string, item: string | number) {
	return `${collection}:${item}`;
}

function splitKey(key: string): [string, string] {
	const index = key.indexOf(':');
	return [key.slice(0, index), key.slice(index + 1)];
}

function resolveColor(color: string) {
	return getComputedStyle(document.body).getPropertyValue(`--${color}`).trim() || color;
}
