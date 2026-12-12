import { createHash, randomUUID } from 'node:crypto';
import { SchemaBuilder } from '@directus/schema-builder';
import type { WebSocketClient } from '@directus/types';
import { merge } from 'lodash-es';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useLogger } from '../../logger/index.js';
import { getSchema } from '../../utils/get-schema.js';
import { getService } from '../../utils/get-service.js';
import { sanitizePayload } from './payload-permissions.js';
import { permissionCache } from './permissions-cache.js';
import { findItemValues, getRoomHash, Room, RoomManager } from './room.js';
import { verifyPermissions } from './verify-permissions.js';

vi.mock('../../database/index.js', () => ({
	default: vi.fn(() => ({
		select: vi.fn().mockReturnThis(),
		where: vi.fn().mockReturnThis(),
		first: vi.fn().mockReturnThis(),
	})),
}));

vi.mock('../../logger/index.js', () => ({
	useLogger: vi.fn().mockReturnValue({
		error: vi.fn(),
		debug: vi.fn(),
	}),
}));

vi.mock('../../utils/get-schema.js');
vi.mock('./payload-permissions.js');
vi.mock('./verify-permissions.js');
vi.mock('./field-permissions.js');
vi.mock('../../utils/get-service.js');
vi.mock('../../permissions/lib/fetch-permissions.js');
vi.mock('../../permissions/lib/fetch-policies.js');
vi.mock('../../permissions/utils/extract-required-dynamic-variable-context.js');
vi.mock('../../permissions/utils/fetch-dynamic-variable-data.js');
vi.mock('../../permissions/utils/process-permissions.js');
vi.mock('../../permissions/modules/validate-access/lib/validate-item-access.js');

const mockMessenger = {
	sendClient: vi.fn(),
	sendRoom: vi.fn(),
	setRoomListener: vi.fn(),
	removeRoomListener: vi.fn(),
	addClient: vi.fn(),
	removeClient: vi.fn(),
	registerRoom: vi.fn(),
	unregisterRoom: vi.fn(),
	hasClient: vi.fn(),
	terminateClient: vi.fn(),
} as any;

const getAccountability = (overrides = {}) =>
	merge(
		{
			user: 'Mock User',
			role: 'Mock Role',
			roles: ['Mock Role'],
			app: false,
			admin: false,
			ip: '127.0.0.1',
		},
		overrides,
	);

const mockData = new Map();
const mockLocks = new Map();

vi.mock('./store.js', () => {
	return {
		useStore: (uid: string, defaults?: any) => {
			return async (callback: any) => {
				const lock = mockLocks.get(uid) || Promise.resolve();

				const nextLock = lock.then(async () => {
					return await callback({
						has: async (key: string) => mockData.has(`${uid}:${key}`),
						get: async (key: string) => mockData.get(`${uid}:${key}`) ?? defaults?.[key],
						set: async (key: string, value: any) => {
							mockData.set(`${uid}:${key}`, value);
						},
						delete: async (key: string) => {
							mockData.delete(`${uid}:${key}`);
						},
					});
				});

				mockLocks.set(
					uid,
					nextLock.catch(() => {}),
				);

				return nextLock;
			};
		},
	};
});

afterEach(() => {
	vi.clearAllMocks();
	mockData.clear();
	mockLocks.clear();
});

beforeEach(() => {
	permissionCache.clear();
	vi.mocked(verifyPermissions).mockResolvedValue(['*']);

	vi.mocked(getService).mockReturnValue({
		readOne: vi.fn().mockResolvedValue({ id: 1, date: '2099-01-01' }),
		readSingleton: vi.fn().mockResolvedValue({}),
	} as any);

	vi.mocked(getSchema).mockResolvedValue({
		collections: {
			coll: { primary: 'id', singleton: false, fields: {} },
			articles: { primary: 'id', singleton: false, fields: {} },
		},
		relations: [],
	} as any);
});

function mockWebSocketClient(client: Partial<WebSocketClient>): WebSocketClient {
	const uid = client.uid || randomUUID();

	return merge(
		{
			send: vi.fn(),
			uid,
			accountability: getAccountability({ user: `user-${uid}` }),
			on: vi.fn(),
			close: vi.fn(),
			terminate: vi.fn(),
		},
		client,
	) as WebSocketClient;
}

let testCounter = 0;
const getTestItem = () => `item_${testCounter++}`;

