import type { Relation } from '@directus/types';
import type { ListData } from '@directus/visual-editing/types';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useBlockLists } from './use-block-lists';
import api from '@/api';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';
import { useUserStore } from '@/stores/user';

vi.mock('@/api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock('@/utils/unexpected-error', () => ({ unexpectedError: vi.fn() }));

/** A page of blocks, where a hero links to a button group that holds a sorted list of buttons */
const RELATIONS = [
	{
		collection: 'page_blocks',
		field: 'pages_id',
		related_collection: 'pages',
		meta: { one_field: 'blocks', junction_field: 'item', sort_field: 'sort' },
	},
	{
		collection: 'page_blocks',
		field: 'item',
		related_collection: null,
		meta: {
			one_field: null,
			junction_field: 'pages_id',
			one_collection_field: 'collection',
			one_allowed_collections: ['block_hero'],
		},
	},
	{
		collection: 'block_hero',
		field: 'button_group',
		related_collection: 'block_button_group',
		meta: { one_field: null, junction_field: null },
	},
	{
		collection: 'block_button',
		field: 'button_group',
		related_collection: 'block_button_group',
		meta: { one_field: 'buttons', junction_field: null, sort_field: 'sort' },
	},
] as unknown as Relation[];

function relationsFor(collection: string, field: string) {
	const scoped = RELATIONS.filter(
		(relation) =>
			(relation.collection === collection && relation.field === field) ||
			(relation.related_collection === collection && relation.meta?.one_field === field),
	);

	const junction = scoped[0]?.meta?.junction_field;
	const partner = junction && RELATIONS.find((r) => r.collection === scoped[0]!.collection && r.field === junction);
	return partner ? [...scoped, partner] : scoped;
}

type Db = Record<string, Record<string, any>>;

let db: Db;
let delta: Record<string, any> | null;
let saves: { url: string; payload: Record<string, any> }[];
/** Stores a draft save, for tests where a later save reads what an earlier one wrote */
let storeSave: ((payload: Record<string, any>) => void) | null;

function notFound() {
	return Object.assign(new Error('Forbidden'), { response: { status: 403 } });
}

beforeEach(() => {
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));

	vi.mocked(useRelationsStore().getRelationsForField).mockImplementation(relationsFor);
	useRelationsStore().relations = RELATIONS;

	vi.mocked(useFieldsStore().getPrimaryKeyFieldForCollection).mockImplementation(
		(collection) => ({ collection, field: 'id', type: 'uuid' }) as any,
	);

	vi.mocked(useFieldsStore().getFieldsForCollection).mockReturnValue([]);
	vi.mocked(useFieldsStore().getField).mockImplementation((collection, field) => ({ collection, field }) as any);

	vi.mocked(useCollectionsStore().getCollection).mockImplementation(
		(collection) => ({ collection, name: collection, meta: { versioning: collection === 'pages' } }) as any,
	);

	(useUserStore() as any).isAdmin = true;

	db = {
		'pages/P': { id: 'P', blocks: [{ id: 'J', collection: 'block_hero', item: { id: 'H', headline: 'Hi' } }] },
		'block_hero/H': { id: 'H', button_group: 'G' },
		'block_button_group/G': { id: 'G', buttons: [{ id: 'b1', sort: 1, label: 'Go' }] },
	};

	delta = null;
	saves = [];
	storeSave = null;

	vi.mocked(api.get).mockImplementation(async (url: string) => {
		if (url === '/versions') return { data: { data: [{ id: 'v1' }] } };
		if (url === '/versions/v1') return { data: { data: { delta } } };

		const item = db[url.replace(/^\/items\//, '')];
		if (!item) throw notFound();
		return { data: { data: item } };
	});

	vi.mocked(api.post).mockImplementation(async (url: string, payload: any) => {
		saves.push({ url, payload });
		storeSave?.(payload);
		return { data: { data: {} } };
	});

	vi.mocked(api.patch).mockImplementation(async (url: string, payload: any) => {
		saves.push({ url, payload });
		return { data: { data: {} } };
	});
});

const pageList: ListData = { key: 'page', collection: 'pages', item: 'P', field: 'blocks', rows: ['J'], parent: null };

function buttonsList(overrides: Partial<ListData> = {}): ListData {
	return {
		key: 'buttons',
		collection: 'block_button_group',
		item: '',
		field: 'buttons',
		rows: ['b1'],
		parent: { key: 'page', row: 'J' },
		...overrides,
	};
}

async function settle() {
	for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve));
}

