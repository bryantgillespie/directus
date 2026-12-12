import { useEnv } from '@directus/env';
import { ForbiddenError, InvalidPayloadError, ServiceUnavailableError } from '@directus/errors';
import {
	ClientMessage,
	getFocusField,
	getPartFocus,
	type Item,
	ITEM_FOCUS,
	type SchemaOverview,
	type WebSocketClient,
	WS_TYPE,
} from '@directus/types';
import { isJsonListChange, toArray } from '@directus/utils';
import type { Knex } from 'knex';
import { difference, intersection, isEmpty, upperFirst } from 'lodash-es';
import getDatabase from '../../database/index.js';
import emitter from '../../emitter.js';
import { useLogger } from '../../logger/index.js';
import { validateItemAccess } from '../../permissions/modules/validate-access/lib/validate-item-access.js';
import { SettingsService } from '../../services/settings.js';
import { getSchema } from '../../utils/get-schema.js';
import { getService } from '../../utils/get-service.js';
import { isFieldAllowed } from '../../utils/is-field-allowed.js';
import { type ScheduledJob, scheduleSynchronizedJob } from '../../utils/schedule.js';
import { getMessageType } from '../utils/message.js';
import { IRRELEVANT_COLLECTIONS } from './constants.js';
import { Messenger } from './messenger.js';
import { validateChanges } from './payload-permissions.js';
import { findItemValues, type Room, RoomManager } from './room.js';
import type {
	DiscardMessage,
	FocusMessage,
	JoinMessage,
	LeaveMessage,
	UpdateAllMessage,
	UpdateMessage,
} from './types.js';
import { verifyPermissions } from './verify-permissions.js';

const {
	WEBSOCKETS_COLLAB_CLUSTER_CLEANUP_CRON: CLUSTER_CLEANUP_CRON,
	WEBSOCKETS_COLLAB_LOCAL_CLEANUP_INTERVAL: LOCAL_CLEANUP_INTERVAL,
} = useEnv();

/**
 * Handler responsible for subscriptions
 */
export class CollabHandler {
	roomManager: RoomManager;
	messenger = new Messenger();
	enabled = false;

	private initialized: Promise<void>;
	private initializePromise?: Promise<void> | undefined;
	private settingsService?: SettingsService;
	private cleanupJob?: ScheduledJob;
	private cleanupInterval?: NodeJS.Timeout;
	private busHandler?: (event: any) => void;
	private eventQueue = Promise.resolve();

	/**
	 * Initialize the handler
	 */
	constructor() {
		this.roomManager = new RoomManager(this.messenger);
		this.initialized = this.initialize();
		this.bindWebSocket();
		this.startBackgroundJobs();
	}

	initialize(force = false): Promise<void> {
		if (this.initialized && !force) return this.initialized;
		if (this.initializePromise) return this.initializePromise;

		this.initializePromise = (async () => {
			try {
				if (!this.settingsService) {
					const schema = await getSchema();
					this.settingsService = new SettingsService({ schema });
				}

				const settings = await this.settingsService.readSingleton({ fields: ['collaborative_editing_enabled'] });
				this.enabled = settings?.['collaborative_editing_enabled'] ?? false;
			} catch (err) {
				useLogger().error(err, '[Collab] Failed to initialize collaborative editing settings');
			} finally {
				this.initializePromise = undefined;
			}
		})();

		if (!this.initialized) {
			this.initialized = this.initializePromise;
		}

		return this.initializePromise;
	}