describe('RoomManager', () => {
	describe('createRoom', () => {
		test('creates new room if it does not exist', async () => {
			const roomManager = new RoomManager(mockMessenger);
			const room = await roomManager.createRoom('articles', '1', null);
			expect(room).toBeDefined();
			expect(roomManager.rooms[room.uid]).toBe(room);
		});

		test('returns existing room if it exists', async () => {
			const roomManager = new RoomManager(mockMessenger);
			const room1 = await roomManager.createRoom('articles', '1', null);
			const room2 = await roomManager.createRoom('articles', '1', null);
			expect(room1).toBe(room2);
		});
	});

	test('getRoom', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const room = await roomManager.createRoom('a', getTestItem(), null);
		const roomReference = await roomManager.getRoom(room.uid);

		expect(room).toEqual(roomReference);
	});

	test('getRoom with invalid id', async () => {
		const roomManager = new RoomManager(mockMessenger);

		await roomManager.createRoom('a', getTestItem(), null);
		const room = await roomManager.getRoom('invalid');

		expect(room).toBeUndefined();
	});

	test('getRoom for uid', async () => {
		const roomManager = new RoomManager(mockMessenger);

		const item = getTestItem();
		await roomManager.createRoom('a', item, null);
		const room = await roomManager.getRoom(getRoomHash('a', item, null));

		expect(room).toBeDefined();
	});

	test('getRoom reloads from store if missing in memory', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const item = getTestItem();
		const room = await roomManager.createRoom('a', item, null);

		const uid = room.uid;

		// Simulate memory eviction but store persistence
		delete roomManager.rooms[uid];

		const reloadedRoom = await roomManager.getRoom(uid);

		expect(reloadedRoom).toBeDefined();
		expect(reloadedRoom!.uid).toBe(uid);
		expect(reloadedRoom!.collection).toBe('a');
	});

	test('getClientRooms', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const client = mockWebSocketClient({ uid: 'abc' });

		const room = await roomManager.createRoom('a', getTestItem(), null);
		await room.join(client);

		const externalRoomUid = getRoomHash('b', '2', null);
		mockData.set(`${externalRoomUid}:uid`, externalRoomUid);
		mockData.set(`${externalRoomUid}:collection`, 'b');
		mockData.set(`${externalRoomUid}:item`, '2');

		const clientRooms = await roomManager.getClientRooms(client.uid);

		expect(clientRooms).toEqual([room]);
		expect(Object.keys(roomManager.rooms)).toHaveLength(1);
		expect(roomManager.rooms[room.uid]).toBe(room);
	});

	test('cleanupRooms', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const client = mockWebSocketClient({ uid: 'abc' });

		const room = await roomManager.createRoom('a', getTestItem(), null);
		await room.join(client);

		await roomManager.cleanupRooms();

		expect(Object.keys(roomManager.rooms).length).toEqual(1);

		await room.leave(client.uid);

		await roomManager.cleanupRooms();

		expect(Object.keys(roomManager.rooms).length).toEqual(0);

		const roomKeys = ['uid', 'collection', 'item', 'version', 'changes', 'clients', 'focuses'];

		for (const key of roomKeys) {
			const storeKey = `${room.uid}:${key}`;
			expect(mockData.has(storeKey)).toBeFalsy();
		}
	});

	test('cleanupRooms does not remove active rooms', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const client = mockWebSocketClient({ uid: 'abc' });

		const room = await roomManager.createRoom('a', getTestItem(), null);
		await room.join(client);

		await roomManager.cleanupRooms();

		// Should still exist because it has a client
		expect(Object.keys(roomManager.rooms)).toContain(room.uid);
		expect(mockData.has(`${room.uid}:uid`)).toBeTruthy();
	});

	test('dispose removes listener', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const room = await roomManager.createRoom('a', getTestItem(), null);
		const client = mockWebSocketClient({ uid: 'abc' });

		await room.join(client);

		room.dispose();

		expect(mockMessenger.removeRoomListener).toHaveBeenCalledWith(room.uid);
	});

	test('handles remote close event', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const room = await roomManager.createRoom('remote-test', getTestItem(), null);
		const disposeSpy = vi.spyOn(room, 'dispose');

		// Find the listener callback to simulate incoming message
		const registerCall = mockMessenger.setRoomListener.mock.calls.find((call: any) => call[0] === room.uid);
		expect(registerCall).toBeDefined();
		const callback = registerCall[1];

		callback({ action: 'close', room: room.uid });

		expect(disposeSpy).toHaveBeenCalled();
		expect(roomManager.rooms[room.uid]).toBeUndefined(); // Cannot use getRoom() here as it's mocked
	});

	describe('room disposal stability', () => {
		test('handles update when store is cleared (disposal race)', async () => {
			const roomManager = new RoomManager(mockMessenger);
			const item = getTestItem();
			let room = await roomManager.createRoom('coll', item, null);
			const uid = getRoomHash('coll', item, null);
			const clientA = mockWebSocketClient({ uid: 'abc' });

			await room.join(clientA);

			mockData.clear();

			room = (await roomManager.getRoom(uid))!;

			// Update should not crash and should trigger self-healing
			await expect(room.update(clientA, { title: 'New' })).resolves.not.toThrow();

			// Should have re-populated ALL foundational keys in store
			expect(mockData.get(`${uid}:uid`)).toBe(uid);
			expect(mockData.get(`${uid}:collection`)).toBe('coll');
			expect(mockData.get(`${uid}:changes`)).toEqual({ title: 'New' });
		});

		test('cleanupRooms does not close if a user joined during check', async () => {
			const roomManager = new RoomManager(mockMessenger);
			const item = getTestItem();
			const room = await roomManager.createRoom('a', item, null);

			const originalStore = room.store;
			let intercepted = false;

			// Simulate concurrent join during closure
			room.store = async (callback: any) => {
				if (!intercepted) {
					intercepted = true;

					await originalStore(
						async (s: any) =>
							await s.set('clients', [{ uid: 'abc', accountability: { user: 'user-abc' } as any, color: 'red' }]),
					);
				}

				return await originalStore(callback);
			};

			await roomManager.cleanupRooms();

			expect(roomManager.rooms[room.uid]).toBeDefined();
			expect(mockData.has(`${room.uid}:uid`)).toBeTruthy();

			room.store = originalStore;
		});
	});
});

