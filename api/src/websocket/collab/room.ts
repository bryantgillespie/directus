import { createHash } from 'node:crypto';
import { ErrorCode } from '@directus/errors';
import {
	type Accountability,
	ACTION,
	type BaseServerMessage,
	type ClientID,
	type Color,
	COLORS,
	focusesConflict,
	getFocusField,
	type Item,
	ITEM_FOCUS,
	type PrimaryKey,
	type SchemaOverview,
	type ServerError,
	type WebSocketClient,
	WS_TYPE,
} from '@directus/types';
import {
	applyJsonListChange,
	getRelationInfo,
	isDetailedUpdateSyntax,
	isJsonListChange,
	isObject,
	type JsonListChange,
} from '@directus/utils';
import type { Knex } from 'knex';
import { isEqual, isMatch, omit, random, uniq } from 'lodash-es';
import getDatabase from '../../database/index.js';
import { useLogger } from '../../logger/index.js';
import { getSchema } from '../../utils/get-schema.js';
import { getService } from '../../utils/get-service.js';
import { isFieldAllowed } from '../../utils/is-field-allowed.js';
import { Messenger } from './messenger.js';
import { sanitizePayload } from './payload-permissions.js';
import { useStore } from './store.js';
import type { JoinMessage, PermissionClient } from './types.js';
import { verifyPermissions } from './verify-permissions.js';

/**
 * Store and manage all active collaborative editing rooms
 */
export class RoomManager {
	rooms: Record<string, Room> = {};
	messenger: Messenger;

	constructor(messenger: Messenger = new Messenger()) {
		this.messenger = messenger;
	}

	/**
	 * Create a new collaborative editing room or return an existing one matching collection, item and version.
	 */
	async createRoom(
		collection: string,
		item: PrimaryKey | null,
		version: string | null,
		initialChanges?: Item,
		scope: string | null = null,
	) {
		// Deterministic UID ensures clients on same resource join same room
		const uid = getRoomHash(collection, item, version, scope);

		if (!(uid in this.rooms)) {
			const room = new Room(uid, collection, item, version, initialChanges, this.messenger, scope);
			this.rooms[uid] = room;
			await room.ensureInitialized();
			await this.messenger.registerRoom(uid);
		}

		this.messenger.setRoomListener(uid, (message) => {
			if (message.action === 'close') {
				this.rooms[uid]?.dispose();
				delete this.rooms[uid];
			}
		});

		return this.rooms[uid]!;
	}

	/**
	 * Remove a room from local memory
	 */
	removeRoom(uid: string) {
		if (this.rooms[uid]) {
			delete this.rooms[uid];
		}
	}

	/**
	 * Get an existing room by UID.
	 * If the room is not part of the local rooms, it will be loaded from shared memory.
	 * The room will not be persisted in local memory.
	 */
	async getRoom(uid: string) {
		let room = this.rooms[uid];

		if (!room) {
			const store = useStore<RoomData>(uid);

			// Loads room from shared memory
			room = await store(async (store) => {
				if (!(await store.has('uid'))) return;

				const collection = await store.get('collection');
				const item = await store.get('item');
				const version = await store.get('version');
				const changes = await store.get('changes');
				const scope = (await store.has('scope')) ? await store.get('scope') : null;

				const room = new Room(uid, collection, item, version, changes, this.messenger, scope);
				this.rooms[uid] = room;

				return room;
			});
		}

		await room?.ensureInitialized();

		return room;
	}

	/**
	 * Get all rooms a client is currently in from local memory
	 */
	async getClientRooms(uid: ClientID) {
		const rooms = [];

		for (const room of Object.values(this.rooms)) {
			if (await room.hasClient(uid)) {
				rooms.push(room);
			}
		}

		return rooms;
	}

	/**
	 * Returns all clients that are part of a room in the local memory
	 */
	async getLocalRoomClients(): Promise<RoomClient[]> {
		return (await Promise.all(Object.values(this.rooms).map((room) => room.getClients()))).flat();
	}

	/**
	 * Remove empty rooms from local memory
	 */
	async cleanupRooms(uids?: string[]) {
		const rooms = uids ? uids.map((uid) => this.rooms[uid]).filter((room) => !!room) : Object.values(this.rooms);

		for (const room of rooms) {
			if (await room.close()) {
				delete this.rooms[room.uid];
				useLogger().debug(`[Collab] Closed inactive room ${room.getDisplayName()}`);
			}
		}
	}

