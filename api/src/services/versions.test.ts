import { SchemaBuilder } from '@directus/schema-builder';
import { afterEach, describe, expect, test, vi } from 'vitest';
import emitter from '../emitter.js';
import { validateAccess } from '../permissions/modules/validate-access/validate-access.js';
import { createMockKnex, resetKnexMocks } from '../test-utils/knex.js';
import { ActivityService } from './activity.js';
import { ItemsService } from './items.js';
import { RevisionsService } from './revisions.js';
import { VersionsService } from './versions.js';

vi.mock('../../src/database/index', async () => {
	const { mockDatabase } = await import('../test-utils/database.js');
	return mockDatabase();
});

vi.mock('../database/helpers/index.js', () => ({
	getHelpers: vi.fn(() => ({
		date: {
			writeTimestamp: vi.fn((value: string) => value),
		},
	})),
}));

vi.mock('../cache.js', async () => {
	const { mockCache } = await import('../test-utils/cache.js');
	return mockCache();
});

vi.mock('../utils/should-clear-cache.js');

vi.mock('../permissions/modules/validate-access/validate-access.js', () => ({ validateAccess: vi.fn() }));

vi.mock('./payload.js', () => {
	const PayloadService = vi.fn();
	PayloadService.prototype.prepareDelta = vi.fn().mockImplementation(async (delta: unknown) => delta);
	return { PayloadService };
});

vi.mock('./items.js', async () => {
	const { mockItemsService } = await import('../test-utils/services/items-service.js');
	return mockItemsService();
});

vi.mock('./revisions.js', async () => {
	const { mockRevisionsService } = await import('../test-utils/services/revisions-service.js');
	return mockRevisionsService();
});

vi.mock('./activity.js', async () => {
	const { mockItemsService } = await import('../test-utils/services/items-service.js');
	return { ActivityService: mockItemsService().ItemsService };
});

vi.mock('./collections.js', () => {
	const CollectionsService = vi.fn(function (this: any) {
		return this;
	});

	CollectionsService.prototype.readOne = vi.fn().mockResolvedValue({ meta: { versioning: true } });

	return { CollectionsService };
});

const schema = new SchemaBuilder()
	.collection('articles_track_all', (c) => {
		c.field('id').id();
		c.field('title').string();
	})
	.options({ accountability: 'all' })
	.collection('articles_track_activity', (c) => {
		c.field('id').id();
		c.field('title').string();
	})
	.options({ accountability: 'activity' })
	.collection('articles_track_none', (c) => {
		c.field('id').id();
		c.field('title').string();
	})
	.options({ accountability: null })
	.collection('singleton_collection', (c) => {
		c.field('id').id();
		c.field('title').string();
	})
	.options({ singleton: true })
	.collection('articles_with_json', (c) => {
		c.field('id').id();
		c.field('title').string();
		c.field('body').json();
		c.field('blocks').o2m('article_blocks', 'article_id');
		c.field('slots').o2m('article_slots', 'article_id');
	})
	.options({ accountability: 'all' })
	.collection('article_blocks', (c) => {
		c.field('id').id();
		c.field('article_id').m2o('articles_with_json');
		c.field('author').m2o('block_authors');
		c.field('tags').o2m('block_tags', 'block_id');
		c.field('content').json();
		c.field('label').string();
	})
	.options({ accountability: 'all' })
	.collection('block_authors', (c) => {
		c.field('id').id();
		c.field('name').string();
	})
	.options({ accountability: 'all' })
	.collection('article_slots', (c) => {
		c.field('id').id();
		c.field('article_id').m2o('articles_with_json');
		c.field('collection').string();
		c.field('item').a2o(['block_authors', 'block_tags']);
	})
	.options({ accountability: 'all' })
	.collection('block_tags', (c) => {
		c.field('id').id();
		c.field('block_id').m2o('article_blocks');
		c.field('name').string();
	})
	.options({ accountability: 'all' })
	.build();