async function setup(lists: ListData[], { versioned = true } = {}) {
	const blocks = useBlockLists({
		version: ref(versioned ? { key: 'draft' } : null),
		canUseDraft: ref(versioned),
		switchToDraft: vi.fn(),
		onSaved: vi.fn(),
	});

	blocks.siteLists.value = lists;
	await settle();
	return blocks;
}

function savedGroup(index = 0) {
	const save = saves.filter(({ url }) => url === '/versions/v1/save')[index];
	return save?.payload['blocks'].update[0].item.button_group;
}

/** A button group the Content item page made in the draft: no ids on the group or its buttons */
function draftWithUnnamedGroup() {
	return {
		blocks: {
			create: [],
			update: [
				{
					id: 'J',
					collection: 'block_hero',
					item: {
						id: 'H',
						button_group: { buttons: { create: [{ label: 'FromContent', sort: 1 }], update: [], delete: [] } },
					},
				},
			],
			delete: [],
		},
	};
}

it('reads the order and labels together after a remote save to a draft with new rows', async () => {
	const blocks = await setup([pageList]);

	delta = {
		blocks: {
			create: [{ id: 'J2', collection: 'block_hero', item: { id: 'H2', headline: 'New' }, sort: 2 }],
			update: [],
			delete: [],
		},
	};

	vi.mocked(api.get).mockClear();
	await blocks.refreshAll();

	expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual(['/versions/v1', '/items/pages/P']);
	expect(blocks.draftRows.value['page']?.order).toContain('J2');
	expect(blocks.rowInfo.value['page:J2']?.item).toBe('H2');
});