	/**
	 * Forcefully close all local rooms and notify clients.
	 */
	async terminateAll() {
		const rooms = Object.values(this.rooms);

		for (const room of rooms) {
			await room.close({
				force: true,
				reason: {
					type: WS_TYPE.COLLAB,
					action: ACTION.SERVER.ERROR,
					code: ErrorCode.ServiceUnavailable,
					message: 'Collaborative editing is disabled',
				},
				terminate: true,
			});

			delete this.rooms[room.uid];
		}

		useLogger().debug(`[Collab] Forcefully closed all ${rooms.length} active rooms`);
	}
}

type RoomClient = { uid: ClientID; accountability: Accountability; color: Color };

type RoomData = {
	uid: string;
	collection: string;
	item: PrimaryKey | null;
	version: string | null;
	scope: string | null;
	changes: Item;
	clients: RoomClient[];
	focuses: Record<ClientID, string>;
};

const roomDefaults = {
	changes: {},
	clients: [],
	focuses: {},
};

/**
 * Represents a single collaborative editing room for a specific item
 */
export class Room {
	uid: string;
	collection: string;
	item: PrimaryKey | null;
	version: string | null;
	/** The draft the item is being edited in as part of another item, a page's version for its blocks */
	scope: string | null;
	draftCreated = false;
	initialChanges: Item | undefined;
	messenger: Messenger;
	store;
	onUpdateHandler: (meta: Record<string, any>, context?: any) => Promise<void>;
	onDeleteHandler: (meta: Record<string, any>, context?: any) => Promise<void>;

	constructor(
		uid: string,
		collection: string,
		item: PrimaryKey | null,
		version: string | null,
		initialChanges?: Item,
		messenger: Messenger = new Messenger(),
		scope: string | null = null,
	) {
		this.uid = uid;
		this.collection = collection;
		this.item = item;
		this.version = version;
		this.scope = scope;
		this.initialChanges = initialChanges;
		this.messenger = messenger;
		this.store = useStore<RoomData>(uid, roomDefaults);

		this.onUpdateHandler = async (meta) => {
			const { keys } = meta as { keys: PrimaryKey[] };

			if (this.scope && meta['collection'] === 'directus_versions') return this.onScopeSave();

			const target = this.version ?? this.item;

			// Skip updates for different items (singletons have item=null)
			if (target !== null && !keys.some((key) => String(key) === String(target))) return;

			try {
				const schema = await getSchema();

				const result = await (async () => {
					if (this.version) {
						const service = getService('directus_versions', { schema });
						const versionData = await service.readOne(this.version);
						return versionData['delta'] ?? {};
					}

					const service = getService(collection, { schema });
					return item ? await service.readOne(item) : await service.readSingleton({});
				})();

				const savedPaths: string[] = [];

				const clients = await this.store(async (store) => {
					let changes = await store.get('changes');

					changes = Object.fromEntries(
						Object.entries(changes).filter(([key, value]) => {
							if (key.includes('.')) {
								const [root, ...steps] = key.split('.');
								let saved = result[root!];
								if (saved === undefined && this.version) return true;

								for (let index = 0; index < steps.length; index += 2) {
									const row = Array.isArray(saved) && saved.find((entry) => String(entry?.id) === steps[index]);

									if (!row) {
										saved = undefined;
										break;
									}

									if (!(steps[index + 1]! in row)) return true;
									saved = row[steps[index + 1]!];
								}

								if (saved !== undefined && !isEqual(value, saved)) return true;
								savedPaths.push(key);
								return false;
							}

							// Always clear relational fields after save to prevent duplicate creation
							if (isDetailedUpdateSyntax(value)) return false;

							// Partial delta for versions and full record for regular items
							if (!(key in result)) return !!this.version;

							// For primitives, only clear if saved value matches pending change
							if (isEqual(value, result[key])) return false;

							// Reconcile M2O objects with the PK in result
							if (isObject(value)) {
								const relation = schema.relations.find((r: any) => r.collection === collection && r.field === key);

								if (relation) {
									const pkField = schema.collections[relation.related_collection as string]?.primary;

									if (pkField && isEqual((value as any)[pkField], result[key])) {
										return false;
									}
								}
							}

							return true;
						}),
					);

					await store.set('changes', changes);

					return await store.get('clients');
				});

				for (const client of clients) {
					if (savedPaths.length) {
						const allowed = await this.visibleFields(client, schema, getDatabase());
						const fields = savedPaths.filter((path) => allowed && isFieldAllowed(allowed, getFocusField(path)));
						if (fields.length) this.send(client.uid, { action: ACTION.SERVER.DISCARD, fields });
					}

					this.send(client.uid, {
						action: ACTION.SERVER.SAVE,
					});
				}
			} catch (err) {
				useLogger().error(err, `[Collab] External update handler failed for ${collection}/${item ?? 'singleton'}`);
			}
		};

		this.onDeleteHandler = async (meta) => {
			try {
				const { keys, collection: eventCollection } = meta as { keys: PrimaryKey[]; collection: string };

				// Skip deletions for different versions
				const roomVersion = this.version ?? this.scope;

				const isVersionMatch =
					roomVersion && eventCollection === 'directus_versions' && keys.some((key) => String(key) === roomVersion);

				// Skip deletions for different items (singletons have item=null)
				const isItemMatch =
					eventCollection === collection && (item === null || keys.some((key) => String(key) === String(item)));

				if (!isVersionMatch && !isItemMatch) return;

				await this.sendAll({
					action: ACTION.SERVER.DELETE,
				});

				await this.close({ force: true });
			} catch (err) {
				useLogger().error(err, `[Collab] External delete handler failed for ${collection}/${item ?? 'singleton'}`);
			}
		};
	}

