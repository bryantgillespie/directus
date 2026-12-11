import type { Relation, SchemaOverview } from '@directus/types';
import { describe, expect, test, vi } from 'vitest';
import {
	buildPayload,
	findIdentityConflict,
	findParentInitialValue,
	findPathInitialValue,
	prefixChildFields,
	prefixPathFields,
	resolveWriteTarget,
	WRITE_TARGET_REFUSAL,
	type WriteTarget,
} from './write-target.js';

describe('resolveWriteTarget', () => {
	test('routes versioned collection updates to the item version', async () => {
		const result = await resolveWriteTarget({
			schema: createSchema(),
			target: { collection: 'pages', key: 1 },
			hint: { explicitVersion: 'draft' },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(),
		});

		expect(result).toEqual({ kind: 'item-version', collection: 'pages', key: 1, versionKey: 'draft' });
	});

	test('refuses versioned collection updates without a draft version', async () => {
		for (const explicitVersion of [undefined, 'published', 'main']) {
			const result = await resolveWriteTarget({
				schema: createSchema(),
				target: { collection: 'pages', key: 1 },
				hint: { explicitVersion },
				collectionHasVersioning: versionedCollections('pages'),
				readParent: vi.fn(),
			});

			expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.VERSIONING_REQUIRED });
		}
	});

	test('routes O2M child updates through the parent version', async () => {
		const schema = createSchema([
			relation('articles_translations', 'articles_id', 'articles', {
				oneField: 'translations',
			}),
		]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'articles_translations', key: 5 },
			hint: { page: { collection: 'articles', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('articles'),
			readParent: vi.fn(async () => ({ translations: [{ id: 5, title: 'Old' }] })),
		});

		expect(result.kind).toBe('parent-version');

		expect(buildPayload(result as WriteTarget, { title: 'New' }, 5)).toEqual({
			translations: {
				create: [],
				update: [{ id: 5, title: 'New' }],
				delete: [],
			},
		});
	});

	test('routes M2M related item updates through the parent version', async () => {
		const schema = createSchema([
			relation('articles_tags', 'articles_id', 'articles', {
				oneField: 'tags',
				junctionField: 'tags_id',
			}),
			relation('articles_tags', 'tags_id', 'tags'),
		]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'tags', key: 5 },
			hint: { page: { collection: 'articles', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('articles'),
			readParent: vi.fn(async () => ({ tags: [{ id: 12, tags_id: { id: 5, name: 'Old' } }] })),
		});

		expect(result.kind).toBe('parent-version');

		expect(buildPayload(result as WriteTarget, { name: 'New' }, 5)).toEqual({
			tags: {
				create: [],
				update: [{ id: 12, tags_id: { id: 5, name: 'New' } }],
				delete: [],
			},
		});
	});

	test('routes M2A child updates through the parent version', async () => {
		const schema = createSchema([
			relation('pages_blocks', 'pages_id', 'pages', {
				oneField: 'blocks',
				junctionField: 'item',
			}),
			relation('pages_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
		]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'block_hero', key: 9 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({ blocks: [{ id: 7, collection: 'block_hero', item: { id: 9, title: 'Old' } }] })),
		});

		expect(result.kind).toBe('parent-version');

		expect(buildPayload(result as WriteTarget, { title: 'New' }, 9)).toEqual({
			blocks: {
				create: [],
				update: [{ id: 7, collection: 'block_hero', item: { id: 9, title: 'New' } }],
				delete: [],
			},
		});
	});

	test('routes M2O child updates through the parent version', async () => {
		const schema = createSchema([relation('pages', 'seo', 'seo')]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'seo', key: 4 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({ seo: { id: 4, title: 'Old' } })),
		});

		expect(result.kind).toBe('parent-version');

		expect(buildPayload(result as WriteTarget, { title: 'New' }, 4)).toEqual({
			seo: { id: 4, title: 'New' },
		});
	});

	test('routes M2O child updates through the parent version when a reverse alias exists', async () => {
		const schema = createSchema([relation('pages', 'seo', 'seo', { oneField: 'pages' })]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'seo', key: 4 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({ seo: { id: 4, title: 'Old' } })),
		});

		expect(result.kind).toBe('parent-version');

		expect(buildPayload(result as WriteTarget, { title: 'New' }, 4)).toEqual({
			seo: { id: 4, title: 'New' },
		});
	});

	test('disambiguates multiple structural relations after reading the parent', async () => {
		const schema = createSchema([
			relation('pages_blocks', 'pages_id', 'pages', {
				oneField: 'hero_blocks',
				junctionField: 'item',
			}),
			relation('pages_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
			relation('pages_other_blocks', 'pages_id', 'pages', {
				oneField: 'other_blocks',
				junctionField: 'item',
			}),
			relation('pages_other_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
		]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'block_hero', key: 9 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({
				hero_blocks: [{ id: 7, collection: 'block_hero', item: { id: 9 } }],
				other_blocks: [{ id: 8, collection: 'block_hero', item: { id: 10 } }],
			})),
		});

		expect(result).toMatchObject({ kind: 'parent-version', relation: { kind: 'm2a', parentField: 'hero_blocks' } });
	});

	test('refuses only when multiple relations actually contain the target', async () => {
		const schema = createSchema([
			relation('pages_blocks', 'pages_id', 'pages', {
				oneField: 'blocks',
				junctionField: 'item',
			}),
			relation('pages_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
			relation('pages_other_blocks', 'pages_id', 'pages', {
				oneField: 'other_blocks',
				junctionField: 'item',
			}),
			relation('pages_other_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
		]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'block_hero', key: 9 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({
				blocks: [{ id: 7, collection: 'block_hero', item: { id: 9 } }],
				other_blocks: [{ id: 8, collection: 'block_hero', item: { id: 9 } }],
			})),
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.MULTI_RELATION });
	});

	test('refuses versioned child saves without parent context', async () => {
		const result = await resolveWriteTarget({
			schema: createSchema(),
			target: { collection: 'blocks', key: 1 },
			hint: { explicitVersion: 'draft' },
			collectionHasVersioning: versionedCollections(),
			readParent: vi.fn(),
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.NO_PARENT_CONTEXT });
	});

	test('routes to published when the parent collection is not versioned', async () => {
		const readParent = vi.fn();

		const result = await resolveWriteTarget({
			schema: createSchema([relation('pages', 'seo', 'seo')]),
			target: { collection: 'seo', key: 4 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections(),
			readParent,
		});

		expect(result).toEqual({ kind: 'published', collection: 'seo', key: 4 });
		expect(readParent).not.toHaveBeenCalled();
	});

	test('refuses parent version saves when the target item is not in the parent version', async () => {
		const result = await resolveWriteTarget({
			schema: createSchema([relation('pages', 'seo', 'seo')]),
			target: { collection: 'seo', key: 4 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({ seo: { id: 5 } })),
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.RELATED_NOT_FOUND });
	});

	test('refuses stale visual attachments when the target item is not in the parent version', async () => {
		const result = await resolveWriteTarget({
			schema: createSchema([relation('pages', 'seo', 'seo')]),
			target: { collection: 'seo', key: 4 },
			hint: {
				attachment: {
					collection: 'seo',
					item: 4,
					version: 'draft',
					parent: { collection: 'pages', key: 1, versionKey: 'draft' },
				},
			},
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({ seo: { id: 5 } })),
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.STALE_ATTACHMENT });
	});

	test('returns the parent item from the winning candidate, not a later non-match', async () => {
		const schema = createSchema([
			relation('pages_blocks', 'pages_id', 'pages', {
				oneField: 'blocks',
				junctionField: 'item',
			}),
			relation('pages_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
			relation('pages_other_blocks', 'pages_id', 'pages', {
				oneField: 'other_blocks',
				junctionField: 'item',
			}),
			relation('pages_other_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
		]);

		const winningParent = { blocks: [{ id: 7, collection: 'block_hero', item: { id: 9 } }], _marker: 'winner' };

		const nonMatchingParent = {
			other_blocks: [{ id: 8, collection: 'block_hero', item: { id: 10 } }],
			_marker: 'loser',
		};

		const readParent = vi.fn().mockResolvedValueOnce(winningParent).mockResolvedValueOnce(nonMatchingParent);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'block_hero', key: 9 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent,
		});

		expect(result).toMatchObject({ kind: 'parent-version', parentItem: { _marker: 'winner' } });
	});
});