describe('Integration Tests', () => {
	const { db, tracker, mockSchemaBuilder } = createMockKnex();

	afterEach(() => {
		resetKnexMocks(tracker, mockSchemaBuilder);

		vi.clearAllMocks();
	});

	describe('Services / Versions', () => {
		const service = new VersionsService({ knex: db, schema });

		describe('save respects collection accountability tracking', () => {
			test('should skip activity and revision when collection accountability is null', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_none',
					item: 1,
				});

				await service.save(1, { title: 'Updated' });

				expect(ActivityService.prototype.createOne).not.toHaveBeenCalled();
				expect(RevisionsService.prototype.createOne).not.toHaveBeenCalled();

				expect(ItemsService.prototype.updateOne).toHaveBeenCalledWith(
					1,
					expect.objectContaining({ delta: expect.any(Object) }),
				);
			});

			test('should create activity without revision when collection accountability is "activity"', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_activity',
					item: 1,
				});

				await service.save(1, { title: 'Updated' });

				expect(ActivityService.prototype.createOne).toHaveBeenCalledTimes(1);
				expect(RevisionsService.prototype.createOne).not.toHaveBeenCalled();
			});

			test('should create activity and revision when collection accountability is "all"', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_all',
					item: 2,
				});

				await service.save(1, { title: 'Updated' });

				expect(ActivityService.prototype.createOne).toHaveBeenCalledWith(
					expect.objectContaining({ action: 'version_save', collection: 'articles_track_all', item: 2 }),
				);

				expect(RevisionsService.prototype.createOne).toHaveBeenCalledWith(
					expect.objectContaining({ collection: 'articles_track_all', item: 2, version: 1, activity: 1 }),
				);
			});
		});

		describe('save change tracking on json fields', () => {
			const body = {
				time: 1786711000000,
				version: '2.31.2',
				blocks: [
					{ id: 'blk-one', type: 'paragraph', data: { text: 'First block' } },
					{ id: 'blk-two', type: 'paragraph', data: { text: 'Second block' } },
				],
			};

			test('should not inject change tracking into json field values', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
				});

				const result = await service.save(1, { body: structuredClone(body) });

				expect(result['body']).toEqual(body);
			});

			test('should still track changes on the item itself when a json field changes', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
				});

				const result = await service.save(1, { body: structuredClone(body) });

				expect(result).toHaveProperty('_date');
			});

			test('should still track changes on related items while leaving their json values alone', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
				});

				const result = await service.save(1, {
					blocks: {
						create: [],
						update: [{ id: 5, label: 'Updated', content: structuredClone(body) }],
						delete: [],
					},
				});

				const block = result['blocks'].update[0];

				expect(block).toHaveProperty('_date');
				expect(block.content).toEqual(body);
			});

			test('should track changes on related items nested at any depth', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
				});

				const result = await service.save(1, {
					blocks: {
						create: [
							{
								label: 'Nested',
								author: { name: 'New author' },
								tags: { create: [{ name: 'New tag' }], update: [], delete: [] },
							},
						],
						update: [],
						delete: [],
					},
				});

				const block = result['blocks'].create[0];

				expect(block).toHaveProperty('_date');
				expect(block.author).toHaveProperty('_date');
				expect(block.tags.create[0]).toHaveProperty('_date');
			});

			test('should track changes on related items when only one action list is sent', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
				});

				const result = await service.save(1, { blocks: { update: [{ id: 5, label: 'Updated' }] } });

				expect(result['blocks'].update[0]).toHaveProperty('_date');
			});

			test('should track changes on related items passed as a plain array', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
				});

				const result = await service.save(1, { blocks: [{ id: 5, label: 'Updated' }] });

				expect(result['blocks'][0]).toHaveProperty('_date');
			});

			test('should return json field values unchanged when saved repeatedly', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
				});

				const first = await service.save(1, { body: structuredClone(body) });

				// Second save starts from the delta the first one persisted, as consecutive auto-saves do
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: structuredClone(first),
				});

				const second = await service.save(1, { body: structuredClone(body) });

				expect(second['body']).toEqual(first['body']);
			});
		});

		describe('save with mergeChanges', () => {
			// The mock client compiles no lock clauses of its own
			const compiler = Object.getPrototypeOf(db.client.queryCompiler(db.queryBuilder()));
			compiler.forUpdate ??= () => 'for update';

			const stored = {
				blocks: { create: [], update: [{ id: 1, label: 'Mine' }], delete: [] },
			};

			test('keeps stored changes to other rows of the same field', async () => {
				tracker.on.select('directus_versions').response([{ id: 1 }]);

				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: structuredClone(stored),
				});

				const result = await service.save(
					1,
					{ blocks: { create: [], update: [{ id: 2, label: 'Theirs' }], delete: [] } },
					{ mergeChanges: true },
				);

				expect(result['blocks'].update.map((entry: any) => entry.label)).toEqual(['Mine', 'Theirs']);
			});

			test('locks the version row before reading it', async () => {
				tracker.on.select('directus_versions').response([{ id: 1 }]);

				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: structuredClone(stored),
				});

				await service.save(1, { title: 'Updated' }, { mergeChanges: true });

				const lock = tracker.history.select.find(({ sql }) => sql.includes('for update'));
				expect(lock).toBeDefined();
				// Oracle rejects FOR UPDATE on the row-limit subquery Knex builds for first()
				expect(lock!.sql).not.toContain('limit');
			});

			test('sends events only after the save commits', async () => {
				tracker.on.select('directus_versions').response([{ id: 1 }]);

				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: structuredClone(stored),
				});

				const event = { event: 'versions.update', meta: {}, context: {} } as any;
				const emitAction = vi.spyOn(emitter, 'emitAction').mockImplementationOnce(() => undefined);

				vi.spyOn(ItemsService.prototype, 'updateOne').mockImplementationOnce(async (key, _data, opts) => {
					expect(emitAction).not.toHaveBeenCalled();
					opts?.bypassEmitAction?.(event);
					return key;
				});

				await service.save(1, { title: 'Updated' }, { mergeChanges: true });

				expect(emitAction).toHaveBeenCalledWith(event.event, event.meta, event.context);
			});

			test("sends no events when the save doesn't commit", async () => {
				tracker.on.select('directus_versions').response([{ id: 1 }]);

				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: structuredClone(stored),
				});

				const emitAction = vi.spyOn(emitter, 'emitAction').mockImplementationOnce(() => undefined);

				vi.spyOn(ItemsService.prototype, 'updateOne').mockImplementationOnce(async (_key, _data, opts) => {
					opts?.bypassEmitAction?.({ event: 'versions.update', meta: {}, context: {} } as any);
					throw new Error('Write failed');
				});

				await expect(service.save(1, { title: 'Updated' }, { mergeChanges: true })).rejects.toThrow('Write failed');

				expect(emitAction).not.toHaveBeenCalled();
			});

			test('sends only the events of the attempt that commits when the transaction is retried', async () => {
				tracker.on.select('directus_versions').response([{ id: 1 }]);

				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: structuredClone(stored),
				});

				const emitAction = vi.spyOn(emitter, 'emitAction').mockImplementation(() => undefined);
				const failed = { event: 'versions.update', meta: { attempt: 1 }, context: {} } as any;
				const committed = { event: 'versions.update', meta: { attempt: 2 }, context: {} } as any;

				vi.spyOn(ItemsService.prototype, 'updateOne')
					.mockImplementationOnce(async (_key, _data, opts) => {
						opts?.bypassEmitAction?.(failed);
						// A Postgres deadlock, which the transaction helper retries
						throw Object.assign(new Error('Deadlock'), { code: '40P01' });
					})
					.mockImplementationOnce(async (key, _data, opts) => {
						opts?.bypassEmitAction?.(committed);
						return key;
					});

				await service.save(1, { title: 'Updated' }, { mergeChanges: true });

				expect(emitAction).toHaveBeenCalledTimes(1);
				expect(emitAction).toHaveBeenCalledWith(committed.event, committed.meta, committed.context);
			});

			// MySQL fixes a transaction's snapshot at its first read, so any read in it before the lock would miss
			// a save committed while this one waited
			test('reads nothing inside the transaction before taking the lock', async () => {
				tracker.on.select('directus_versions').response([{ id: 1 }]);

				const reads: { inTransaction: boolean; locked: boolean }[] = [];

				vi.spyOn(ItemsService.prototype, 'readOne').mockImplementation(async function (this: ItemsService) {
					reads.push({
						inTransaction: !!this.knex.isTransaction,
						locked: tracker.history.select.some(({ sql }) => sql.includes('for update')),
					});

					return { collection: 'articles_with_json', item: 1, delta: structuredClone(stored) };
				});

				await service.save(1, { title: 'Updated' }, { mergeChanges: true });

				expect(reads.filter((read) => read.inTransaction).every((read) => read.locked)).toBe(true);
				expect(reads.some((read) => read.inTransaction)).toBe(true);
			});

			test('replaces the stored field without it, as before', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: structuredClone(stored),
				});

				const result = await service.save(1, {
					blocks: { create: [], update: [{ id: 2, label: 'Theirs' }], delete: [] },
				});

				expect(result['blocks'].update.map((entry: any) => entry.label)).toEqual(['Theirs']);
			});
		});

		describe('save with patchRevision', () => {
			test('should coalesce into latest revision and skip new activity when one exists', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_all',
					item: 2,
					delta: { title: 'Old' },
				});

				vi.spyOn(RevisionsService.prototype, 'readByQuery').mockResolvedValue([
					{ id: 42, data: { id: 2, title: 'Old' }, delta: { title: 'Old' } },
				]);

				await service.save(1, { title: 'Newer' }, { patchRevision: true });

				expect(ActivityService.prototype.createOne).not.toHaveBeenCalled();
				expect(RevisionsService.prototype.createOne).not.toHaveBeenCalled();

				expect(RevisionsService.prototype.updateOne).toHaveBeenCalledWith(42, {
					data: expect.objectContaining({ title: 'Newer' }),
					delta: expect.objectContaining({ title: 'Newer' }),
				});
			});

			test('should fall back to creating activity + revision when no prior revision exists', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_all',
					item: 2,
				});

				vi.spyOn(RevisionsService.prototype, 'readByQuery').mockResolvedValue([]);

				await service.save(1, { title: 'First' }, { patchRevision: true });

				expect(ActivityService.prototype.createOne).toHaveBeenCalledTimes(1);
				expect(RevisionsService.prototype.createOne).toHaveBeenCalledTimes(1);
				expect(RevisionsService.prototype.updateOne).not.toHaveBeenCalled();
			});

			test('should create activity (no revision) under "activity" tracking even with patchRevision', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_activity',
					item: 1,
				});

				await service.save(1, { title: 'Updated' }, { patchRevision: true });

				expect(ActivityService.prototype.createOne).toHaveBeenCalledTimes(1);
				expect(RevisionsService.prototype.createOne).not.toHaveBeenCalled();
				expect(RevisionsService.prototype.updateOne).not.toHaveBeenCalled();
			});

			test('should NOT coalesce when latest revision belongs to a different user', async () => {
				const serviceAsUserB = new VersionsService({
					knex: db,
					schema,
					accountability: { user: 'user-b', role: null, admin: false, app: false, roles: [] } as any,
				});

				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_all',
					item: 2,
					delta: { title: 'Old' },
				});

				vi.spyOn(RevisionsService.prototype, 'readByQuery').mockResolvedValue([
					{
						id: 42,
						data: { title: 'A wrote this' },
						delta: { title: 'A wrote this' },
						activity: { user: 'user-a' },
					},
				]);

				await serviceAsUserB.save(1, { title: 'B wrote this' }, { patchRevision: true });

				expect(RevisionsService.prototype.updateOne).not.toHaveBeenCalled();

				expect(ActivityService.prototype.createOne).toHaveBeenCalledWith(
					expect.objectContaining({ user: 'user-b', action: 'version_save' }),
				);

				expect(RevisionsService.prototype.createOne).toHaveBeenCalledTimes(1);
			});

			test('should coalesce when latest revision belongs to the same user', async () => {
				const serviceAsUserA = new VersionsService({
					knex: db,
					schema,
					accountability: { user: 'user-a', role: null, admin: false, app: false, roles: [] } as any,
				});

				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_track_all',
					item: 2,
					delta: { title: 'Old' },
				});

				vi.spyOn(RevisionsService.prototype, 'readByQuery').mockResolvedValue([
					{
						id: 42,
						data: { title: 'A first edit' },
						delta: { title: 'A first edit' },
						activity: { user: 'user-a' },
					},
				]);

				await serviceAsUserA.save(1, { title: 'A second edit' }, { patchRevision: true });

				expect(RevisionsService.prototype.updateOne).toHaveBeenCalledWith(42, {
					data: expect.objectContaining({ title: 'A second edit' }),
					delta: expect.objectContaining({ title: 'A second edit' }),
				});

				expect(ActivityService.prototype.createOne).not.toHaveBeenCalled();
				expect(RevisionsService.prototype.createOne).not.toHaveBeenCalled();
			});
		});

		describe('createOne item-less on singleton', () => {
			test('throws when the singleton already contains a published item', async () => {
				tracker.on.select('singleton_collection').response([{ id: 1 }]);

				await expect(
					service.createOne({ key: 'draft', collection: 'singleton_collection', item: null }),
				).rejects.toThrowError(/already contains an item/);
			});

			test('throws when the singleton already has an item-less version', async () => {
				tracker.on.select('singleton_collection').response([]);

				vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([{ count: 1 }] as any);

				await expect(
					service.createOne({ key: 'draft', collection: 'singleton_collection', item: null }),
				).rejects.toThrowError(/already has an item-less version/);
			});

			test('succeeds when the singleton is empty and has no prior item-less version', async () => {
				tracker.on.select('singleton_collection').response([]);

				vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([{ count: 0 }] as any);

				await expect(
					service.createOne({ key: 'draft', collection: 'singleton_collection', item: null }),
				).resolves.not.toThrow();
			});

			test('succeeds on a non-singleton collection without consulting singleton state', async () => {
				const selectSpy = vi.fn();

				tracker.on.select('articles_track_all').response((q) => {
					selectSpy(q);
					return [];
				});

				await expect(
					service.createOne({ key: 'draft', collection: 'articles_track_all', item: null }),
				).resolves.not.toThrow();

				expect(selectSpy).not.toHaveBeenCalled();
			});
		});

		describe('updateMany to item-less on singleton', () => {
			test('throws when the singleton already contains a published item', async () => {
				vi.spyOn(VersionsService.prototype, 'readOne').mockResolvedValue({
					collection: 'singleton_collection',
					item: '1',
					key: 'draft',
				} as any);

				tracker.on.select('singleton_collection').response([{ id: 1 }]);

				await expect(service.updateMany(['version-id'], { item: null })).rejects.toThrowError(
					/already contains an item/,
				);
			});

			test('throws when another item-less version already exists', async () => {
				vi.spyOn(VersionsService.prototype, 'readOne').mockResolvedValue({
					collection: 'singleton_collection',
					item: '1',
					key: 'draft',
				} as any);

				tracker.on.select('singleton_collection').response([]);

				vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([{ count: 1 }] as any);

				await expect(service.updateMany(['version-id'], { item: null })).rejects.toThrowError(
					/already has an item-less version/,
				);
			});

			test('succeeds when the singleton is empty and has no other item-less version', async () => {
				vi.spyOn(VersionsService.prototype, 'readOne').mockResolvedValue({
					collection: 'singleton_collection',
					item: '1',
					key: 'draft',
				} as any);

				tracker.on.select('singleton_collection').response([]);

				vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([{ count: 0 }] as any);

				await expect(service.updateMany(['version-id'], { item: null })).resolves.not.toThrow();
			});

			test('renaming an existing item-less version does not count itself as a conflict', async () => {
				vi.spyOn(VersionsService.prototype, 'readOne').mockResolvedValue({
					collection: 'singleton_collection',
					item: null,
					key: 'draft',
				} as any);

				tracker.on.select('singleton_collection').response([]);

				const readByQuerySpy = vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([{ count: 0 }] as any);

				await expect(service.updateMany(['version-id'], { name: 'Renamed' })).resolves.not.toThrow();

				expect(readByQuerySpy).toHaveBeenCalledWith(
					expect.objectContaining({
						filter: expect.objectContaining({ id: { _neq: 'version-id' } }),
					}),
				);
			});
		});

		describe('promote item-less version on singleton', () => {
			test('throws when the singleton already contains a published item', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'singleton_collection',
					item: null,
					delta: { title: 'Promoted' },
				});

				tracker.on.select('singleton_collection').response([{ id: 1 }]);

				await expect(service.promote('version-id')).rejects.toThrowError(/already contains an item/);

				expect(ItemsService.prototype.createOne).not.toHaveBeenCalled();
			});

			test('creates the singleton item when empty', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'singleton_collection',
					item: null,
					delta: { title: 'Promoted' },
				});

				tracker.on.select('singleton_collection').response([]);

				vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue('new-item-id');
				vi.spyOn(VersionsService.prototype, 'updateOne').mockResolvedValue('version-id');

				await expect(service.promote('version-id')).resolves.toBe('new-item-id');

				expect(ItemsService.prototype.createOne).toHaveBeenCalledWith(
					expect.objectContaining({ title: 'Promoted' }),
					expect.any(Object),
				);

				expect(VersionsService.prototype.updateOne).toHaveBeenCalledWith('version-id', { item: 'new-item-id' });
			});
		});

		describe('save authorization', () => {
			const user = { user: 'user-a', role: null, admin: false, app: false, roles: [] } as any;
			const serviceAsUser = new VersionsService({ knex: db, schema, accountability: user });

			test('checks the item and the related rows a change writes before saving', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: null,
				});

				await serviceAsUser.save(1, {
					id: 1,
					title: 'New',
					blocks: {
						create: [{ label: 'A', tags: { create: [{ name: 'x' }], update: [], delete: [] } }],
						update: [{ id: 2 }],
						delete: [3],
					},
				});

				const calls = vi.mocked(validateAccess).mock.calls.map(([options]) => options);

				expect(calls).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ action: 'read', collection: 'articles_with_json', primaryKeys: [1] }),
						expect.objectContaining({
							action: 'update',
							collection: 'articles_with_json',
							primaryKeys: [1],
							fields: ['title', 'blocks'],
						}),
						expect.objectContaining({ action: 'create', collection: 'article_blocks' }),
						expect.objectContaining({ action: 'update', collection: 'article_blocks' }),
						expect.objectContaining({ action: 'create', collection: 'block_tags' }),
					]),
				);

				// Removing a row from a one-to-many unlinks it by default, which takes update, not delete
				expect(calls).not.toContainEqual(expect.objectContaining({ action: 'delete', collection: 'article_blocks' }));
			});

			const nestedActions = () =>
				vi
					.mocked(validateAccess)
					.mock.calls.map(([options]) => `${options.action}:${options.collection}`)
					.filter((entry) => !entry.endsWith(':articles_with_json'));

			const slotUpdate = { slots: { create: [], update: [{ id: 5, item: { id: 7, name: 'x' } }], delete: [] } };

			test("checks a many-to-any row's collection from the draft when the save leaves it out", async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: {
						slots: { create: [], update: [{ id: 5, collection: 'block_authors', item: { id: 7 } }], delete: [] },
					},
				});

				await serviceAsUser.save(1, slotUpdate);

				expect(nestedActions()).toEqual(expect.arrayContaining(['update:article_slots', 'update:block_authors']));
			});

			test("checks a many-to-any row's collection from the database when the draft doesn't hold it", async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: null,
				});

				tracker.on.select('article_slots').response([{ collection: 'block_tags' }]);
				tracker.on.select('block_tags').response([{ id: 7 }]);

				await serviceAsUser.save(1, slotUpdate);

				expect(nestedActions()).toEqual(expect.arrayContaining(['update:article_slots', 'update:block_tags']));
			});

			test("refuses a many-to-any change whose collection can't be found", async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: null,
				});

				tracker.on.select('article_slots').response([]);

				await expect(serviceAsUser.save(1, slotUpdate)).rejects.toThrow(/"collection" is required/);
				expect(ItemsService.prototype.updateOne).not.toHaveBeenCalled();
			});

			test.each([['block_authors'], 7, '', 'articles_with_json'])(
				'refuses a many-to-any change whose collection is %j',
				async (collection) => {
					vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
						collection: 'articles_with_json',
						item: 1,
						delta: null,
					});

					const change = { slots: { create: [], update: [{ id: 5, collection, item: { id: 7 } }], delete: [] } };

					await expect(serviceAsUser.save(1, change)).rejects.toThrow(/must be one of the allowed collections/);
					expect(ItemsService.prototype.updateOne).not.toHaveBeenCalled();
				},
			);

			test('checks a to-one row with a key that does not exist yet as a create', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: null,
				});

				tracker.on.select('article_slots').response([]);
				tracker.on.select('block_tags').response([]);

				await serviceAsUser.save(1, {
					slots: {
						create: [],
						update: [{ id: 5, collection: 'block_tags', item: { id: 999, name: 'new' } }],
						delete: [],
					},
				});

				expect(nestedActions()).toEqual(expect.arrayContaining(['create:block_tags']));
				expect(nestedActions()).not.toContain('update:block_tags');
			});

			test('refuses changes nested deeper than the permission check follows', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: null,
				});

				tracker.on.select('article_blocks').response([{ id: 1 }]);

				// Each block holds a tag, each tag points back at a block, and so on
				let block: Record<string, unknown> = { id: 1, label: 'deep' };

				for (let level = 0; level < 6; level++) {
					block = { id: 1, tags: { create: [], update: [{ id: 1, block_id: block }], delete: [] } };
				}

				await expect(serviceAsUser.save(1, { blocks: { create: [], update: [block], delete: [] } })).rejects.toThrow(
					/nested more than/,
				);
			});

			test('refuses the save when the caller may not edit the item', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: null,
				});

				vi.mocked(validateAccess).mockImplementation(async (options) => {
					if (options.action === 'update') throw new Error('forbidden');
				});

				await expect(serviceAsUser.save(1, { title: 'New' })).rejects.toThrow('forbidden');

				expect(ItemsService.prototype.updateOne).not.toHaveBeenCalled();

				vi.mocked(validateAccess).mockReset();
			});

			test('skips the checks for admins and calls without accountability', async () => {
				vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
					collection: 'articles_with_json',
					item: 1,
					delta: null,
				});

				await service.save(1, { title: 'New' });

				await new VersionsService({ knex: db, schema, accountability: { ...user, admin: true } }).save(1, {
					title: 'New',
				});

				expect(validateAccess).not.toHaveBeenCalled();
			});
		});

		describe('createMany duplicate-key check', () => {
			test('allows multiple itemless versions sharing the same key + collection', async () => {
				await expect(
					service.createMany([
						{ key: 'draft', name: 'bulk A', collection: 'articles_track_all' },
						{ key: 'draft', name: 'bulk B', collection: 'articles_track_all' },
					]),
				).resolves.toBeDefined();

				expect(ItemsService.prototype.createMany).toHaveBeenCalledTimes(1);
			});

			test('still rejects duplicate key + collection + item within the batch', async () => {
				await expect(
					service.createMany([
						{ key: 'draft', collection: 'articles_track_all', item: '1' },
						{ key: 'draft', collection: 'articles_track_all', item: '1' },
					]),
				).rejects.toThrow(/Cannot create multiple versions/);

				expect(ItemsService.prototype.createMany).not.toHaveBeenCalled();
			});
		});
	});
});