describe('lists behind a to-one link', () => {
	it('nests under the row that links to them and reads the linked rows', async () => {
		const blocks = await setup([pageList, buttonsList()]);

		expect(blocks.isOnPage(blocks.lists.value[1]!)).toBe(true);
		expect(blocks.rowInfo.value['buttons:b1']).toEqual({ collection: 'block_button', item: 'b1', label: 'Go' });
	});

	it('saves a new row into the group the block links to, through the page draft', async () => {
		const blocks = await setup([pageList, buttonsList()]);

		await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'New' }, 1);

		const save = saves.find(({ url }) => url === '/versions/v1/save')!;
		expect(save.payload['blocks'].update[0]).toMatchObject({ id: 'J', collection: 'block_hero', item: { id: 'H' } });
		expect(savedGroup().id).toBe('G');
		expect(savedGroup().buttons.create).toEqual([expect.objectContaining({ label: 'New', sort: 2 })]);
	});

	it("ignores the item the site names, so a save can't re-link the block", async () => {
		const blocks = await setup([pageList, buttonsList({ item: 'someone-elses-group' })]);

		await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'New' }, 1);

		expect(savedGroup().id).toBe('G');
	});

	it('creates the group with an id of its own when the block has none yet', async () => {
		db['block_hero/H'] = { id: 'H', button_group: null };
		const blocks = await setup([pageList, buttonsList({ rows: [] })]);

		await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'First' }, 0);

		expect(savedGroup().id).toEqual(expect.any(String));
		expect(savedGroup().id).not.toBe('G');
		expect(savedGroup().buttons.create).toEqual([expect.objectContaining({ label: 'First' })]);
	});

	it('adds to the group a draft created, which only the draft has', async () => {
		db['block_hero/H'] = { id: 'H', button_group: null };

		delta = {
			blocks: {
				create: [],
				update: [
					{
						id: 'J',
						collection: 'block_hero',
						item: {
							id: 'H',
							button_group: { id: 'NEW', buttons: { create: [{ id: 'b9', sort: 1 }], update: [], delete: [] } },
						},
					},
				],
				delete: [],
			},
		};

		const blocks = await setup([pageList, buttonsList({ rows: ['b9'] })]);

		expect(blocks.draftRows.value['buttons']?.order).toEqual(['b9']);

		await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'Second' }, 1);

		expect(savedGroup().id).toBe('NEW');
		expect(savedGroup().buttons.create).toEqual([expect.objectContaining({ label: 'Second', sort: 2 })]);
	});

	it('follows a draft that links the block to another group', async () => {
		db['block_button_group/OTHER'] = { id: 'OTHER', buttons: [{ id: 'o1', sort: 1, label: 'Other' }] };

		delta = {
			blocks: {
				create: [],
				update: [{ id: 'J', collection: 'block_hero', item: { id: 'H', button_group: 'OTHER' } }],
				delete: [],
			},
		};

		const blocks = await setup([pageList, buttonsList({ rows: ['o1'] })]);

		expect(blocks.rowInfo.value['buttons:o1']?.label).toBe('Other');

		await blocks.remove(blocks.lists.value[1]!, 'o1');

		expect(savedGroup()).toEqual({ id: 'OTHER', buttons: { create: [], update: [], delete: ['o1'] } });
	});

	it('gives a group and buttons made in the panel ids, so the draft can name them again', async () => {
		const blocks = await setup([pageList, buttonsList()]);

		await blocks.updateRow(blocks.lists.value[0]!, 'J', {
			button_group: { buttons: { create: [{ label: 'A' }], update: [], delete: [] } },
		});

		expect(savedGroup()).toEqual({
			id: expect.any(String),
			buttons: { create: [{ id: expect.any(String), label: 'A' }], update: [], delete: [] },
		});
	});

	it('gives a new group an id when an unsaved one comes back from the drawer with its id unset', async () => {
		const blocks = await setup([pageList, buttonsList()]);

		await blocks.updateRow(blocks.lists.value[0]!, 'J', {
			button_group: { id: undefined, buttons: { create: [{ id: null, label: 'A' }], update: [], delete: [] } },
		});

		expect(savedGroup().id).toEqual(expect.any(String));
		expect(savedGroup().buttons.create[0].id).toEqual(expect.any(String));
	});

	it('names a group the draft made without an id, then adds to it', async () => {
		db['block_hero/H'] = { id: 'H', button_group: null };
		delta = draftWithUnnamedGroup();

		const blocks = await setup([pageList, buttonsList({ rows: [] })]);

		// The naming save replaces the draft's group, as the server's merge does for one without an id
		storeSave = (payload) => {
			if (saves.length === 1) delta = payload;
		};

		// The outline's add at the end: the site lists no rows, since the group's button had no id
		await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'Second' }, 0);

		const named = savedGroup(0);
		expect(named.id).toEqual(expect.any(String));
		// Its button gets an id too, so the outline lists it and the new one goes after it
		expect(named.buttons.create).toEqual([{ id: expect.any(String), label: 'FromContent', sort: 1 }]);
		expect(savedGroup(1).id).toBe(named.id);
		expect(savedGroup(1).buttons.create).toEqual([expect.objectContaining({ label: 'Second', sort: 2 })]);
	});

	describe('with integer keys on the group', () => {
		beforeEach(() => {
			vi.mocked(useFieldsStore().getPrimaryKeyFieldForCollection).mockImplementation(
				(collection) =>
					({ collection, field: 'id', type: collection === 'block_button_group' ? 'integer' : 'uuid' }) as any,
			);
		});

		it("refuses to create a group the draft couldn't name again, and says why", async () => {
			db['block_hero/H'] = { id: 'H', button_group: null };
			const blocks = await setup([pageList, buttonsList({ rows: [] })]);

			await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'First' }, 0);

			expect(saves).toEqual([]);
			expect(blocks.linkWithoutId.value).toBe(1);
		});

		it('refuses to add to a group the draft made without an id', async () => {
			db['block_hero/H'] = { id: 'H', button_group: null };
			delta = draftWithUnnamedGroup();
			const blocks = await setup([pageList, buttonsList({ rows: [] })]);

			await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'Second' }, 1);

			expect(saves).toEqual([]);
			expect(blocks.linkWithoutId.value).toBe(1);
		});
	});

	describe('duplicating a block', () => {
		beforeEach(() => {
			const fields: Record<string, string[]> = {
				block_hero: ['id', 'headline', 'button_group'],
				block_button_group: ['id', 'buttons'],
				block_button: ['id', 'sort', 'label', 'button_group'],
			};

			vi.mocked(useFieldsStore().getFieldsForCollection).mockImplementation((collection) =>
				(fields[collection] ?? []).map(
					(field) => ({ collection, field, type: 'string', schema: { is_primary_key: field === 'id' } }) as any,
				),
			);

			db['pages/P'] = {
				id: 'P',
				blocks: [
					{
						id: 'J',
						sort: 1,
						collection: 'block_hero',
						item: {
							id: 'H',
							headline: 'Hi',
							button_group: { id: 'G', buttons: [{ id: 'b1', sort: 1, label: 'Go', button_group: 'G' }] },
						},
					},
				],
			};

			db['block_button_group/OTHER'] = {
				id: 'OTHER',
				buttons: [{ id: 'o1', sort: 1, label: 'Other', button_group: 'OTHER' }],
			};
		});

		async function duplicateHero() {
			const blocks = await setup([pageList, buttonsList()]);

			await blocks.duplicate(blocks.lists.value[0]!, 'J');

			const save = saves.find(({ url }) => url === '/versions/v1/save')!;
			return save.payload['blocks'].create[0].item;
		}

		it('gives the copy its own group and buttons', async () => {
			const copy = await duplicateHero();

			expect(copy.headline).toBe('Hi');
			expect(copy.button_group.id).toEqual(expect.any(String));
			expect(copy.button_group.id).not.toBe('G');

			expect(copy.button_group.buttons.create).toEqual([{ id: expect.any(String), sort: 1, label: 'Go' }]);

			expect(copy.button_group.buttons.create[0].id).not.toBe('b1');
		});

		it.each([
			['by id', 'OTHER'],
			['as an object', { id: 'OTHER' }],
		])('copies the group the draft relinks to, named %s', async (_, link) => {
			delta = {
				blocks: {
					create: [],
					update: [{ id: 'J', collection: 'block_hero', item: { id: 'H', button_group: link } }],
					delete: [],
				},
			};

			const copy = await duplicateHero();

			expect(copy.button_group.id).not.toBe('OTHER');
			expect(copy.button_group.buttons.create).toEqual([{ id: expect.any(String), sort: 1, label: 'Other' }]);
		});

		it("doesn't save a copy when the group the draft names by id can't be read", async () => {
			delete db['block_button_group/OTHER'];

			delta = {
				blocks: {
					create: [],
					update: [{ id: 'J', collection: 'block_hero', item: { id: 'H', button_group: 'OTHER' } }],
					delete: [],
				},
			};

			const blocks = await setup([pageList, buttonsList()]);
			await blocks.duplicate(blocks.lists.value[0]!, 'J');

			expect(saves).toEqual([]);
		});
	});

	it("isn't on the page until the row it hangs off is known", async () => {
		const blocks = await setup([pageList, buttonsList({ parent: { key: 'page', row: 'unknown' } })]);

		expect(blocks.isOnPage(blocks.lists.value[1]!)).toBe(false);
	});

	describe('without a version', () => {
		beforeEach(() => {
			vi.mocked(useCollectionsStore().getCollection).mockImplementation(
				(collection) => ({ collection, name: collection, meta: { versioning: false } }) as any,
			);
		});

		it('writes to the linked group directly', async () => {
			const blocks = await setup([pageList, buttonsList()], { versioned: false });

			await blocks.remove(blocks.lists.value[1]!, 'b1');

			expect(saves).toEqual([
				{ url: '/items/block_button_group/G', payload: { buttons: { create: [], update: [], delete: ['b1'] } } },
			]);
		});

		it('creates the group through the block when it has none', async () => {
			db['block_hero/H'] = { id: 'H', button_group: null };
			const blocks = await setup([pageList, buttonsList({ rows: [] })], { versioned: false });

			await blocks.insert(blocks.lists.value[1]!, 'block_button', { label: 'First' }, 0);

			expect(saves[0]!.url).toBe('/items/block_hero/H');
			expect(saves[0]!.payload['button_group']).toMatchObject({ id: expect.any(String), buttons: { delete: [] } });
		});
	});
});

it('keeps newer labels when an earlier refresh is waiting for another list', async () => {
	const blocks = await setup([pageList, buttonsList({ item: 'G' })], { versioned: false });
	const read = vi.mocked(api.get).getMockImplementation()!;
	const slow = Promise.withResolvers<void>();
	let delayed = false;

	vi.mocked(api.get).mockImplementation(async (url, options) => {
		if (!delayed && url === '/items/block_button_group/G') {
			delayed = true;
			await slow.promise;
		}

		return read(url, options);
	});

	const earlier = blocks.refreshAll();
	await settle();
	expect(delayed).toBe(true);
	db['pages/P']!.blocks[0].item.headline = 'Updated';
	await blocks.refreshAll();
	expect(blocks.rowInfo.value['page:J']?.label).toBe('Updated');
	slow.resolve();
	await earlier;
	expect(blocks.rowInfo.value['page:J']?.label).toBe('Updated');
});