describe('room', () => {
	test('create room', () => {
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);

		expect(room).toBeDefined();
	});

	test('display name', () => {
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);

		expect(room.getDisplayName()).toEqual(`coll:${item}`);
	});

	test('join room', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const clientC = mockWebSocketClient({ uid: 'hij' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		expect((await room.getClients()).length).toBe(1);

		expect(
			vi.mocked(mockMessenger.sendClient).mock.calls.find((c: any) => c[0] === 'abc' && c[1].action === 'init')?.[1],
		).toEqual(
			expect.objectContaining({
				action: 'init',
				collection: 'coll',
				item: item,
				version: null,
				focuses: {},
				connection: 'abc',
				users: [{ user: 'user-abc', connection: 'abc', color: expect.anything() }],
				type: 'collab',
				room: uid,
			}),
		);

		await room.join(clientB);

		expect((await room.getClients()).length).toBe(2);

		expect(await room.hasClient(clientA.uid)).toBeTruthy();
		expect(await room.hasClient(clientB.uid)).toBeTruthy();
		expect(await room.hasClient(clientC.uid)).toBeFalsy();

		expect(
			vi.mocked(mockMessenger.sendClient).mock.calls.find((c: any) => c[0] === 'abc' && c[1].action === 'join')?.[1],
		).toEqual({
			action: 'join',
			connection: 'def',
			color: expect.anything(),
			user: 'user-def',
			type: 'collab',
			room: uid,
		});

		// Only the init message should have been sent (via messenger)
		expect(vi.mocked(mockMessenger.sendClient).mock.calls.filter((c: any) => c[0] === 'def')).toHaveLength(1);
	});

	test('join room twice (re-joining)', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		expect((await room.getClients()).length).toBe(1);

		// Join again
		await room.join(clientA);
		expect((await room.getClients()).length).toBe(1); // Should still be 1

		// Should have sent init twice
		const clientAMsgs = vi.mocked(mockMessenger.sendClient).mock.calls.filter((c: any) => c[0] === 'abc');
		expect(clientAMsgs.filter((c: any) => c[1].action === 'init')).toHaveLength(2);
	});

	test('leave room', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		expect((await room.getClients()).length).toBe(1);

		await room.leave(clientA.uid);

		expect((await room.getClients()).length).toBe(0);
	});

	test('leave room resets changes when last person leaves', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.update(clientA, { title: 'New Title' });

		const changesBefore = await room.getChanges();
		expect(changesBefore).toEqual({ title: 'New Title' });

		await room.leave(clientA.uid);

		const changesAfter = await room.getChanges();
		expect(changesAfter).toEqual({});
	});

	test('leave room does not reset changes if others remain', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);
		await room.update(clientA, { title: 'New Title' });

		await room.leave(clientA.uid);

		const changes = await room.getChanges();
		expect(changes).toEqual({ title: 'New Title' });
	});

	test('leave room clears focus', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);

		await room.focus(clientA, 'title');
		expect(await room.getFocusByUser('abc')).toBe('title');

		await room.leave(clientA.uid);

		expect(await room.getFocusByUser(clientA.uid)).toBeUndefined();
	});

	test('update M2O field to null propagates correctly', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		vi.mocked(getSchema).mockResolvedValue({
			collections: {
				coll: {
					primary: 'id',
					singleton: false,
					fields: {
						m2o_field: { field: 'm2o_field', type: 'integer' },
					},
				},
			},
			relations: [],
		} as any);

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(verifyPermissions).mockImplementation(async (_acc, _col, primaryKey) => {
			if (primaryKey === item) return ['m2o_field'];
			return [];
		});

		const { sanitizePayload: realSanitizePayload } =
			await vi.importActual<typeof import('./payload-permissions.js')>('./payload-permissions.js');

		vi.mocked(sanitizePayload).mockImplementation(realSanitizePayload);

		await room.update(clientA, { m2o_field: null });

		expect(
			vi.mocked(mockMessenger.sendClient).mock.calls.find((c: any) => c[0] === 'def' && c[1].action === 'update')?.[1],
		).toEqual({
			action: 'update',
			field: 'm2o_field',
			changes: null,
			type: 'collab',
			room: uid,
		});
	});

	test('update field', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const clientC = mockWebSocketClient({ uid: 'hij' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);
		await room.join(clientC);

		vi.mocked(sanitizePayload).mockImplementation(async (payload, _collection, context) => {
			if (
				context.accountability?.user === 'user-abc' ||
				context.accountability?.user === 'user-def' ||
				context.accountability?.user === 'user-hij'
			) {
				return payload;
			}

			return {};
		});

		await room.update(clientA, { id: 5 });

		expect(
			vi.mocked(mockMessenger.sendClient).mock.calls.find((c: any) => c[0] === 'def' && c[1].action === 'update')?.[1],
		).toEqual({
			action: 'update',
			field: 'id',
			changes: 5,
			type: 'collab',
			room: uid,
		});

		// clientA: init (joinA), join (joinB), join (joinC)
		expect(vi.mocked(mockMessenger.sendClient).mock.calls.filter((c: any) => c[0] === 'abc')).toHaveLength(3);

		// clientB: init (joinB), join (joinC), update
		expect(vi.mocked(mockMessenger.sendClient).mock.calls.filter((c: any) => c[0] === 'def')).toHaveLength(3);

		// clientC: init (joinC), update
		expect(vi.mocked(mockMessenger.sendClient).mock.calls.filter((c: any) => c[0] === 'hij')).toHaveLength(2);
	});

	test('discard changes with * field access', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		await room.update(clientA, { title: 'Changed', status: 'Draft', test: 123 });
		expect(mockData.get(`${uid}:changes`)).toEqual({ title: 'Changed', status: 'Draft', test: 123 });

		vi.mocked(mockMessenger.sendClient).mockClear();

		vi.mocked(verifyPermissions).mockResolvedValue(['title', 'status']);

		await room.discard(['*']);

		expect(mockData.get(`${uid}:changes`)).toEqual({});

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'discard',
				fields: ['title', 'status'],
			}),
		);
	});

	test('discard changes with * field access and * outgoing', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		await room.update(clientA, { title: 'Changed', status: 'Draft', test: 123 });
		expect(mockData.get(`${uid}:changes`)).toEqual({ title: 'Changed', status: 'Draft', test: 123 });

		vi.mocked(mockMessenger.sendClient).mockClear();

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);

		await room.discard(['*']);

		expect(mockData.get(`${uid}:changes`)).toEqual({});

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'discard',
				fields: ['*'],
			}),
		);
	});

	test('discard changes', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		await room.update(clientA, { title: 'Changed', status: 'Draft', test: 123 });
		expect(mockData.get(`${uid}:changes`)).toEqual({ title: 'Changed', status: 'Draft', test: 123 });

		vi.mocked(mockMessenger.sendClient).mockClear();

		vi.mocked(verifyPermissions).mockResolvedValue(['title', 'status']);

		await room.discard(['title', 'test']);

		expect(mockData.get(`${uid}:changes`)).toEqual({ status: 'Draft' });

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'discard',
				fields: ['title'],
			}),
		);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'def',
			expect.objectContaining({
				action: 'discard',
				fields: ['title'],
			}),
		);
	});

	test('unset field', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);

		await room.unset(clientA, 'publish_date');

		expect(
			vi
				.mocked(mockMessenger.sendClient)
				.mock.calls.find(
					(c: any) => c[0] === 'def' && c[1].action === 'discard' && c[1].fields.includes('publish_date'),
				)?.[1],
		).toEqual({
			action: 'discard',
			fields: ['publish_date'],
			type: 'collab',
			room: uid,
		});
	});

	test('sender does not receive echo', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(sanitizePayload).mockResolvedValue({ title: 'New Title' });

		await room.update(clientA, { title: 'New Title' });

		// A (sender) should NOT have the update
		const clientAMsgs = vi.mocked(mockMessenger.sendClient).mock.calls.filter((c: any) => c[0] === 'abc');
		const echoUpdate = clientAMsgs.find((c: any) => c[1].action === 'update');
		expect(echoUpdate).toBeUndefined();

		// B (receiver) should have the update
		const clientBMsgs = vi.mocked(mockMessenger.sendClient).mock.calls.filter((c: any) => c[0] === 'def');
		const updateMsg = clientBMsgs.find((c: any) => c[1].action === 'update' && c[1].field === 'title');
		expect(updateMsg).toBeDefined();
	});

	test('multiple clients update different fields', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(sanitizePayload).mockImplementation(async (payload) => payload);

		// Simultaneous updates
		await Promise.all([room.update(clientA, { title: 'Title A' }), room.update(clientB, { status: 'published' })]);

		// Verify final state in store
		const changes = mockData.get(`${uid}:changes`);

		expect(changes).toEqual({
			title: 'Title A',
			status: 'published',
		});

		// A should receive B's update
		const msgToA = vi
			.mocked(mockMessenger.sendClient)
			.mock.calls.find((c: any) => c[0] === 'abc' && c[1].action === 'update' && c[1].field === 'status');

		expect(msgToA).toBeDefined();
		expect(msgToA?.[1].changes).toBe('published');

		// B should receive A's update
		const msgToB = vi
			.mocked(mockMessenger.sendClient)
			.mock.calls.find((c: any) => c[0] === 'def' && c[1].action === 'update' && c[1].field === 'title');

		expect(msgToB).toBeDefined();
		expect(msgToB?.[1].changes).toBe('Title A');
	});

	test('last write wins', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(sanitizePayload).mockImplementation(async (payload) => payload);

		// A updates first
		await room.update(clientA, { title: 'Title A' });
		// B updates same field shortly after
		await room.update(clientB, { title: 'Title B' });

		// Verify final state in store
		const changes = mockData.get(`${uid}:changes`);

		expect(changes).toEqual({
			title: 'Title B',
		});

		// Verify the final state
		const updatesToA = vi
			.mocked(mockMessenger.sendClient)
			.mock.calls.filter((c: any) => c[0] === 'abc' && c[1].action === 'update' && c[1].field === 'title');

		expect(updatesToA.find((args: any) => args[1].changes === 'Title B')).toBeDefined();
	});

	test('broadcasts save action when item is updated externally', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		const mockService = { readOne: vi.fn().mockResolvedValue({ id: item, title: 'Updated' }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		// Simulate external update
		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'save',
			}),
		);
	});

	test('updates valid keys in changes on external update', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		// Pre-populate some changes
		mockData.set(`${uid}:changes`, { title: 'Pending', stale: 'Gone' });

		// Return item WITHOUT 'stale' field
		const mockService = { readOne: vi.fn().mockResolvedValue({ id: item, title: 'Updated' }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		// Simulate external update
		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		const updatedChanges = mockData.get(`${uid}:changes`);
		expect(updatedChanges).toEqual({ title: 'Pending' }); // 'stale' should be removed
	});

	test('reconciles M2O objects on external update', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		const m2oId = randomUUID();

		mockData.set(`${uid}:changes`, {
			m2o_field: {
				id: m2oId,
				name: 'M2O Item',
			},
		});

		vi.mocked(getSchema).mockResolvedValue({
			collections: {
				coll: { primary: 'id', fields: {} },
				related: { primary: 'id', fields: {} },
			},
			relations: [
				{
					collection: 'coll',
					field: 'm2o_field',
					related_collection: 'related',
				},
			],
		} as any);

		const mockService = { readOne: vi.fn().mockResolvedValue({ id: item, m2o_field: m2oId }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		expect(mockData.get(`${uid}:changes`)).toEqual({});
	});

	test('clears primitives that match saved result on external update', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		mockData.set(`${uid}:changes`, { title: 'Saved Title', status: 'draft' });

		const mockService = { readOne: vi.fn().mockResolvedValue({ id: item, title: 'Saved Title', status: 'published' }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		const updatedChanges = mockData.get(`${uid}:changes`);
		expect(updatedChanges).toEqual({ status: 'draft' });
	});

	test('clears relational fields entirely on external update', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		mockData.set(`${uid}:changes`, {
			title: 'Keep',
			comments: [{ id: 1, text: 'New comment' }],
			author: { id: 5, name: 'John' },
		});

		const mockService = {
			readOne: vi.fn().mockResolvedValue({
				id: item,
				title: 'Different',
				comments: [{ id: 1, text: 'New comment' }],
				author: { id: 5, name: 'John' },
			}),
		};

		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		const updatedChanges = mockData.get(`${uid}:changes`);
		expect(updatedChanges).toEqual({ title: 'Keep' });
	});

	test('clears O2M detailed update syntax on external update', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		mockData.set(`${uid}:changes`, {
			title: 'Keep',
			comments: {
				create: [{ text: 'New comment' }],
				update: [],
				delete: [],
			},
		});

		const mockService = {
			readOne: vi.fn().mockResolvedValue({
				id: item,
				title: 'Different',
				comments: [{ id: 1, text: 'New comment' }],
			}),
		};

		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		const updatedChanges = mockData.get(`${uid}:changes`);
		expect(updatedChanges).toEqual({ title: 'Keep' });
	});

	test('handles type mismatch in primary keys during external update', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const itemStr = '15';
		const itemNum = 15;
		const uid = getRoomHash('coll', itemStr, null);
		const room = new Room(uid, 'coll', itemStr, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		const mockService = { readOne: vi.fn().mockResolvedValue({ id: itemNum, title: 'Updated' }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [itemNum], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'save',
			}),
		);

		vi.mocked(mockMessenger.sendClient).mockClear();

		await room.onUpdateHandler({ keys: [99], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		expect(mockMessenger.sendClient).not.toHaveBeenCalled();
	});

	test('broadcasts save action to same user who updated', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		clientA.accountability = { user: 'user-a' } as any;

		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		vi.mocked(mockMessenger.sendClient).mockClear();

		const mockService = { readOne: vi.fn().mockResolvedValue({ id: item }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		// Simulate update by same user
		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, { accountability: { user: 'user-a' } } as any);

		expect(mockMessenger.sendClient).toHaveBeenCalled();
	});

	test('handles error in external update handler gracefully', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		const mockService = { readOne: vi.fn().mockRejectedValue(new Error('Service Failure')) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		const logger = useLogger();
		const errorSpy = vi.spyOn(logger, 'error');

		// Simulate external update
		await room.onUpdateHandler({ keys: [item], collection: 'coll' }, {
			accountability: { user: 'external-user' },
		} as any);

		expect(errorSpy).toHaveBeenCalledWith(expect.any(Error), expect.stringContaining('External update handler failed'));
	});

	test('broadcasts save action for system collections', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('directus_users', item, null);
		const room = new Room(uid, 'directus_users', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		const mockService = { readOne: vi.fn().mockResolvedValue({ id: item, title: 'Updated' }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [item], collection: 'directus_users' }, {
			accountability: { user: 'external-user' },
		} as any);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'save',
			}),
		);
	});

	test('broadcasts focus message to other clients', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);

		await room.focus(clientA, 'publish_date');

		expect(
			vi
				.mocked(mockMessenger.sendClient)
				.mock.calls.find((c: any) => c[0] === 'def' && c[1].action === 'focus' && c[1].field === 'publish_date')?.[1],
		).toEqual({
			action: 'focus',
			field: 'publish_date',
			connection: 'abc',
			type: 'collab',
			room: uid,
		});
	});

	test('retrieves current focus by user', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);

		// Client A focuses on title
		await room.focus(clientA, 'title');

		// Client A checks focus on title
		const checkA = await room.getFocusByUser('abc');
		expect(checkA).toBe('title');

		// Client B checks focus on title
		const checkB = await room.getFocusByUser('def');
		expect(checkB).toBeUndefined();
	});

	test('focus succeeds for unfocused field', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		// Acquire focus
		expect(await room.focus(clientA, 'title')).toBe(true);
		expect(await room.getFocusByUser('abc')).toBe('title');
	});

	test('focus fails when field already focused by another', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		// A acquires focus
		expect(await room.focus(clientA, 'title')).toBe(true);

		// B tries to acquire same field
		expect(await room.focus(clientB, 'title')).toBe(false);

		// Focus should still be with A
		expect(await room.getFocusByUser('abc')).toBe('title');
		expect(await room.getFocusByUser('def')).toBeUndefined();
	});

	describe('entries of a JSON list', () => {
		async function setup() {
			const clientA = mockWebSocketClient({ uid: 'abc' });
			const clientB = mockWebSocketClient({ uid: 'def' });
			const item = getTestItem();
			const uid = getRoomHash('coll', item, null);
			const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
			await room.ensureInitialized();
			await room.join(clientA);
			await room.join(clientB);
			vi.mocked(sanitizePayload).mockImplementation(async (payload) => payload);
			return { room, clientA, clientB, uid };
		}

		test('lets two people focus different blocks in the same field', async () => {
			const { room, clientA, clientB } = await setup();

			expect(await room.focus(clientA, 'blocks.a')).toBe(true);
			expect(await room.focus(clientB, 'blocks.b')).toBe(true);
			expect(await room.focus(clientB, 'blocks.a')).toBe(false);
		});

		test("doesn't let the whole field and a block in it be focused by different people", async () => {
			const { room, clientA, clientB } = await setup();

			expect(await room.focus(clientA, 'blocks.a')).toBe(true);
			expect(await room.focus(clientB, 'blocks')).toBe(false);

			expect(await room.focus(clientA, 'blocks')).toBe(true);
			expect(await room.focus(clientB, 'blocks.b')).toBe(false);
			expect(await room.getConflictingFocus('blocks.b', 'def')).toBe('abc');
			expect(await room.getConflictingFocus('blocks.b', 'abc')).toBeUndefined();
		});

		test("applies a patch to the held list, keeping another person's unsaved edits", async () => {
			const { room, clientA, clientB, uid } = await setup();

			const blocks = [
				{ id: 'a', headline: 'A' },
				{ id: 'b', headline: 'B' },
			];

			const patchA = { update: [{ id: 'a', headline: 'A2' }] };
			await room.update(clientA, { blocks: [{ id: 'a', headline: 'A2' }, blocks[1]] }, { blocks: patchA });

			// B started from the saved list, so its whole list still has the old A
			const patchB = { update: [{ id: 'b', headline: 'B2' }] };
			await room.update(clientB, { blocks: [blocks[0], { id: 'b', headline: 'B2' }] }, { blocks: patchB });

			expect((await room.getChanges())['blocks']).toEqual([
				{ id: 'a', headline: 'A2' },
				{ id: 'b', headline: 'B2' },
			]);

			const toA = vi
				.mocked(mockMessenger.sendClient)
				.mock.calls.filter((c: any) => c[0] === 'abc' && c[1].action === 'update')
				.at(-1)?.[1];

			expect(toA).toEqual({
				action: 'update',
				field: 'blocks',
				changes: [
					{ id: 'a', headline: 'A2' },
					{ id: 'b', headline: 'B2' },
				],
				patch: patchB,
				type: 'collab',
				room: uid,
			});
		});
	});

	test('focus allows refocus of same field', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		// Acquire focus
		expect(await room.focus(clientA, 'title')).toBe(true);

		// Refocus on same field
		expect(await room.focus(clientA, 'title')).toBe(true);
		expect(await room.getFocusByUser('abc')).toBe('title');
	});

	test('concurrent focus allows only one to succeed', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		// Both clients try to acquire focus simultaneously
		const [resultA, resultB] = await Promise.all([room.focus(clientA, 'title'), room.focus(clientB, 'title')]);

		// Exactly one should succeed
		const successes = [resultA, resultB].filter((r) => r === true);
		const failures = [resultA, resultB].filter((r) => r === false);

		expect(successes).toHaveLength(1);
		expect(failures).toHaveLength(1);
	});

	test('clears focus and broadcasts release message when focusing null', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		// A acquire focus
		await room.focus(clientA, 'title');
		expect(await room.getFocusByUser('abc')).toBe('title');

		vi.mocked(mockMessenger.sendClient).mockClear();

		// A release focus
		await room.focus(clientA, null);

		// Focus should be cleared
		expect(await room.getFocusByUser('abc')).toBeUndefined();

		// B should receive the release broadcast
		expect(
			vi
				.mocked(mockMessenger.sendClient)
				.mock.calls.find((c: any) => c[0] === 'def' && c[1].action === 'focus' && c[1].field === null)?.[1],
		).toEqual({
			action: 'focus',
			field: null,
			connection: 'abc',
			type: 'collab',
			room: uid,
		});
	});

	test('focus propagation respects recipient permissions', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(verifyPermissions).mockImplementation(async (acc, _coll, _item) => {
			if (acc?.user === 'user-abc') return ['*'];
			if (acc?.user === 'user-def') return ['title'];
			return [];
		});

		// A focuses on 'secret' (B cannot see this)
		await room.focus(clientA, 'secret');

		// B should NOT receive the focus message
		const msgToB = vi
			.mocked(mockMessenger.sendClient)
			.mock.calls.find((c: any) => c[0] === 'def' && c[1].action === 'focus');

		expect(msgToB).toBeUndefined();

		// A focuses on 'title' (B CAN see this)
		mockMessenger.sendClient.mockClear();
		await room.focus(clientA, 'title');

		expect(
			vi
				.mocked(mockMessenger.sendClient)
				.mock.calls.find((c: any) => c[0] === 'def' && c[1].action === 'focus' && c[1].field === 'title'),
		).toBeDefined();
	});

	test('batch focus releases on leave', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const clientB = mockWebSocketClient({ uid: 'def' });
		const item = getTestItem();
		const uid = getRoomHash('coll', item, null);
		const room = new Room(uid, 'coll', item, null, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);
		await room.join(clientB);

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);

		await room.focus(clientA, 'title');
		await room.focus(clientB, 'status');

		expect(await room.getFocusByUser('abc')).toBe('title');
		expect(await room.getFocusByUser('def')).toBe('status');

		vi.mocked(mockMessenger.sendClient).mockClear();

		// Client A leaves
		await room.leave('abc');

		// Focus on title should be released
		expect(await room.getFocusByUser('abc')).toBeUndefined();
		// Focus on status should still be there for B
		expect(await room.getFocusByUser('def')).toBe('status');
	});

	test('handles delete event', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const room = await roomManager.createRoom('articles', '1', null);

		const client = {
			uid: 1,
			accountability: { user: 'user1', role: null, roles: [], admin: false, app: false, ip: '::1' },
			send: vi.fn(),
		} as unknown as WebSocketClient;

		await room.join(client);

		roomManager.messenger.setRoomListener(room.uid, (message: any) => {
			if (message.action === 'close') {
				room.dispose();
			}
		});

		await room.onDeleteHandler({ keys: ['1'], collection: 'articles' }, {} as any);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			1,
			expect.objectContaining({
				type: 'collab',
				room: room.uid,
				action: 'delete',
			}),
		);

		// Room should be disposed with listeners removed
		expect(mockMessenger.removeRoomListener).toHaveBeenCalledWith(room.uid);
	});

	test('ignores delete event for other items', async () => {
		const roomManager = new RoomManager(mockMessenger);
		const room = await roomManager.createRoom('articles', '1', null);

		const client = {
			uid: 1,
			accountability: { user: 'user1', role: null, roles: [], admin: false, app: false, ip: '::1' },
			send: vi.fn(),
		} as unknown as WebSocketClient;

		await room.join(client);

		await room.onDeleteHandler({ keys: ['2'], collection: 'articles' }, {} as any);

		expect(mockMessenger.sendClient).not.toHaveBeenCalledWith(
			1,
			expect.objectContaining({
				action: 'delete',
			}),
		);
	});

	describe('close', () => {
		test('only one node becomes the leader during concurrent close', async () => {
			const item = getTestItem();
			const uid = getRoomHash('coll', item, null);
			const roomA = new Room(uid, 'coll', item, null, {}, mockMessenger);
			const roomB = new Room(uid, 'coll', item, null, {}, mockMessenger);

			await roomA.ensureInitialized();

			const [resultA, resultB] = await Promise.all([roomA.close({ force: true }), roomB.close({ force: true })]);

			expect([resultA, resultB]).toContain(true);
			expect([resultA, resultB]).toContain(false);

			expect(mockData.has(`${uid}:uid`)).toBe(false);
		});

		test('local clients are terminated directly with remotes via bus', async () => {
			const item = getTestItem();
			const uid = getRoomHash('coll', item, null);
			const room = new Room(uid, 'coll', item, null, {}, mockMessenger);

			const localClient = mockWebSocketClient({ uid: 'local-1' });

			await room.ensureInitialized();
			await room.join(localClient);

			await room.store(async (store) => {
				const clients = await store.get('clients');
				clients.push({ uid: 'remote-1', accountability: {} as any, color: 'blue' });
				await store.set('clients', clients);
			});

			vi.mocked(mockMessenger.hasClient).mockImplementation((id: any) => id === 'local-1');
			vi.mocked(mockMessenger.terminateClient).mockClear();

			await room.close({ force: true, terminate: true });

			expect(mockMessenger.terminateClient).toHaveBeenCalledWith('local-1');
			expect(mockMessenger.terminateClient).toHaveBeenCalledWith('remote-1');
		});

		test('follower still calls dispose() when force is true', async () => {
			const item = getTestItem();
			const uid = getRoomHash('coll', item, null);
			const room = new Room(uid, 'coll', item, null, {}, mockMessenger);

			const disposeSpy = vi.spyOn(room, 'dispose');
			vi.spyOn(room, 'getClients').mockResolvedValue([]);

			// Simulate someone else is leader
			vi.spyOn(mockData, 'has').mockReturnValue(false);

			const closed = await room.close({ force: true });

			expect(closed).toBe(false);
			expect(disposeSpy).toHaveBeenCalled();
		});

		test('follower does not call dispose() when force', async () => {
			const item = getTestItem();
			const uid = getRoomHash('coll', item, null);
			const room = new Room(uid, 'coll', item, null, {}, mockMessenger);

			const disposeSpy = vi.spyOn(room, 'dispose');
			vi.spyOn(room, 'getClients').mockResolvedValue([]);

			// Simulate someone else is leader
			vi.spyOn(mockData, 'has').mockReturnValue(false);

			const closed = await room.close({ force: false });

			expect(closed).toBe(false);
			expect(disposeSpy).not.toHaveBeenCalled();
		});
	});
});