	bindWebSocket() {
		/**
		 * Listen for all system events via bus to ensure once-only delivery and consistency across instances
		 *
		 * Local updates:
		 * Service -> Emitter -> Hooks -> Bus -> CollabHandler -> Room -> Local Clients
		 *
		 * Remote updates:
		 * Service (Node B) -> Emitter (Node B) -> Hooks (Node B) -> Bus -> CollabHandler (Node A) -> Room (Node A) -> Remote Clients
		 */
		this.busHandler = (event: any) => {
			// Chain events to enforce sequence integrity
			this.eventQueue = this.eventQueue
				.then(async () => {
					if (
						event.collection === 'directus_settings' &&
						event.action === 'update' &&
						'collaborative_editing_enabled' in event.payload
					) {
						useLogger().debug(`[Collab] [Node ${this.messenger.uid}] Settings update via bus, triggering handler`);

						// Non-blocking initialization to avoid resource contention
						this.initialize(true)
							.then(() => {
								if (!this.enabled) {
									try {
										useLogger().debug(
											`[Collab] [Node ${this.messenger.uid}] Collaborative editing disabled, terminating all rooms`,
										);

										this.roomManager.terminateAll();
									} catch (err) {
										useLogger().error(err, '[Collab] Collaborative editing disabling terminateAll failed');
									}
								}
							})
							.catch((err) => {
								useLogger().error(err, '[Collab] Collaborative editing re-initialization failed');
							});

						return;
					}

					// Skip irrelevant collections and actions early
					if (event.action === 'create' || IRRELEVANT_COLLECTIONS.includes(event.collection)) {
						return;
					}

					if (event.action === 'update' || event.action === 'delete') {
						let keys: (string | number)[] = [];

						if (Array.isArray(event.keys)) {
							keys = event.keys;
						} else if (event.key) {
							keys = [event.key];
						} else if (event.payload && event.action === 'delete') {
							keys = toArray(event.payload);
						}

						event.keys = keys;

						const roomsToUpdate = Object.values(this.roomManager.rooms).filter((room) => {
							// A draft-scoped room only follows its draft; a save to the published item isn't what it edits
							if (room.scope) {
								return event.collection === 'directus_versions' && keys.some((key) => String(key) === room.scope);
							}

							// Versioned Rooms
							if (room.version) {
								return event.collection === 'directus_versions' && keys.some((key) => String(key) === room.version);
							}

							// Skip non-matching collections and version events
							if (room.collection !== event.collection || event.collection === 'directus_versions') return false;

							// Match singleton
							if (room.item === null) return true;

							// Match regular items
							return keys.some((key) => String(key) === String(room.item));
						});

						if (roomsToUpdate.length === 0) return;

						// Every block room in a page's draft hears the same save, so the draft is read once for all of them
						const drafts = new Map<string, Promise<Item | null>>();

						const readDraft = (key: string) => {
							if (!drafts.has(key)) {
								drafts.set(
									key,
									getSchema()
										.then((schema) => getService('directus_versions', { schema }).readOne(key))
										.catch(() => null),
								);
							}

							return drafts.get(key)!;
						};

						await Promise.all(
							roomsToUpdate.map(async (room) => {
								let relevantKeys: any[];

								if (room.scope) {
									relevantKeys = [room.scope];
								} else if (room.version) {
									relevantKeys = [room.version];
								} else if (room.item) {
									relevantKeys = [room.item];
								} else {
									relevantKeys = keys;
								}

								const singleKeyedEvent = { ...event, keys: relevantKeys };

								if (room.scope && event.action === 'update') {
									await room.onScopeSave(await readDraft(room.scope));
									return;
								}

								if (event.action === 'delete') {
									await room.onDeleteHandler(singleKeyedEvent);
								} else {
									await room.onUpdateHandler(singleKeyedEvent);
								}
							}),
						);
					}
				})
				.catch((err) => {
					useLogger().error(err, `[Collab] Bus message processing failed for ${event.collection}/${event.action}`);
				});
		};

		this.messenger.messenger.subscribe('websocket.event', this.busHandler);

		emitter.onAction('websocket.connect', ({ client }) => {
			this.messenger.addClient(client);
		});

		// listen to incoming messages on the connected websockets
		emitter.onAction('websocket.message', async ({ client, message }) => {
			if (getMessageType(message) !== WS_TYPE.COLLAB) return;

			try {
				await this.ensureEnabled();
			} catch (error) {
				if (error instanceof ServiceUnavailableError && error.message.includes('Collaborative editing is disabled')) {
					this.messenger.handleError(client.uid, error, message.action);
					this.messenger.terminateClient(client.uid);
					return;
				}

				throw error;
			}

			const { data, error } = ClientMessage.safeParse(message);

			if (!data) {
				this.messenger.handleError(
					client.uid,
					new InvalidPayloadError({
						reason: `Couldn't parse payload. ${error.message}`,
					}),
				);

				return;
			}

			try {
				await this[`on${upperFirst(data.action)}`](client, message);
			} catch (error) {
				this.messenger.handleError(client.uid, error, data?.action);
			}
		});

		// unsubscribe when a connection drops
		emitter.onAction('websocket.error', ({ client }) => this.onLeave(client));
		emitter.onAction('websocket.close', ({ client }) => this.onLeave(client));
	}