describe('nested blocks', () => {
	// pages → blocks (M2A) → block_columns.cards (O2M) → block_cards
	const nestedSchema = () =>
		createSchema(
			[
				relation('pages_blocks', 'pages_id', 'pages', { oneField: 'blocks', junctionField: 'item' }),
				relation('pages_blocks', 'item', null, {
					oneCollectionField: 'collection',
					oneAllowedCollections: ['block_columns'],
				}),
				relation('block_cards', 'column_id', 'block_columns', { oneField: 'cards' }),
			],
			['block_columns', 'block_cards'],
		);

	const parentItem = {
		blocks: [{ id: 7, collection: 'block_columns', item: { id: 3, cards: [{ id: 11 }, { id: 12 }] } }],
	};

	test('routes a block two levels down through the page draft', async () => {
		const readParent = vi.fn(async () => parentItem);

		const result = await resolveWriteTarget({
			schema: nestedSchema(),
			target: { collection: 'block_cards', key: 12 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent,
		});

		expect(result.kind).toBe('parent-version');

		expect(readParent).toHaveBeenCalledWith({ collection: 'pages', key: 1, versionKey: 'draft' }, [
			'blocks.id',
			'blocks.collection',
			'blocks.item:block_columns.id',
			'blocks.item:block_columns.cards.id',
		]);

		expect(buildPayload(result as WriteTarget, { title: 'New' }, 12)).toEqual({
			blocks: {
				create: [],
				update: [
					{
						id: 7,
						collection: 'block_columns',
						item: { id: 3, cards: { create: [], update: [{ title: 'New', id: 12 }], delete: [] } },
					},
				],
				delete: [],
			},
		});
	});

	test('refuses a nested block that is not on the draft page instead of writing it live', async () => {
		const result = await resolveWriteTarget({
			schema: nestedSchema(),
			target: { collection: 'block_cards', key: 99 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => parentItem),
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.RELATED_NOT_FOUND });
	});

	test('reads a nested block back through its path', async () => {
		const result = await resolveWriteTarget({
			schema: nestedSchema(),
			target: { collection: 'block_cards', key: 12 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => parentItem),
		});

		const { path } = result as Extract<WriteTarget, { kind: 'parent-version' }>;

		expect(prefixPathFields(path, ['title'])).toEqual([
			'blocks.collection',
			'blocks.item:block_columns.id',
			'blocks.item:block_columns.cards.title',
		]);

		expect(
			findPathInitialValue(path, {
				blocks: [{ collection: 'block_columns', item: { id: 3, cards: [{ id: 12, title: 'Saved' }] } }],
			}),
		).toEqual({ id: 12, title: 'Saved' });
	});
});

describe('lists behind a link', () => {
	// pages → blocks (M2A) → block_hero.button_group (M2O) → block_button_group.buttons (O2M) → block_button
	const linkedSchema = (extra: Relation[] = []) =>
		createSchema(
			[
				relation('pages_blocks', 'pages_id', 'pages', { oneField: 'blocks', junctionField: 'item' }),
				relation('pages_blocks', 'item', null, {
					oneCollectionField: 'collection',
					oneAllowedCollections: ['block_hero'],
				}),
				relation('block_hero', 'button_group', 'block_button_group'),
				relation('block_button', 'button_group', 'block_button_group', { oneField: 'buttons', sortField: 'sort' }),
				...extra,
			],
			['block_button_group', 'block_button', 'directus_users'],
		);

	const parentItem = {
		blocks: [
			{
				id: 7,
				collection: 'block_hero',
				item: { id: 3, author: { id: 'u1' }, button_group: { id: 'g1', buttons: [{ id: 'b1' }] } },
			},
		],
	};

	test('routes a button through the page draft and the hero that links to its group', async () => {
		const readParent = vi.fn(async () => parentItem);

		const result = await resolveWriteTarget({
			schema: linkedSchema(),
			target: { collection: 'block_button', key: 'b1' },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent,
		});

		expect(result.kind).toBe('parent-version');

		expect(readParent).toHaveBeenCalledWith({ collection: 'pages', key: 1, versionKey: 'draft' }, [
			'blocks.id',
			'blocks.collection',
			'blocks.item:block_hero.id',
			'blocks.item:block_hero.button_group.id',
			'blocks.item:block_hero.button_group.buttons.id',
		]);

		expect(buildPayload(result as WriteTarget, { label: 'New' }, 'b1')).toEqual({
			blocks: {
				create: [],
				update: [
					{
						id: 7,
						collection: 'block_hero',
						item: {
							id: 3,
							button_group: { id: 'g1', buttons: { create: [], update: [{ label: 'New', id: 'b1' }], delete: [] } },
						},
					},
				],
				delete: [],
			},
		});

		const { path } = result as Extract<WriteTarget, { kind: 'parent-version' }>;
		expect(findPathInitialValue(path, parentItem)).toEqual({ id: 'b1' });
	});

	test('refuses a button in a group the page does not link to', async () => {
		const result = await resolveWriteTarget({
			schema: linkedSchema(),
			target: { collection: 'block_button', key: 'other' },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => parentItem),
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.RELATED_NOT_FOUND });
	});

	test("doesn't walk into linked system items, like a block's author", async () => {
		const schema = linkedSchema([
			relation('block_hero', 'author', 'directus_users'),
			relation('block_button', 'owner', 'directus_users', { oneField: 'buttons', sortField: 'sort' }),
		]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'block_button', key: 'b1' },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			// The author holds the same button too, so walking into it would find two places
			readParent: vi.fn(async () => ({
				blocks: [
					{
						id: 7,
						collection: 'block_hero',
						item: {
							id: 3,
							author: { id: 'u1', buttons: [{ id: 'b1' }] },
							button_group: { id: 'g1', buttons: [{ id: 'b1' }] },
						},
					},
				],
			})),
		});

		const { path } = result as Extract<WriteTarget, { kind: 'parent-version' }>;
		expect(path.map((hop) => hop.collection)).toEqual(['block_hero', 'block_button_group', 'block_button']);
	});

	test("doesn't walk into a linked item whose list isn't the page's, like an author's articles", async () => {
		const schema = createSchema(
			[
				relation('pages_blocks', 'pages_id', 'pages', { oneField: 'blocks', junctionField: 'item' }),
				relation('pages_blocks', 'item', null, {
					oneCollectionField: 'collection',
					oneAllowedCollections: ['block_hero'],
				}),
				relation('block_hero', 'author', 'authors'),
				relation('articles', 'author', 'authors', { oneField: 'articles' }),
			],
			['authors'],
		);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'articles', key: 99 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({
				blocks: [{ id: 7, collection: 'block_hero', item: { id: 3, author: { id: 4, articles: [{ id: 99 }] } } }],
			})),
		});

		expect(result.kind).toBe('refuse');
	});

	test("keeps a button's destination page in its own draft", async () => {
		const schema = linkedSchema([relation('block_button', 'page', 'pages')]);

		const result = await resolveWriteTarget({
			schema,
			target: { collection: 'pages', key: 'DESTINATION' },
			hint: { page: { collection: 'pages', item: 'SOURCE', version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(async () => ({
				blocks: [
					{
						id: 7,
						collection: 'block_hero',
						item: { id: 3, button_group: { id: 'g1', buttons: [{ id: 'b1', page: { id: 'DESTINATION' } }] } },
					},
				],
			})),
		});

		expect(result).toEqual({ kind: 'item-version', collection: 'pages', key: 'DESTINATION', versionKey: 'draft' });
	});
});