describe('versioned room', () => {
	test('creates room with version property set', async () => {
		const item = getTestItem();
		const versionId = randomUUID();
		const uid = getRoomHash('coll', item, versionId);
		const room = new Room(uid, 'coll', item, versionId, {}, mockMessenger);
		await room.ensureInitialized();

		expect(room.version).toBe(versionId);
	});

	test('onUpdateHandler filters by version ID', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const versionId = randomUUID();
		const uid = getRoomHash('coll', item, versionId);
		const room = new Room(uid, 'coll', item, versionId, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		const mockService = { readOne: vi.fn().mockResolvedValue({ delta: { title: 'Updated' } }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		vi.mocked(mockMessenger.sendClient).mockClear();

		// Matching version
		await room.onUpdateHandler({ keys: [versionId] }, {} as any);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'save',
			}),
		);

		vi.mocked(mockMessenger.sendClient).mockClear();

		// Non-matching version
		await room.onUpdateHandler({ keys: [randomUUID()] }, {} as any);

		expect(mockMessenger.sendClient).not.toHaveBeenCalled();
	});

	test('onDeleteHandler triggers for matching version', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const versionId = randomUUID();
		const uid = getRoomHash('coll', item, versionId);
		const room = new Room(uid, 'coll', item, versionId, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		vi.mocked(mockMessenger.sendClient).mockClear();

		await room.onDeleteHandler({ keys: [versionId], collection: 'directus_versions' }, {} as any);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({
				action: 'delete',
			}),
		);
	});

	test('clears only JSON paths saved in the draft', async () => {
		const version = randomUUID();
		const uid = getRoomHash('coll', 1, version);
		const room = new Room(uid, 'coll', 1, version, {}, mockMessenger);
		await room.ensureInitialized();
		await room.join(mockWebSocketClient({ uid: 'abc' }));
		mockData.set(`${uid}:changes`, { 'blocks.a.title': 'Saved', 'blocks.b.title': 'Typing' });

		vi.mocked(getService).mockReturnValue({
			readOne: async () => ({
				delta: {
					blocks: [
						{ id: 'a', title: 'Saved' },
						{ id: 'b', title: 'Old' },
					],
				},
			}),
		} as any);

		await room.onUpdateHandler({ keys: [version] });
		expect(mockData.get(`${uid}:changes`)).toEqual({ 'blocks.b.title': 'Typing' });

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({ action: 'discard', fields: ['blocks.a.title'] }),
		);
	});

	test('preserves changes not in delta for versioned rooms', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const versionId = randomUUID();
		const uid = getRoomHash('coll', item, versionId);
		const room = new Room(uid, 'coll', item, versionId, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		mockData.set(`${uid}:changes`, { title: 'Pending Title', status: 'draft' });

		const mockService = { readOne: vi.fn().mockResolvedValue({ delta: { title: 'Saved Title' } }) };
		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [versionId] }, {} as any);

		const updatedChanges = mockData.get(`${uid}:changes`);

		expect(updatedChanges).toEqual({ title: 'Pending Title', status: 'draft' });
	});

	test('clears matching primitives from changes for versioned rooms', async () => {
		const clientA = mockWebSocketClient({ uid: 'abc' });
		const item = getTestItem();
		const versionId = randomUUID();
		const uid = getRoomHash('coll', item, versionId);
		const room = new Room(uid, 'coll', item, versionId, {}, mockMessenger);
		await room.ensureInitialized();

		await room.join(clientA);

		mockData.set(`${uid}:changes`, { title: 'Saved Title', status: 'draft' });

		const mockService = {
			readOne: vi.fn().mockResolvedValue({ delta: { title: 'Saved Title', status: 'published' } }),
		};

		vi.mocked(getService).mockReturnValue(mockService as any);

		await room.onUpdateHandler({ keys: [versionId] }, {} as any);

		const updatedChanges = mockData.get(`${uid}:changes`);

		expect(updatedChanges).toEqual({ status: 'draft' });
	});

	test('disposes room correctly', () => {
		const item = getTestItem();
		const versionId = randomUUID();
		const uid = getRoomHash('coll', item, versionId);
		const room = new Room(uid, 'coll', item, versionId, {}, mockMessenger);

		room.dispose();

		expect(mockMessenger.removeRoomListener).toHaveBeenCalledWith(room.uid);
	});
});