	startBackgroundJobs() {
		this.cleanupJob = scheduleSynchronizedJob('collab', CLUSTER_CLEANUP_CRON, async () => {
			const { inactive } = await this.messenger.pruneDeadInstances();

			// Remove clients and close rooms hosted by nodes that are now dead
			for (const roomUid of inactive.rooms) {
				const room = await this.roomManager.getRoom(roomUid);

				if (room) {
					// Remove dead clients globally
					for (const client of inactive.clients) {
						if (await room.hasClient(client)) {
							useLogger().debug(`[Collab] Removing dead client ${client} from room ${roomUid}`);
							await room.leave(client);
						}
					}

					// Close room if it was truly abandoned
					if (await room.close()) {
						this.roomManager.removeRoom(room.uid);
					}
				}
			}
		});

		this.cleanupInterval = setInterval(async () => {
			try {
				// Remove local clients that are no longer in the global registry
				const globalClients = await this.messenger.getGlobalClients();
				const localClients = (await this.roomManager.getLocalRoomClients()).map((client) => client.uid);
				const invalidClients = difference(localClients, globalClients);

				for (const client of invalidClients) {
					const rooms = await this.roomManager.getClientRooms(client);

					for (const room of rooms) {
						useLogger().debug(`[Collab] Removing invalid client ${client} from room ${room.getDisplayName()}`);

						await room.leave(client);
					}
				}

				await this.roomManager.cleanupRooms();
			} catch (err) {
				useLogger().error(err, '[Collab] Local cleanup interval failed');
			}
		}, LOCAL_CLEANUP_INTERVAL);
	}

	/**
	 * Terminate the handler and stop background jobs
	 */
	async terminate() {
		await this.cleanupJob?.stop();

		if (this.cleanupInterval) {
			clearInterval(this.cleanupInterval);
		}

		if (this.busHandler) {
			await this.messenger.messenger.unsubscribe('websocket.event', this.busHandler);
		}
	}

	/**
	 * Ensure collaborative editing is enabled and initialized
	 */
	async ensureEnabled() {
		await this.initialized;

		if (!this.enabled) {
			throw new ServiceUnavailableError({
				reason: 'Collaborative editing is disabled',
				service: 'collab',
			});
		}
	}

	/**
	 * Join a collaborative editing room
	 */
	async onJoin(client: WebSocketClient, message: JoinMessage) {
		if (client.accountability?.share) {
			throw new ForbiddenError({
				reason: 'Collaborative editing is not supported for shares',
			});
		}

		const schema = await getSchema();
		const db = getDatabase();
		let draftCreated = false;

		try {
			const { accessAllowed } = await validateItemAccess(
				{
					accountability: client.accountability!,
					action: 'read',
					collection: message.collection,
					primaryKeys: schema.collections[message.collection]?.singleton ? [] : [message.item!],
				},
				{ knex: db, schema },
			).catch((error) => {
				// A creator can have no read permission at all on the block collection.
				if (message.scope && error instanceof ForbiddenError) return { accessAllowed: false };
				throw error;
			});

			if (!accessAllowed && !message.scope) throw new ForbiddenError();

			// A scope is a draft too, and its room hears the draft's unsaved typing
			for (const version of [message.version, message.scope]) {
				if (!version) continue;

				const { accessAllowed: versionAccessAllowed } = await validateItemAccess(
					{
						accountability: client.accountability!,
						action: 'read',
						collection: 'directus_versions',
						primaryKeys: [version],
					},
					{ knex: db, schema },
				);

				if (!versionAccessAllowed) throw new ForbiddenError();
			}

			// The draft's typing belongs to the item that owns the draft, so the caller must be able to read that item
			if (message.scope) {
				const owner = await getService('directus_versions', { schema, knex: db }).readOne(message.scope, {
					fields: accessAllowed ? ['collection', 'item'] : ['collection', 'item', 'delta'],
				});

				const { accessAllowed: ownerAccessAllowed } = await validateItemAccess(
					{
						accountability: client.accountability!,
						action: 'read',
						collection: owner['collection'],
						primaryKeys: owner['item'] ? [owner['item']] : [],
					},
					{ knex: db, schema },
				);

				if (!ownerAccessAllowed) throw new ForbiddenError();

				if (!accessAllowed) {
					const { collection, item } = message;
					const primary = schema.collections[collection]?.primary;
					if (!primary || item == null || schema.collections[collection]?.singleton) throw new ForbiddenError();

					const created = findItemValues(schema, owner['delta'], owner['collection'], {
						collection,
						item,
						createdOnly: true,
					});

					if (!created.length) throw new ForbiddenError();

					// A failed read can also mean the row exists but is private.
					if (await db(collection).where(primary, item).first(primary)) throw new ForbiddenError();

					const fields = await verifyPermissions(client.accountability, collection, null, 'create', {
						knex: db,
						schema,
					});

					if (!fields?.length) throw new ForbiddenError();
					draftCreated = true;
				}
			}
		} catch {
			throw new ForbiddenError({
				reason: `No permission to access item or it does not exist`,
			});
		}

		if (message.initialChanges) {
			await validateChanges(message.initialChanges, message.collection, draftCreated ? null : message.item, {
				knex: db,
				schema,
				accountability: client.accountability,
			});
		}

		const room = await this.roomManager.createRoom(
			message.collection,
			message.item,
			message.version ?? null,
			message.initialChanges,
			message.scope ?? null,
		);

		room.draftCreated = draftCreated;
		await room.join(client, message.color);
	}

