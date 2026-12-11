import { SchemaBuilder } from '@directus/schema-builder';
import { describe, expect, test } from 'vitest';
import { applyJsonListChanges, getJsonListChangeFields, MAX_CHANGE_ENTRIES, mergeDelta } from './merge-delta.js';

const schema = new SchemaBuilder()
	.collection('pages', (c) => {
		c.field('id').id();
		c.field('title').string();
		c.field('blocks').o2m('blocks', 'page');
		c.field('content').json();
	})
	.collection('blocks', (c) => {
		c.field('id').id();
		c.field('page').m2o('pages');
		c.field('author').m2o('authors');
		c.field('cards').o2m('cards', 'block');
		c.field('label').string();
		c.field('sort').integer();
	})
	.collection('authors', (c) => {
		c.field('id').id();
		c.field('name').string();
	})
	.collection('cards', (c) => {
		c.field('id').id();
		c.field('block').m2o('blocks');
		c.field('name').string();
	})
	.collection('slots', (c) => {
		c.field('id').id();
		c.field('collection').string();
		c.field('item').a2o(['authors', 'cards']);
	})
	.build();

const sortedSchema = structuredClone(schema);

for (const relation of sortedSchema.relations) {
	if (relation.collection === 'blocks' && relation.field === 'page') relation.meta!.sort_field = 'sort';
}

const change = (parts: Partial<Record<'create' | 'update' | 'delete', any[]>>) => ({
	create: [],
	update: [],
	delete: [],
	...parts,
});

describe('mergeDelta', () => {
	test('keeps updates to different rows from separate saves', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ blocks: change({ update: [{ id: 1, label: 'A' }] }) },
			{ blocks: change({ update: [{ id: 2, label: 'B' }] }) },
		);

		expect(result['blocks'].update).toEqual([
			{ id: 1, label: 'A' },
			{ id: 2, label: 'B' },
		]);
	});

	test('combines updates to the same row', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ blocks: change({ update: [{ id: 1, label: 'A' }] }) },
			{ blocks: change({ update: [{ id: 1, sort: 3 }] }) },
		);

		expect(result['blocks'].update).toEqual([{ id: 1, label: 'A', sort: 3 }]);
	});

	test('folds updates of a created row into its create', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ blocks: change({ create: [{ id: 9, label: 'New', sort: 1 }] }) },
			{ blocks: change({ update: [{ id: 9, sort: 2 }] }) },
		);

		expect(result['blocks']).toEqual(change({ create: [{ id: 9, label: 'New', sort: 2 }] }));
	});

	test('drops the create of a created row that gets deleted', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ blocks: change({ create: [{ id: 9 }], update: [{ id: 1, label: 'A' }] }) },
			{ blocks: change({ delete: [9, 1] }) },
		);

		expect(result['blocks']).toEqual(change({ delete: [1] }));
	});

	test('merges changes nested in related items', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ blocks: change({ update: [{ id: 1, cards: change({ create: [{ id: 5, name: 'One' }] }) }] }) },
			{
				blocks: change({ update: [{ id: 1, cards: change({ create: [{ id: 6, name: 'Two' }] }), author: { id: 3 } }] }),
			},
		);

		expect(result['blocks'].update[0].cards.create).toEqual([
			{ id: 5, name: 'One' },
			{ id: 6, name: 'Two' },
		]);

		expect(result['blocks'].update[0].author).toEqual({ id: 3 });
	});

	test('merges a related item edited in two saves', () => {
		const result = mergeDelta(schema, 'blocks', { author: { id: 3, name: 'A' } }, { author: { id: 3, bio: 'B' } });

		expect(result['author']).toEqual({ id: 3, name: 'A', bio: 'B' });
	});

	test("doesn't carry a related item's edits onto another item", () => {
		const result = mergeDelta(schema, 'blocks', { author: { id: 3, name: 'Edited A' } }, { author: { id: 4 } });

		expect(result['author']).toEqual({ id: 4 });
	});

	test('replaces related items without a key', () => {
		const result = mergeDelta(schema, 'blocks', { author: { name: 'New A' } }, { author: { name: 'New B' } });

		expect(result['author']).toEqual({ name: 'New B' });
	});

	test("doesn't merge an any-to-one item that switched collection", () => {
		const result = mergeDelta(
			schema,
			'slots',
			{ collection: 'authors', item: { id: 1, name: 'Author' } },
			{ collection: 'cards', item: { id: 1 } },
		);

		expect(result).toEqual({ collection: 'cards', item: { id: 1 } });
	});

	test('merges an any-to-one item in the same collection', () => {
		const result = mergeDelta(
			schema,
			'slots',
			{ collection: 'cards', item: { id: 1, name: 'Card' } },
			{ item: { id: 1, block: 2 } },
		);

		expect(result['item']).toEqual({ id: 1, name: 'Card', block: 2 });
	});

	test('replaces fields that are not relational changes on both sides', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ title: 'Old', blocks: [{ id: 1 }] },
			{ title: 'New', blocks: change({ update: [{ id: 2 }] }) },
		);

		expect(result).toEqual({ title: 'New', blocks: change({ update: [{ id: 2 }] }) });
	});

	test('treats missing action lists as empty', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ blocks: { update: [{ id: 1, label: 'A' }] } },
			{ blocks: { delete: [2] } },
		);

		expect(result['blocks']).toEqual(change({ update: [{ id: 1, label: 'A' }], delete: [2] }));
	});

	test('a later save of a deleted row undoes the delete', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ blocks: change({ delete: [1, 2] }) },
			{ blocks: change({ update: [{ id: 1, label: 'Back' }] }) },
		);

		expect(result['blocks']).toEqual(change({ update: [{ id: 1, label: 'Back' }], delete: [2] }));
	});

	test('refuses sort values that collide with a row another save added', () => {
		const base = { blocks: change({ create: [{ id: 9, sort: 2 }] }) };

		const incoming = {
			blocks: change({
				update: [
					{ id: 1, sort: 1 },
					{ id: 2, sort: 2 },
				],
			}),
		};

		expect(() => mergeDelta(sortedSchema, 'pages', base, incoming)).toThrow(/Sort conflict/);
	});

	test('accepts sort values for every row the save knew of', () => {
		const base = { blocks: change({ create: [{ id: 9, sort: 3 }], update: [{ id: 1, sort: 2 }] }) };

		const incoming = {
			blocks: change({
				update: [
					{ id: 1, sort: 1 },
					{ id: 9, sort: 2 },
				],
			}),
		};

		expect(mergeDelta(sortedSchema, 'pages', base, incoming)['blocks']).toEqual(
			change({ create: [{ id: 9, sort: 2 }], update: [{ id: 1, sort: 1 }] }),
		);
	});

	test('refuses a first save with too many rows, when the draft holds nothing for the field yet', () => {
		const update = Array.from({ length: MAX_CHANGE_ENTRIES + 1 }, (_, id) => ({ id }));

		expect(() => mergeDelta(schema, 'pages', {}, { blocks: change({ update }) })).toThrow(/more than/);
	});

	test('refuses too many rows nested under another change', () => {
		const update = Array.from({ length: MAX_CHANGE_ENTRIES + 1 }, (_, id) => ({ id }));

		expect(() =>
			mergeDelta(schema, 'pages', {}, { blocks: change({ update: [{ id: 1, cards: change({ update }) }] }) }),
		).toThrow(/more than/);
	});

	test('refuses a stale reorder that would bring back a row the draft deleted', () => {
		const base = { blocks: change({ delete: [2] }) };

		const incoming = {
			blocks: change({
				update: [
					{ id: 2, sort: 1 },
					{ id: 1, sort: 2 },
				],
			}),
		};

		expect(() => mergeDelta(sortedSchema, 'pages', base, incoming)).toThrow(/Sort conflict/);
	});

	test('an edit to a deleted row that sets more than its position still undoes the delete', () => {
		const result = mergeDelta(
			sortedSchema,
			'pages',
			{ blocks: change({ delete: [2] }) },
			{ blocks: change({ update: [{ id: 2, sort: 1, label: 'Back' }] }) },
		);

		expect(result['blocks']).toEqual(change({ update: [{ id: 2, sort: 1, label: 'Back' }] }));
	});

	test('refuses a change with too many rows', () => {
		const update = Array.from({ length: MAX_CHANGE_ENTRIES + 1 }, (_, id) => ({ id }));

		expect(() => mergeDelta(schema, 'pages', { blocks: change({}) }, { blocks: change({ update }) })).toThrow(
			/more than/,
		);
	});
});