describe('getRoomHash', () => {
	test('unique for just collection', () => {
		expect(getRoomHash('abc', null, null)).toEqual(getRoomHash('abc', null, null));
		expect(getRoomHash('abc', null, null)).not.toEqual(getRoomHash('def', null, null));
	});

	test('unique for collection and item', () => {
		expect(getRoomHash('abc', '123', null)).toEqual(getRoomHash('abc', '123', null));
		expect(getRoomHash('abc', '123', null)).not.toEqual(getRoomHash('def', '123', null));
		expect(getRoomHash('abc', '123', null)).not.toEqual(getRoomHash('abc', '456', null));
	});

	test('unique for collection, item and version', () => {
		expect(getRoomHash('abc', '123', 'v1')).toEqual(getRoomHash('abc', '123', 'v1'));
		expect(getRoomHash('abc', '123', 'v1')).not.toEqual(getRoomHash('def', '123', 'v1'));
		expect(getRoomHash('abc', '123', 'v1')).not.toEqual(getRoomHash('abc', '456', 'v1'));
		expect(getRoomHash('abc', '123', 'v1')).not.toEqual(getRoomHash('abc', '123', 'v2'));
	});

	test('should return same hash for mixed string/number types', () => {
		expect(getRoomHash('abc', '123', null)).toEqual(getRoomHash('abc', 123, null));
		expect(getRoomHash('abc', 123, null)).toEqual(getRoomHash('abc', '123', null));
	});

	test('keeps the existing ids of rooms without a scope', () => {
		expect(getRoomHash('abc', '123', 'v1')).toEqual(createHash('sha256').update('abc-123-v1').digest('hex'));
		expect(getRoomHash('abc', '123', null)).toEqual(createHash('sha256').update('abc-123-').digest('hex'));
	});

	test('scoped keys containing the separator do not collide', () => {
		expect(getRoomHash('a-', 'b', null, 's')).not.toEqual(getRoomHash('a', '-b', null, 's'));
	});

	test('unique for scope', () => {
		expect(getRoomHash('abc', '123', null, 's1')).not.toEqual(getRoomHash('abc', '123', null));
		expect(getRoomHash('abc', '123', null, 's1')).not.toEqual(getRoomHash('abc', '123', null, 's2'));
	});
});