	/**
	 * Leave a collaborative editing room
	 */
	async onLeave(client: WebSocketClient, message?: LeaveMessage) {
		if (message?.room) {
			const room = await this.roomManager.getRoom(message.room);

			if (!room || !(await room.hasClient(client.uid))) {
				throw new ForbiddenError({
					reason: `No access to room "${message.room}" or it does not exist`,
				});
			}

			await room.leave(client.uid);
		} else {
			const rooms = await this.roomManager.getClientRooms(client.uid);

			for (const room of rooms) {
				await room.leave(client.uid);
			}
		}
	}

	/**
	 * Update a field value
	 */
	async onUpdate(client: WebSocketClient, message: UpdateMessage) {
		const knex = getDatabase();
		const schema = await getSchema();

		const room = await this.roomManager.getRoom(message.room);

		if (!room || !(await room.hasClient(client.uid))) {
			throw new ForbiddenError({
				reason: `No access to room ${message.room} or room does not exist`,
			});
		}

		await this.checkFieldsAccess(client, room, message.field, 'update', { knex, schema });

		if (message.patch !== undefined) {
			await this.onPatch(client, room, message, { knex, schema });
			return;
		}

		// Focus field before update to prevent concurrent overwrite conflicts
		let focus = await room.getFocusByUser(client.uid);

		if (message.changes !== undefined) {
			if (focus !== message.field) {
				await room.focus(client, message.field);

				focus = await room.getFocusByUser(client.uid);
			}

			// Focus field before update to prevent concurrent overwrite conflicts
			if (!focus || focus !== message.field) {
				throw new ForbiddenError({
					reason: `Cannot update field ${message.field} without focusing on it first`,
				});
			}

			await validateChanges(
				{ [message.field]: message.changes },
				room.collection,
				room.draftCreated ? null : room.item,
				{
					knex,
					schema,
					accountability: client.accountability,
				},
			);

			await room.update(client, { [message.field]: message.changes });
		} else {
			const currentFocuser = await room.getFocusByField(message.field);

			if (currentFocuser && currentFocuser !== client.uid) {
				throw new ForbiddenError({
					reason: `Field ${message.field} is already focused by another user`,
				});
			}

			await room.unset(client, message.field);
		}
	}

	/**
	 * A change to some entries of the list in a JSON field, like a page's blocks. It needs no focus of its own, so
	 * people work on different entries at once, but it can't touch an entry or the whole field someone else is on.
	 */
	private async onPatch(
		client: WebSocketClient,
		room: Room,
		message: UpdateMessage,
		{ knex, schema }: { knex: Knex; schema: SchemaOverview },
	) {
		const { field, patch, changes } = message;

		if (schema.collections[room.collection]?.fields[field]?.type !== 'json' || !isJsonListChange(patch)) {
			throw new InvalidPayloadError({ reason: `Field ${field} can't take a list change` });
		}

		if (!Array.isArray(changes)) {
			throw new InvalidPayloadError({ reason: `A list change to ${field} needs the list it results in` });
		}

		// Moving an entry only sets its position, which doesn't touch what someone else is editing in it
		const moves = (entry: Record<string, unknown>) => Object.keys(entry).every((key) => key === 'id' || key === 'sort');

		const ids = [...(patch.create ?? []), ...(patch.update ?? []).filter((entry) => !moves(entry))]
			.map((entry) => entry['id'])
			.concat(patch.delete ?? [])
			.filter((id): id is string | number => typeof id === 'string' || typeof id === 'number');

		for (const focus of [field, ...ids.map((id) => getPartFocus(field, id))]) {
			if (await room.getConflictingFocus(focus, client.uid)) {
				throw new ForbiddenError({ reason: `Field ${focus} is already focused by another user` });
			}
		}

		await validateChanges({ [field]: changes }, room.collection, room.draftCreated ? null : room.item, {
			knex,
			schema,
			accountability: client.accountability,
		});

		await room.update(client, { [field]: changes }, { [field]: patch });
	}