	/**
	 * Ensures that foundational room state (metadata) exists in shared memory even after restarts
	 */
	async ensureInitialized() {
		await this.store(async (store) => {
			if (await store.has('uid')) return;

			await store.set('uid', this.uid);
			await store.set('collection', this.collection);
			await store.set('item', this.item);
			await store.set('version', this.version);
			await store.set('scope', this.scope);
			await store.set('changes', this.initialChanges ?? {});
			await store.set('clients', []);
			await store.set('focuses', {});
		});
	}

	/**
	 * The draft the item is edited in was saved, maybe by an edit to another block. Clears only the changes the
	 * draft now holds for this item, so others' unsaved typing stays.
	 */
	async onScopeSave(draft?: Item | null) {
		try {
			const schema = await getSchema();
			const knex = getDatabase();

			// The handler reads the draft once for every room in it; called alone, the room reads it itself
			const version =
				draft === undefined ? await getService('directus_versions', { schema }).readOne(this.scope!) : draft;

			if (!version) return;

			const saved = findItemValues(schema, version['delta'] ?? {}, version['collection'], {
				collection: this.collection,
				item: this.item,
			});

			const { clients, cleared } = await this.store(async (store) => {
				const changes = await store.get('changes');

				const cleared = Object.keys(changes).filter((field) =>
					saved.some((values) => field in values && isPersisted(changes[field], values[field])),
				);

				if (cleared.length) {
					await store.set('changes', omit(changes, cleared));
				}

				return { clients: await store.get('clients'), cleared };
			});

			for (const client of clients) {
				if (!(await this.canHearScope(client, schema, knex))) continue;

				const allowedFields = await this.visibleFields(client, schema, knex);

				// Field names are only shown to those who may read the fields
				const fields = cleared.filter((field) => allowedFields !== null && isFieldAllowed(allowedFields, field));

				if (fields.length) this.send(client.uid, { action: ACTION.SERVER.DISCARD, fields });
				this.send(client.uid, { action: ACTION.SERVER.SAVE });
			}
		} catch (err) {
			useLogger().error(err, `[Collab] Draft save handler failed for ${this.collection}/${this.item}`);
		}
	}

	private visibleFields(client: PermissionClient, schema: SchemaOverview, knex: Knex) {
		return this.draftCreated
			? verifyPermissions(client.accountability, this.collection, null, 'create', { schema, knex })
			: verifyPermissions(client.accountability, this.collection, this.item, 'read', { schema, knex });
	}