const pageSchema = new SchemaBuilder()
	.collection('pages', (c) => {
		c.field('id').id();
		c.field('blocks').m2a(['block', 'other']);
	})
	.collection('block', (c) => {
		c.field('id').id();
		c.field('title').string();
		c.field('subtitle').string();
		c.field('cards').o2m('cards', 'block');
	})
	.collection('other', (c) => {
		c.field('id').id();
		c.field('title').string();
	})
	.collection('cards', (c) => {
		c.field('id').id();
		c.field('block').m2o('block');
		c.field('name').string();
	})
	.build();

const blockEntry = (item: Record<string, unknown>, collection = 'block') => ({ id: 1, collection, item });

describe('scoped room', () => {
	const pageVersion = 'page-draft';

	async function createScopedRoom(changes: Record<string, unknown>) {
		const item = getTestItem();
		const uid = getRoomHash('block', item, null, pageVersion);
		const room = new Room(uid, 'block', item, null, {}, mockMessenger, pageVersion);
		await room.ensureInitialized();
		await room.join(mockWebSocketClient({ uid: 'abc' }));
		mockData.set(`${uid}:changes`, changes);
		vi.mocked(getSchema).mockResolvedValue(pageSchema);
		return { room, uid, item };
	}

	function mockDraft(delta: Record<string, unknown>) {
		vi.mocked(getService).mockReturnValue({
			readOne: vi.fn().mockResolvedValue({ collection: 'pages', delta }),
		} as any);
	}

	test('a draft save clears only the changes the draft now holds for the item', async () => {
		const { room, uid, item } = await createScopedRoom({ title: 'Saved', subtitle: 'Still typing' });

		mockDraft({ blocks: { update: [blockEntry({ id: item, title: 'Saved', subtitle: 'Old' })] } });

		vi.mocked(mockMessenger.sendClient).mockClear();

		await room.onUpdateHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);

		expect(mockData.get(`${uid}:changes`)).toEqual({ subtitle: 'Still typing' });

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({ action: 'discard', fields: ['title'] }),
		);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith('abc', expect.objectContaining({ action: 'save' }));
	});

	test('a draft save for other blocks keeps the item changes', async () => {
		const { room, uid } = await createScopedRoom({ title: 'Typing' });

		mockDraft({ blocks: { update: [blockEntry({ id: 'another-block', title: 'Typing' })] } });

		await room.onUpdateHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);

		expect(mockData.get(`${uid}:changes`)).toEqual({ title: 'Typing' });
	});

	test("a saved row in another collection with the same key doesn't clear the item changes", async () => {
		const { room, uid, item } = await createScopedRoom({ title: 'Sale' });

		mockDraft({ blocks: { update: [blockEntry({ id: item, title: 'Sale' }, 'other')] } });

		await room.onUpdateHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);

		expect(mockData.get(`${uid}:changes`)).toEqual({ title: 'Sale' });
	});

	test('a relational change clears only once the draft holds all of it', async () => {
		const pending = { create: [{ name: 'Mine' }], update: [], delete: [] };
		const { room, uid, item } = await createScopedRoom({ cards: pending });

		mockDraft({ blocks: { update: [blockEntry({ id: item, cards: { create: [{ name: 'Theirs' }] } })] } });
		await room.onUpdateHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);
		expect(mockData.get(`${uid}:changes`)).toEqual({ cards: pending });

		mockDraft({
			blocks: {
				update: [blockEntry({ id: item, cards: { create: [{ name: 'Theirs' }, { name: 'Mine', _user: 'u' }] } })],
			},
		});

		await room.onUpdateHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);
		expect(mockData.get(`${uid}:changes`)).toEqual({});
	});

	test('one stored new row only accounts for one identical pending new row', async () => {
		const pending = { create: [{ name: 'New' }, { name: 'New' }], update: [], delete: [] };
		const { room, uid, item } = await createScopedRoom({ cards: pending });

		mockDraft({ blocks: { update: [blockEntry({ id: item, cards: { create: [{ name: 'New' }] } })] } });
		await room.onUpdateHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);

		expect(mockData.get(`${uid}:changes`)).toEqual({ cards: pending });
	});

	test('a nested value counts as saved even though the draft stamps it', async () => {
		const { room, uid, item } = await createScopedRoom({ meta: { label: 'Saved' } });

		mockDraft({
			blocks: { update: [blockEntry({ id: item, meta: { label: 'Saved', _user: 'u', _date: 'd' } })] },
		});

		await room.onUpdateHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);

		expect(mockData.get(`${uid}:changes`)).toEqual({});
	});

	test('uses the draft the handler already read', async () => {
		const { room, uid, item } = await createScopedRoom({ title: 'Saved' });
		const readOne = vi.fn().mockResolvedValue({ collection: 'pages', item: 'page-1' });
		vi.mocked(getService).mockReturnValue({ readOne } as any);

		await room.onScopeSave({
			collection: 'pages',
			delta: { blocks: { update: [blockEntry({ id: item, title: 'Saved' })] } },
		});

		// Only the draft's owner is looked up, for the access check, not the whole draft
		expect(readOne).not.toHaveBeenCalledWith(pageVersion);
		expect(mockData.get(`${uid}:changes`)).toEqual({});
	});

	test('sends nothing to someone who can no longer read the draft', async () => {
		const { room, item } = await createScopedRoom({ title: 'Saved' });

		vi.mocked(verifyPermissions).mockImplementation(async (_accountability, collection) =>
			collection === 'directus_versions' ? null : ['*'],
		);

		vi.mocked(mockMessenger.sendClient).mockClear();

		await room.onScopeSave({
			collection: 'pages',
			delta: { blocks: { update: [blockEntry({ id: item, title: 'Saved' })] } },
		});

		expect(mockMessenger.sendClient).not.toHaveBeenCalled();

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);
	});

	test('only names cleared fields the recipient may read', async () => {
		const { room, item } = await createScopedRoom({ title: 'Saved', secret: 'Saved too' });

		vi.mocked(verifyPermissions).mockImplementation(async (_accountability, collection) =>
			collection === 'block' ? ['title'] : ['*'],
		);

		vi.mocked(mockMessenger.sendClient).mockClear();

		await room.onScopeSave({
			collection: 'pages',
			delta: { blocks: { update: [blockEntry({ id: item, title: 'Saved', secret: 'Saved too' })] } },
		});

		expect(mockMessenger.sendClient).toHaveBeenCalledWith(
			'abc',
			expect.objectContaining({ action: 'discard', fields: ['title'] }),
		);

		vi.mocked(verifyPermissions).mockResolvedValue(['*']);
	});

	test('deleting the draft closes the room', async () => {
		const { room } = await createScopedRoom({});

		vi.mocked(mockMessenger.sendClient).mockClear();

		await room.onDeleteHandler({ keys: [pageVersion], collection: 'directus_versions' }, {} as any);

		expect(mockMessenger.sendClient).toHaveBeenCalledWith('abc', expect.objectContaining({ action: 'delete' }));
	});
});

describe('findItemValues', () => {
	test('finds the item in nested create and update entries', () => {
		const delta = {
			blocks: {
				create: [{ collection: 'block', item: { id: 'b1', title: 'New' } }],
				update: [blockEntry({ id: 'b2', title: 'Edited' })],
			},
		};

		const find = (item: string | null) => findItemValues(pageSchema, delta, 'pages', { collection: 'block', item });

		expect(find('b2')).toEqual([{ id: 'b2', title: 'Edited' }]);
		expect(find('b1')).toEqual([{ id: 'b1', title: 'New' }]);
		expect(find('missing')).toEqual([]);
		expect(find(null)).toEqual([]);
	});

	test('skips rows of other collections and the junction rows that share the key', () => {
		const delta = { blocks: { update: [blockEntry({ id: 1, title: 'Other' }, 'other')] } };

		expect(findItemValues(pageSchema, delta, 'pages', { collection: 'block', item: 1 })).toEqual([]);
	});
});