	/**
	 * Update multiple field values
	 */
	async onUpdateAll(client: WebSocketClient, message: UpdateAllMessage) {
		if (isEmpty(message.changes)) return;

		const room = await this.roomManager.getRoom(message.room);

		if (!room || !(await room.hasClient(client.uid)))
			throw new ForbiddenError({
				reason: `No access to room ${message.room} or room does not exist`,
			});

		const collection = room.collection;
		const knex = getDatabase();
		const schema = await getSchema();

		const fields = Object.keys(message.changes ?? {});

		for (const key of fields) {
			const focus = await room.getConflictingFocus(key, client.uid);

			if (focus) {
				delete message.changes?.[key];
			}
		}

		if (!isEmpty(message.changes)) {
			await validateChanges(message.changes, collection, room.draftCreated ? null : room.item, {
				knex,
				schema,
				accountability: client.accountability,
			});

			await room.update(client, message.changes);
		}
	}

	/**
	 * Update focus state
	 */
	async onFocus(client: WebSocketClient, message: FocusMessage) {
		const room = await this.roomManager.getRoom(message.room);

		if (!room || !(await room.hasClient(client.uid)))
			throw new ForbiddenError({
				reason: `No access to room ${message.room} or room does not exist`,
			});

		if (message.field && message.field !== ITEM_FOCUS) {
			await this.checkFieldsAccess(client, room, message.field, 'focus on');
		}

		if (!(await room.focus(client, message.field ?? null))) {
			throw new ForbiddenError({
				reason: `Field ${message.field} is already focused by another user`,
			});
		}
	}

	/**
	 * Discard specified changes in the room
	 */
	async onDiscard(client: WebSocketClient, message: DiscardMessage) {
		const room = await this.roomManager.getRoom(message.room);

		if (!room || !(await room.hasClient(client.uid))) {
			throw new ForbiddenError({
				reason: `No access to room ${message.room} or room does not exist`,
			});
		}

		const knex = getDatabase();
		const schema = await getSchema();

		const allowedFields = await this.getAllowedFields(client, room, knex, schema);

		if (!allowedFields || allowedFields.length === 0) {
			throw new ForbiddenError({
				reason: `No permission to discard fields or item does not exist`,
			});
		}

		await room.discard(allowedFields);
	}

	/**
	 * Verify field access for both READ and UPDATE permissions
	 */
	private async checkFieldsAccess(
		client: WebSocketClient,
		room: any,
		fields: string | string[],
		errorAction: string,
		options: { knex?: any; schema?: any } = {},
	): Promise<void> {
		const knex = options.knex ?? getDatabase();
		const schema = options.schema ?? (await getSchema());

		const allowedFields = await this.getAllowedFields(client, room, knex, schema);

		const fieldsArray = Array.isArray(fields) ? fields : [fields];

		for (const field of fieldsArray) {
			const root = getFocusField(field);
			const definition = schema.collections[room.collection]?.fields[root];
			const fieldExists = definition && (field === root || definition.type === 'json');

			if (!fieldExists || (allowedFields && !isFieldAllowed(allowedFields, root))) {
				throw new ForbiddenError({
					reason: `No permission to ${errorAction} field ${field} or field does not exist`,
				});
			}
		}
	}

	private async getAllowedFields(client: WebSocketClient, room: any, knex: any, schema: any): Promise<string[] | null> {
		if (room.draftCreated)
			return (await verifyPermissions(client.accountability, room.collection, null, 'create', { knex, schema })) ?? [];

		const [read, update] = await Promise.all([
			verifyPermissions(client.accountability, room.collection, room.item, 'read', { knex, schema }),
			verifyPermissions(client.accountability, room.collection, room.item, 'update', { knex, schema }),
		]);

		if (read === null && update === null) return null;
		if (read === null) return update;
		if (update === null) return read;

		if (read.includes('*') && update.includes('*')) return ['*'];
		if (read.includes('*')) return update;
		if (update.includes('*')) return read;

		return intersection(read, update);
	}
}