	/** The item that owns the room's draft, read once */
	private scopeOwner: Promise<{ collection: string; item: PrimaryKey | null } | null> | undefined;

	/**
	 * A draft-scoped room carries typing made in someone's draft, so each recipient must still be able to read the
	 * draft and the item that owns it, not just this item. Checked on every delivery, as field access is.
	 */
	async canHearScope(client: { accountability: Accountability | null }, schema: SchemaOverview, knex: Knex) {
		if (!this.scope) return true;

		const version = await verifyPermissions(client.accountability, 'directus_versions', this.scope, 'read', {
			schema,
			knex,
		});

		if (!version?.length) return false;

		this.scopeOwner ??= getService('directus_versions', { schema, knex })
			.readOne(this.scope, { fields: ['collection', 'item'] })
			.then((version) => ({ collection: version['collection'], item: version['item'] ?? null }))
			.catch(() => {
				this.scopeOwner = undefined;
				return null;
			});

		const owner = await this.scopeOwner;
		if (!owner) return false;

		const ownerFields = await verifyPermissions(client.accountability, owner.collection, owner.item, 'read', {
			schema,
			knex,
		});

		return !!ownerFields?.length;
	}

	getDisplayName() {
		return [this.collection, this.item, this.version].filter(Boolean).join(':');
	}

	async getClients() {
		return this.store((store) => store.get('clients'));
	}

	async getFocuses() {
		return this.store((store) => store.get('focuses'));
	}

	async getChanges() {
		return this.store((store) => store.get('changes'));
	}

	async hasClient(id: ClientID) {
		return this.store(async (store) => {
			const clients = await store.get('clients');

			return clients.findIndex((c) => c.uid === id) !== -1;
		});
	}

	async getFocusByUser(id: ClientID) {
		return this.store(async (store) => (await store.get('focuses'))[id]);
	}

	async getFocusByField(field: string) {
		return this.store(async (store) => {
			const focuses = await store.get('focuses');

			return Object.entries(focuses).find(([_, f]) => f === field)?.[0];
		});
	}

	/** Who else holds a focus that can't be held with `focus`, e.g. on a block in a JSON field when `focus` is the whole field */
	async getConflictingFocus(focus: string, except: ClientID) {
		return this.store(async (store) => {
			const focuses = await store.get('focuses');

			return Object.entries(focuses).find(([uid, f]) => uid !== String(except) && focusesConflict(f, focus))?.[0];
		});
	}

	/**
	 * Client requesting to join a room. If the client hasn't entered the room already, add a new client.
	 * Otherwise all users just will be informed again that the user has joined.
	 */
	async join(client: WebSocketClient, color?: JoinMessage['color']) {
		this.messenger.addClient(client);

		let added = false;
		let clientColor: Color | undefined;

		if (!(await this.hasClient(client.uid))) {
			await this.store(async (store) => {
				const clients = await store.get('clients');
				added = true;

				const existingColors = clients.map((c) => c.color);
				const colorsAvailable = COLORS.filter((color) => !existingColors.includes(color));

				if (colorsAvailable.length === 0) {
					colorsAvailable.push(...COLORS);
				}

				if (color && colorsAvailable.includes(color)) {
					clientColor = color;
				} else {
					clientColor = colorsAvailable[random(colorsAvailable.length - 1)]!;
				}

				clients.push({
					uid: client.uid,
					accountability: client.accountability!,
					color: clientColor,
				});

				await store.set('clients', clients);
			});
		}

		if (added && clientColor) {
			await this.sendExcluding(
				{
					action: ACTION.SERVER.JOIN,
					user: client.accountability!.user!,
					connection: client.uid,
					color: clientColor,
				},
				client.uid,
			);
		}

		const { changes, focuses, clients } = await this.store(async (store) => {
			return {
				changes: await store.get('changes'),
				focuses: await store.get('focuses'),
				clients: await store.get('clients'),
			};
		});

		const schema = await getSchema();
		const knex = getDatabase();

		const allowedFields = await this.visibleFields(client, schema, knex);

		this.send(client.uid, {
			action: ACTION.SERVER.INIT,
			collection: this.collection,
			item: this.item,
			version: this.version,
			scope: this.scope,
			changes: (await sanitizePayload(changes as Record<string, unknown>, this.collection, {
				accountability: client.accountability,
				schema,
				knex,
				itemId: this.item,
				draftCreated: this.draftCreated,
			})) as Item,
			focuses: Object.fromEntries(
				Object.entries(focuses).filter(
					([_, field]) => allowedFields === null || isFieldAllowed(allowedFields, getFocusField(field)),
				),
			),
			connection: client.uid,
			users: Array.from(clients).map((client) => ({
				user: client.accountability.user!,
				connection: client.uid,
				color: client.color,
			})),
		});
	}