describe('draft binding', () => {
	const blockSchema = () =>
		createSchema([
			relation('pages_blocks', 'pages_id', 'pages', { oneField: 'blocks', junctionField: 'item' }),
			relation('pages_blocks', 'item', null, {
				oneCollectionField: 'collection',
				oneAllowedCollections: ['block_hero'],
			}),
		]);

	test('refuses a published version for a block of the draft page', async () => {
		const readParent = vi.fn();

		const result = await resolveWriteTarget({
			schema: blockSchema(),
			target: { collection: 'block_hero', key: 9 },
			hint: { explicitVersion: 'published', page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent,
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.VERSION_CONFLICT });
		expect(readParent).not.toHaveBeenCalled();
	});

	test('saves a versioned block into the open page draft, not its own draft', async () => {
		const result = await resolveWriteTarget({
			schema: blockSchema(),
			target: { collection: 'block_hero', key: 9 },
			hint: { page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages', 'block_hero'),
			readParent: vi.fn(async () => ({ blocks: [{ id: 7, collection: 'block_hero', item: { id: 9 } }] })),
		});

		expect(result).toMatchObject({
			kind: 'parent-version',
			parent: { collection: 'pages', key: 1, versionKey: 'draft' },
		});
	});

	test('keeps a versioned block in its own draft when no page draft is open', async () => {
		const result = await resolveWriteTarget({
			schema: blockSchema(),
			target: { collection: 'block_hero', key: 9 },
			hint: { explicitVersion: 'draft' },
			collectionHasVersioning: versionedCollections('pages', 'block_hero'),
			readParent: vi.fn(),
		});

		expect(result).toEqual({ kind: 'item-version', collection: 'block_hero', key: 9, versionKey: 'draft' });
	});

	test('refuses another version for the draft page itself', async () => {
		const result = await resolveWriteTarget({
			schema: blockSchema(),
			target: { collection: 'pages', key: 1 },
			hint: { explicitVersion: 'other', page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages'),
			readParent: vi.fn(),
		});

		expect(result).toMatchObject({ kind: 'refuse', token: WRITE_TARGET_REFUSAL.VERSION_CONFLICT });
	});

	test('keeps the explicit version for items unrelated to the draft page', async () => {
		const result = await resolveWriteTarget({
			schema: blockSchema(),
			target: { collection: 'articles', key: 5 },
			hint: { explicitVersion: 'review', page: { collection: 'pages', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('pages', 'articles'),
			readParent: vi.fn(),
		});

		expect(result).toEqual({ kind: 'item-version', collection: 'articles', key: 5, versionKey: 'review' });
	});
});

describe('findIdentityConflict', () => {
	const schema = () =>
		createSchema([relation('articles_translations', 'articles_id', 'articles', { oneField: 'translations' })]);

	const resolve = () =>
		resolveWriteTarget({
			schema: schema(),
			target: { collection: 'articles_translations', key: 5 },
			hint: { page: { collection: 'articles', item: 1, version: 'draft' } },
			collectionHasVersioning: versionedCollections('articles'),
			readParent: vi.fn(async () => ({ translations: [{ id: 5 }] })),
		}) as Promise<WriteTarget>;

	test('flags a different primary key', async () => {
		expect(findIdentityConflict(await resolve(), { id: 6, title: 'x' }, 5, 'id')).toBe('id');
	});

	test('flags moving an O2M child to another parent', async () => {
		expect(findIdentityConflict(await resolve(), { articles_id: 2 }, 5, 'id')).toBe('articles_id');
	});

	test('allows the same key and plain fields', async () => {
		expect(findIdentityConflict(await resolve(), { id: '5', title: 'x' }, 5, 'id')).toBeNull();
	});

	test('keeps the verified key even when edits carry another one', async () => {
		expect(buildPayload(await resolve(), { id: 6, title: 'x' }, 5)).toEqual({
			translations: { create: [], update: [{ id: 5, title: 'x' }], delete: [] },
		});
	});
});

describe('prefixChildFields', () => {
	test('prefixes child fields with the parent field for o2m', () => {
		expect(
			prefixChildFields({ kind: 'o2m', parentField: 'translations', childPkField: 'id' }, ['id', 'title', 'body']),
		).toEqual(['translations.id', 'translations.title', 'translations.body']);
	});

	test('prefixes child fields with the parent field for m2o', () => {
		expect(prefixChildFields({ kind: 'm2o', parentField: 'seo', childPkField: 'id' }, ['title'])).toEqual([
			'seo.title',
		]);
	});

	test('prefixes through the junction field for m2m', () => {
		expect(
			prefixChildFields(
				{
					kind: 'm2m',
					parentField: 'tags',
					junctionCollection: 'articles_tags',
					junctionPkField: 'id',
					junctionField: 'tags_id',
					junctionItem: {},
					childPkField: 'id',
				},
				['id', 'name'],
			),
		).toEqual(['tags.tags_id.id', 'tags.tags_id.name']);
	});

	test('prefixes through the junction field for m2a and includes the collection discriminator', () => {
		expect(
			prefixChildFields(
				{
					kind: 'm2a',
					parentField: 'blocks',
					junctionCollection: 'pages_blocks',
					junctionPkField: 'id',
					junctionField: 'item',
					collectionField: 'collection',
					junctionItem: {},
					childPkField: 'id',
				},
				['id', 'headline'],
			),
		).toEqual(['blocks.collection', 'blocks.item.id', 'blocks.item.headline']);
	});
});

describe('findParentInitialValue', () => {
	test('returns the matching child for m2o', () => {
		const child = findParentInitialValue(
			{ kind: 'm2o', parentField: 'seo', childPkField: 'id' },
			{ seo: { id: 4, title: 'Hello' } },
			'seo',
			4,
		);

		expect(child).toEqual({ id: 4, title: 'Hello' });
	});

	test('returns null when the m2o child key does not match', () => {
		const child = findParentInitialValue(
			{ kind: 'm2o', parentField: 'seo', childPkField: 'id' },
			{ seo: { id: 4 } },
			'seo',
			99,
		);

		expect(child).toBeNull();
	});

	test('returns the matching child for o2m', () => {
		const child = findParentInitialValue(
			{ kind: 'o2m', parentField: 'translations', childPkField: 'id' },
			{
				translations: [
					{ id: 5, title: 'Old' },
					{ id: 6, title: 'Other' },
				],
			},
			'articles_translations',
			5,
		);

		expect(child).toEqual({ id: 5, title: 'Old' });
	});

	test('returns the matching child for m2m', () => {
		const child = findParentInitialValue(
			{
				kind: 'm2m',
				parentField: 'tags',
				junctionCollection: 'articles_tags',
				junctionPkField: 'id',
				junctionField: 'tags_id',
				junctionItem: {},
				childPkField: 'id',
			},
			{ tags: [{ id: 12, tags_id: { id: 5, name: 'Featured' } }] },
			'tags',
			5,
		);

		expect(child).toEqual({ id: 5, name: 'Featured' });
	});

	test('returns the matching child for m2a and rejects mismatching collection', () => {
		const relation = {
			kind: 'm2a' as const,
			parentField: 'blocks',
			junctionCollection: 'pages_blocks',
			junctionPkField: 'id',
			junctionField: 'item',
			collectionField: 'collection',
			junctionItem: {},
			childPkField: 'id',
		};

		expect(
			findParentInitialValue(
				relation,
				{ blocks: [{ id: 7, collection: 'block_hero', item: { id: 9, headline: 'Hi' } }] },
				'block_hero',
				9,
			),
		).toEqual({ id: 9, headline: 'Hi' });

		expect(
			findParentInitialValue(
				relation,
				{ blocks: [{ id: 7, collection: 'block_cta', item: { id: 9, headline: 'Hi' } }] },
				'block_hero',
				9,
			),
		).toBeNull();
	});
});

function createSchema(relations: Relation[] = [], extraCollections: string[] = []): SchemaOverview {
	const collectionNames = [
		...extraCollections,
		'articles',
		'articles_tags',
		'articles_translations',
		'block_hero',
		'blocks',
		'pages',
		'pages_blocks',
		'pages_other_blocks',
		'seo',
		'tags',
	];

	return {
		collections: Object.fromEntries(
			collectionNames.map((collection) => [collection, { collection, primary: 'id', singleton: false, fields: {} }]),
		),
		relations,
	} as unknown as SchemaOverview;
}

function relation(
	collection: string,
	field: string,
	relatedCollection: string | null,
	options: {
		oneField?: string | null;
		junctionField?: string | null;
		oneCollectionField?: string | null;
		oneAllowedCollections?: string[] | null;
		sortField?: string | null;
	} = {},
): Relation {
	return {
		collection,
		field,
		related_collection: relatedCollection,
		schema: null,
		meta: {
			id: 1,
			many_collection: collection,
			many_field: field,
			one_collection: relatedCollection,
			one_field: options.oneField ?? null,
			one_collection_field: options.oneCollectionField ?? null,
			one_allowed_collections: options.oneAllowedCollections ?? null,
			one_deselect_action: 'nullify',
			junction_field: options.junctionField ?? null,
			sort_field: options.sortField ?? null,
		},
	};
}

function versionedCollections(...collections: string[]) {
	const versioned = new Set(collections);
	return (collection: string) => versioned.has(collection);
}
