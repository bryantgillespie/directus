import { describe, expect, it } from 'vitest';
import { applyJsonListChange, diffJsonList, isJsonListChange } from './apply-json-list-change.js';

const blocks = [
	{ id: 'a', type: 'hero', headline: 'A' },
	{ id: 'b', type: 'cta', headline: 'B' },
	{ id: 'c', type: 'text', headline: 'C' },
];

describe('isJsonListChange', () => {
	it.each([
		[{ create: [] }, true],
		[{ create: [], update: [], delete: [] }, true],
		[{ update: [{ id: 'a' }], headline: 'x' }, false],
		[{ create: 'nope' }, false],
		[{}, false],
		[[], false],
		[null, false],
	])('%j is %s', (value, expected) => {
		expect(isJsonListChange(value)).toBe(expected);
	});
});

describe('applyJsonListChange', () => {
	it('keeps both of two editors who change different entries from the same read', () => {
		const first = applyJsonListChange(blocks, { update: [{ id: 'a', headline: 'A2' }] });
		const second = applyJsonListChange(first, { update: [{ id: 'c', headline: 'C2' }] });

		expect(second.map((entry) => entry['headline'])).toEqual(['A2', 'B', 'C2']);
	});

	it('merges an update into its entry instead of replacing it', () => {
		expect(applyJsonListChange(blocks, { update: [{ id: 'b', headline: 'B2' }] })[1]).toEqual({
			id: 'b',
			type: 'cta',
			headline: 'B2',
		});
	});

	it('appends a create without a position and places one with a position', () => {
		const result = applyJsonListChange(blocks, {
			create: [
				{ id: 'd', type: 'text' },
				{ id: 'e', type: 'text', sort: 1 },
			],
		});

		expect(result.map((entry) => entry['id'])).toEqual(['e', 'a', 'b', 'c', 'd']);
		expect(result[0]).not.toHaveProperty('sort');
	});

	it('moves an entry to its new position', () => {
		const result = applyJsonListChange(blocks, { update: [{ id: 'c', sort: 1 }] });
		expect(result.map((entry) => entry['id'])).toEqual(['c', 'a', 'b']);
	});

	it("keeps an entry another editor added when a reorder didn't know of it", () => {
		const added = applyJsonListChange(blocks, { create: [{ id: 'x', type: 'text' }] });

		const result = applyJsonListChange(added, {
			update: [
				{ id: 'c', sort: 1 },
				{ id: 'a', sort: 2 },
				{ id: 'b', sort: 3 },
			],
		});

		expect(result.map((entry) => entry['id'])).toEqual(['c', 'a', 'b', 'x']);
	});

	it('drops an update to an entry another editor deleted', () => {
		const deleted = applyJsonListChange(blocks, { delete: ['b'] });
		const result = applyJsonListChange(deleted, { update: [{ id: 'b', headline: 'B2' }] });

		expect(result.map((entry) => entry['id'])).toEqual(['a', 'c']);
	});

	it('updates an entry a create names that already exists', () => {
		const result = applyJsonListChange(blocks, { create: [{ id: 'a', headline: 'A2' }] });

		expect(result).toHaveLength(3);
		expect(result[0]).toEqual({ id: 'a', type: 'hero', headline: 'A2' });
	});

	it('ignores a create without an id', () => {
		expect(applyJsonListChange(blocks, { create: [{ type: 'text' }] })).toHaveLength(3);
	});

	it('applies a nested change to an entry’s own list', () => {
		const hero = { id: 'h', buttons: [{ id: 'b1', label: 'One' }] };

		const result = applyJsonListChange([hero], {
			update: [{ id: 'h', buttons: { create: [{ id: 'b2', label: 'Two' }], update: [{ id: 'b1', label: 'Uno' }] } }],
		});

		expect(result[0]!['buttons']).toEqual([
			{ id: 'b1', label: 'Uno' },
			{ id: 'b2', label: 'Two' },
		]);
	});

	it('turns a nested change in a new entry into its list', () => {
		const result = applyJsonListChange([], {
			create: [{ id: 'h', buttons: { create: [{ id: 'b1', label: 'One' }] } }],
		});

		expect(result).toEqual([{ id: 'h', buttons: [{ id: 'b1', label: 'One' }] }]);
	});

	it('starts from an empty list when there is none yet', () => {
		expect(applyJsonListChange(null, { create: [{ id: 'a' }] })).toEqual([{ id: 'a' }]);
	});

	it("doesn't change the list it was given", () => {
		const copy = structuredClone(blocks);
		applyJsonListChange(blocks, { update: [{ id: 'a', headline: 'A2' }], delete: ['b'] });
		expect(blocks).toEqual(copy);
	});
});

describe('diffJsonList', () => {
	it('is null when nothing changed', () => {
		expect(diffJsonList(blocks, structuredClone(blocks))).toBeNull();
	});

	it('sends only the entries that changed, whole', () => {
		const next = blocks.map((block) => (block.id === 'b' ? { ...block, headline: 'B2' } : block));
		expect(diffJsonList(blocks, next)).toEqual({ update: [{ id: 'b', type: 'cta', headline: 'B2' }] });
	});

	it('places new entries and drops deleted ones', () => {
		const next = [blocks[0]!, { id: 'n', type: 'text' }, blocks[2]!];

		expect(diffJsonList(blocks, next)).toEqual({
			create: [{ id: 'n', type: 'text', sort: 2 }],
			delete: ['b'],
		});
	});

	it('gives every entry its position when the order changed', () => {
		const next = [blocks[2]!, blocks[0]!, blocks[1]!];

		expect(diffJsonList(blocks, next)).toEqual({
			update: [
				{ id: 'c', sort: 1 },
				{ id: 'a', sort: 2 },
				{ id: 'b', sort: 3 },
			],
		});
	});

	it("rebuilds the next list when applied to the base, and keeps another editor's entry", () => {
		const next = [{ ...blocks[2]!, headline: 'C2' }, blocks[0]!];
		const change = diffJsonList(blocks, next)!;

		expect(applyJsonListChange(blocks, change)).toEqual(next);

		const elsewhere = applyJsonListChange(blocks, { update: [{ id: 'a', headline: 'A2' }] });
		expect(applyJsonListChange(elsewhere, change).map((entry) => entry['headline'])).toEqual(['C2', 'A2']);
	});
});