	/**
	 * Leave the room
	 */
	async leave(uid: ClientID) {
		await this.store(async (store) => {
			const clients = (await store.get('clients')).filter((c: RoomClient) => c.uid !== uid);

			await store.set('clients', clients);

			const focuses = await store.get('focuses');

			if (uid in focuses) {
				delete focuses[uid];
				await store.set('focuses', focuses);
			}

			if (clients.length === 0) {
				await store.set('changes', {});
			}
		});

		this.sendAll({
			action: ACTION.SERVER.LEAVE,
			connection: uid,
		});
	}

	/**
	 * Propagate an update to other clients
	 */
	async update(
		sender: WebSocketClient,
		changes: Record<string, unknown>,
		patches: Record<string, JsonListChange> = {},
	) {
		const { clients } = await this.store(async (store) => {
			const existing_changes = await store.get('changes');

			for (const [field, value] of Object.entries(changes)) {
				const patch = patches[field];

				// Another person's unsaved edits to other entries are in the list held here, so the patch applies to it
				existing_changes[field] =
					patch && isJsonListChange(patch) && field in existing_changes
						? applyJsonListChange(existing_changes[field], patch)
						: value;

				changes[field] = existing_changes[field];
			}

			await store.set('changes', existing_changes);

			return {
				clients: await store.get('clients'),
			};
		});

		const schema = await getSchema();
		const knex = getDatabase();

		for (const client of clients) {
			if (!(await this.canHearScope(client, schema, knex))) continue;
			if (client.uid === sender.uid) continue;

			const sanitizedChanges =
				((await sanitizePayload(changes, this.collection, {
					accountability: client.accountability,
					schema,
					knex,
					itemId: this.item,
					draftCreated: this.draftCreated,
				})) as Record<string, unknown>) || {};

			for (const field of Object.keys(changes)) {
				if (field in sanitizedChanges) {
					this.send(client.uid, {
						action: ACTION.SERVER.UPDATE,
						field,
						changes: sanitizedChanges[field],
						...(patches[field] ? { patch: patches[field] } : {}),
					});
				}
			}
		}
	}

	/**
	 * Propagate an unset to other clients
	 */
	async unset(sender: PermissionClient, field: string) {
		const clients = await this.store(async (store) => {
			const changes = await store.get('changes');
			delete changes[field];
			await store.set('changes', changes);

			return await store.get('clients');
		});

		const schema = await getSchema();
		const knex = getDatabase();

		for (const client of clients) {
			if (!(await this.canHearScope(client, schema, knex))) continue;
			if (client.uid === sender.uid) continue;

			const allowedFields = await this.visibleFields(client, schema, knex);

			if (field && allowedFields !== null && !isFieldAllowed(allowedFields, getFocusField(field))) continue;

			this.send(client.uid, {
				action: ACTION.SERVER.DISCARD,
				fields: [field],
			});
		}
	}

	/**
	 * Discard specified changes in the room and propagate to other clients
	 */
	async discard(fields: string[]): Promise<void> {
		if (fields.length === 0) return;

		const clients = await this.store(async (store) => {
			let changes = await store.get('changes');

			if (fields.includes('*')) {
				changes = {};
			} else {
				for (const field of fields) {
					delete changes[field];
				}
			}

			await store.set('changes', changes);

			return await store.get('clients');
		});

		const schema = await getSchema();
		const knex = getDatabase();

		for (const client of clients) {
			if (!(await this.canHearScope(client, schema, knex))) continue;

			const allowedFields = await this.visibleFields(client, schema, knex);

			const sendFields: string[] = [];

			// Send "*" when discarding all fields and recipient has full permissions
			if (fields.includes('*') && allowedFields?.includes('*')) {
				sendFields.push('*');
			} else if (fields.includes('*')) {
				sendFields.push(...(allowedFields ?? []));
			} else {
				for (const field of fields) {
					if (allowedFields?.includes('*') || allowedFields?.includes(field)) {
						sendFields.push(field);
					}
				}
			}

			this.send(client.uid, {
				action: ACTION.SERVER.DISCARD,
				fields: uniq(sendFields),
			});
		}
	}