describe('mergeDelta with a list in a JSON field', () => {
	const published = {
		content: [
			{ id: 'a', type: 'hero', headline: 'A', buttons: [{ id: 'b1', label: 'One' }] },
			{ id: 'b', type: 'cta', headline: 'B' },
		],
	};

	test('applies a change to the published list when the draft has none', () => {
		const result = mergeDelta(
			schema,
			'pages',
			{ title: 'Draft' },
			{ content: { update: [{ id: 'b', headline: 'B2' }] } },
			published,
		);

		expect(result).toEqual({
			title: 'Draft',
			content: [published.content[0], { id: 'b', type: 'cta', headline: 'B2' }],
		});
	});

	test("keeps two editors' edits to different blocks", () => {
		const first = mergeDelta(schema, 'pages', {}, { content: { update: [{ id: 'a', headline: 'A2' }] } }, published);

		const second = mergeDelta(
			schema,
			'pages',
			first,
			{ content: { update: [{ id: 'b', headline: 'B2' }] } },
			published,
		);

		expect(second['content'].map((block: any) => block.headline)).toEqual(['A2', 'B2']);
	});

	test("applies a change to a block's own list", () => {
		const result = mergeDelta(
			schema,
			'pages',
			{},
			{ content: { update: [{ id: 'a', buttons: { create: [{ id: 'b2', label: 'Two', sort: 1 }] } }] } },
			published,
		);

		expect(result['content'][0].buttons).toEqual([
			{ id: 'b2', label: 'Two' },
			{ id: 'b1', label: 'One' },
		]);
	});

	test('replaces the list when a save sends it whole', () => {
		const result = mergeDelta(schema, 'pages', { content: published.content }, { content: [{ id: 'z' }] });
		expect(result['content']).toEqual([{ id: 'z' }]);
	});

	test('refuses a change with too many entries', () => {
		const create = Array.from({ length: MAX_CHANGE_ENTRIES + 1 }, (_, index) => ({ id: String(index) }));
		expect(() => mergeDelta(schema, 'pages', {}, { content: { create } })).toThrow();
	});

	test('applies a change in a plain save too, and leaves other fields as sent', () => {
		const result = applyJsonListChanges(
			schema,
			'pages',
			{ content: [{ id: 'a', headline: 'A' }] },
			{ title: 'New', content: { update: [{ id: 'a', headline: 'A2' }] } },
		);

		expect(result).toEqual({ title: 'New', content: [{ id: 'a', headline: 'A2' }] });
	});

	test('names the fields that need their published list', () => {
		expect(
			getJsonListChangeFields(
				schema,
				'pages',
				{ title: 'x' },
				{ content: { create: [] }, title: { create: [] }, blocks: change({}) },
			),
		).toEqual(['content']);

		expect(getJsonListChangeFields(schema, 'pages', { content: [] }, { content: { create: [] } })).toEqual([]);
	});
});
