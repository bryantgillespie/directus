import { describe, expect, it } from 'vitest';
import {
	getJsonListDefinition,
	getJsonListValue,
	getJsonTypeKey,
	nestJsonChange,
	parseJsonFieldPath,
	parseJsonListPath,
} from './json-lists';

const field = {
	field: 'blocks',
	type: 'json',
	meta: {
		interface: 'block-builder',
		options: {
			blocks: [
				{
					type: 'hero',
					name: 'Hero',
					icon: 'title',
					template: '{{headline}}',
					fields: [
						{ field: 'headline', type: 'text' },
						{
							field: 'buttons',
							type: 'json',
							meta: { interface: 'list', options: { addLabel: 'Add Button', fields: [{ field: 'label' }] } },
						},
					],
				},
				{ type: 'cta', fields: [] },
			],
		},
	},
} as any;

const value = [
	{ id: 'h', type: 'hero', headline: 'Hi', buttons: [{ id: 'b1', label: 'Go' }] },
	{ id: 'c', type: 'cta' },
];

describe('json list paths', () => {
	it('splits a path into its root and the entries down to the list', () => {
		expect(parseJsonListPath('blocks')).toEqual({ root: 'blocks', steps: [] });
		expect(parseJsonListPath('blocks.h.buttons')).toEqual({ root: 'blocks', steps: [{ id: 'h', field: 'buttons' }] });
	});

	it("names an entry's field", () => {
		expect(parseJsonFieldPath('blocks.h.headline')).toEqual({ list: 'blocks', row: 'h', field: 'headline' });

		expect(parseJsonFieldPath('blocks.h.buttons.b1.label')).toEqual({
			list: 'blocks.h.buttons',
			row: 'b1',
			field: 'label',
		});

		expect(parseJsonFieldPath('blocks')).toBeNull();
		expect(parseJsonFieldPath('blocks.h')).toBeNull();
	});

	it('nests a change up through the entries it sits in', () => {
		expect(nestJsonChange('blocks', { delete: ['c'] })).toEqual({ blocks: { delete: ['c'] } });

		expect(nestJsonChange('blocks.h.buttons', { create: [{ id: 'b2' }] })).toEqual({
			blocks: { update: [{ id: 'h', buttons: { create: [{ id: 'b2' }] } }] },
		});
	});

	it('finds the list a path leads to', () => {
		expect(getJsonListValue(value, 'blocks')).toHaveLength(2);
		expect(getJsonListValue(value, 'blocks.h.buttons')).toEqual([{ id: 'b1', label: 'Go' }]);
		expect(getJsonListValue(value, 'blocks.missing.buttons')).toBeNull();
	});
});

describe('getJsonListDefinition', () => {
	it("gives a block builder's block types", () => {
		const definition = getJsonListDefinition('pages', 'blocks', field, value)!;

		expect(definition.types.map((type) => [type.key, type.type, type.name])).toEqual([
			['json:pages:blocks:hero', 'hero', 'Hero'],
			['json:pages:blocks:cta', 'cta', 'CTA'],
		]);
	});

	it('gives a list inside a block its one kind of entry, named from its add label', () => {
		const definition = getJsonListDefinition('pages', 'blocks.h.buttons', field, value)!;

		expect(definition.types).toHaveLength(1);
		expect(definition.types[0]).toMatchObject({ key: 'json:pages:blocks.buttons:', type: null, name: 'Button' });
		expect(definition.types[0]!.fields.map((f) => f.field)).toEqual(['label']);
	});

	it('is null for a path into a block that has no such list', () => {
		expect(getJsonListDefinition('pages', 'blocks.c.buttons', field, value)).toBeNull();

		expect(
			getJsonListDefinition('pages', 'blocks', { field: 'blocks', meta: { interface: 'input' } } as any, value),
		).toBeNull();
	});

	it('names a type key by its path without ids', () => {
		expect(getJsonTypeKey('pages', 'blocks.h.buttons', null)).toBe('json:pages:blocks.buttons:');
	});
});