	/**
	 * Atomically acquire or release focus and propagate focus state to other clients
	 */
	async focus(sender: PermissionClient, field: string | null): Promise<boolean> {
		const result = await this.store(async (store) => {
			const focuses = await store.get('focuses');
			const clients = await store.get('clients');

			if (field === null) {
				const focusedField = focuses[sender.uid];
				delete focuses[sender.uid];
				await store.set('focuses', focuses);
				return { success: true, clients, focusedField };
			}

			// Any number of people can be on the item as a whole, and on different entries of a JSON list
			const currentFocuser = Object.entries(focuses).find(
				([uid, f]) => uid !== String(sender.uid) && focusesConflict(f, field),
			)?.[0];

			if (currentFocuser) return { success: false };

			focuses[sender.uid] = field;
			await store.set('focuses', focuses);
			return { success: true, clients, focusedField: field };
		});

		if (!result.success) return false;

		const schema = await getSchema();
		const knex = getDatabase();

		for (const client of result.clients!) {
			if (!(await this.canHearScope(client, schema, knex))) continue;
			if (client.uid === sender.uid) continue;

			const allowedFields = await this.visibleFields(client, schema, knex);

			if (
				result.focusedField &&
				result.focusedField !== ITEM_FOCUS &&
				allowedFields !== null &&
				!isFieldAllowed(allowedFields, getFocusField(result.focusedField))
			)
				continue;

			this.send(client.uid, {
				action: ACTION.SERVER.FOCUS,
				connection: sender.uid,
				field,
			});
		}

		return true;
	}

	async sendAll(message: BaseServerMessage) {
		for (const client of await this.getClients()) {
			this.send(client.uid, message);
		}
	}

	async sendExcluding(message: BaseServerMessage, exclude: ClientID) {
		for (const client of await this.getClients()) {
			if (client.uid !== exclude) {
				this.send(client.uid, message);
			}
		}
	}

	send(client: ClientID, message: BaseServerMessage) {
		// Route via Messenger for multi-instance scaling
		this.messenger.sendClient(client, { ...message, type: WS_TYPE.COLLAB, room: this.uid });
	}

	/**
	 * Close the room and clean up shared state
	 *
	 * @param options.force If true, close the room even if active clients are present
	 * @param options.reason Optional reason to be sent to clients
	 * @param options.terminate If true, forcefully terminate the client connection after closing
	 */
	async close(options: { force?: boolean; reason?: ServerError; terminate?: boolean } = {}) {
		const { force = false, reason, terminate = false } = options;

		let roomClients: RoomClient[] = [];

		if (force) {
			roomClients = await this.getClients();

			for (const client of roomClients) {
				if (this.messenger.hasClient(client.uid)) {
					if (reason) this.messenger.sendError(client.uid, reason);
					if (terminate) this.messenger.terminateClient(client.uid);
				}
			}
		}

		const closed = await this.store(async (store) => {
			if (!force) {
				const clients = await store.get('clients');
				if (clients.length > 0) return false;
			}

			if (!(await store.has('uid'))) return false;

			await store.delete('uid');
			await store.delete('collection');
			await store.delete('item');
			await store.delete('version');
			await store.delete('scope');
			await store.delete('changes');
			await store.delete('clients');
			await store.delete('focuses');
			return true;
		});

		if (closed) {
			await this.messenger.unregisterRoom(this.uid);
			this.messenger.sendRoom(this.uid, { action: 'close' });

			if (force) {
				for (const client of roomClients) {
					if (!this.messenger.hasClient(client.uid)) {
						if (reason) this.messenger.sendError(client.uid, reason);
						if (terminate) this.messenger.terminateClient(client.uid);
					}
				}
			}
		}

		if (closed || force) {
			this.dispose();
		}

		return closed;
	}

	dispose() {
		this.messenger.removeRoomListener(this.uid);
	}
}

export function getRoomHash(
	collection: string,
	item: PrimaryKey | null,
	version: string | null,
	scope: string | null = null,
) {
	// Rooms without a scope keep their existing ids, so instances on either side of an upgrade share them
	if (!scope) return createHash('sha256').update([collection, item, version].join('-')).digest('hex');

	// JSON keeps parts apart, so keys containing the separator can't collide
	const parts = [collection, item, version, scope].map((part) => (part === null ? null : String(part)));

	return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * Every object in a version delta that holds the given item's values, e.g. its entry in a page's block changes.
 * Follows the schema's relations from the version's collection, so another collection's row with the same key
 * never matches.
 */
export function findItemValues(
	schema: SchemaOverview,
	delta: unknown,
	collection: string,
	target: { collection: string; item: PrimaryKey | null; createdOnly?: boolean },
): Item[] {
	const found: Item[] = [];
	if (target.item === null) return found;

	const walk = (value: unknown, current: string, created = false) => {
		if (Array.isArray(value)) return value.forEach((entry) => walk(entry, current, created));
		if (!isObject(value)) return;

		if (isChange(value)) {
			for (const entry of value.create ?? []) walk(entry, current, true);
			for (const entry of value.update ?? []) walk(entry, current);
			return;
		}

		const primaryKeyField = schema.collections[current]?.primary;

		if (
			(!target.createdOnly || created) &&
			current === target.collection &&
			primaryKeyField &&
			value[primaryKeyField] != null &&
			String(value[primaryKeyField]) === String(target.item)
		) {
			found.push(value as Item);
		}

		for (const [field, nested] of Object.entries(value)) {
			if (target.createdOnly && !schema.collections[current]?.fields[field]) continue;
			const { relation, relationType } = getRelationInfo(schema.relations, current, field);
			let related: unknown = null;

			if (relationType === 'o2m') related = relation?.collection;
			if (relationType === 'm2o') related = relation?.related_collection;
			if (relationType === 'a2o') related = value[relation!.meta!.one_collection_field!];

			if (typeof related !== 'string' || !(related in schema.collections)) continue;
			if (target.createdOnly && relationType === 'a2o' && !relation?.meta?.one_allowed_collections?.includes(related))
				continue;
			walk(nested, related, created && relationType === 'a2o');
		}
	};

	walk(delta, collection);

	return found;
}

/** Each list of a detailed change is optional in a stored delta */
function isChange(value: unknown): value is { create?: unknown[]; update?: unknown[]; delete?: unknown[] } {
	return isObject(value) && ['create', 'update', 'delete'].some((action) => Array.isArray(value[action]));
}

/**
 * Whether a pending change is in what a save stored. A relational change counts once every row it creates,
 * updates, or deletes is there, since the stored change also holds other people's rows.
 */
function isPersisted(pending: unknown, stored: unknown) {
	if (!isDetailedUpdateSyntax(pending)) return isEqual(pending, withoutStamps(stored));
	if (!isChange(stored)) return false;

	const create = stored.create ?? [];
	const update = stored.update ?? [];
	const deleted = (stored.delete ?? []).map(String);

	const findMatch = (entries: unknown[], entry: unknown) =>
		entries.some((other) => isMatch(other as object, entry as object));

	// Each pending create needs its own stored create, so two identical new rows aren't both matched by one
	const unclaimed = [...create];

	const claimCreate = (entry: unknown) => {
		const index = unclaimed.findIndex((other) => isMatch(other as object, entry as object));
		if (index === -1) return false;
		unclaimed.splice(index, 1);
		return true;
	};

	return (
		pending.create.every(claimCreate) &&
		// Updates to a row the version created fold into its create
		pending.update.every((entry) => findMatch(update, entry) || findMatch(create, entry)) &&
		pending.delete.every((key) => deleted.includes(String(key)))
	);
}

/** A stored delta stamps each change with who made it and when; those aren't part of the values */
function withoutStamps(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutStamps);
	if (!isObject(value)) return value;

	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => key !== '_user' && key !== '_date')
			.map(([key, nested]) => [key, withoutStamps(nested)]),
	);
}
