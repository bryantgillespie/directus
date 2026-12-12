import type { Field } from '@directus/types';
import { expect, test } from 'vitest';
import { previewableChanges } from './preview-changes';

const fields: Record<string, Partial<Field>> = {
	features: { type: 'json', meta: { interface: 'tags' } as Field['meta'] },
	image: { type: 'uuid', meta: { special: ['file'] } as Field['meta'] },
	title: { type: 'string', meta: { hidden: false } as Field['meta'] },
	notes: { type: 'text', meta: { hidden: true } as Field['meta'] },
	author: { type: 'uuid', meta: { special: ['m2o'] } as Field['meta'] },
	cards: { type: 'alias', meta: { special: ['o2m'] } as Field['meta'] },
	count: { type: 'integer', meta: null },
};

const getField = (field: string) => fields[field] as Field | undefined;

test('keeps plain values of visible fields', () => {
	expect(previewableChanges({ title: 'Hi', count: 2 }, getField)).toEqual({ title: 'Hi', count: 2 });
});

test('drops hidden, relational, unknown, and nested values', () => {
	expect(
		previewableChanges(
			{ notes: 'internal', author: 'abc', cards: { create: [] }, missing: 'x', title: { nested: true } },
			getField,
		),
	).toEqual({});
});

test('previews a selected or cleared file without sending the file record', () => {
	expect(previewableChanges({ image: 'file-id' }, getField)).toEqual({ image: 'file-id' });
	expect(previewableChanges({ image: null }, getField)).toEqual({ image: null });
	expect(previewableChanges({ image: { id: 'file-id' } }, getField)).toEqual({});
});

test('only accepts string lists from tag fields', () => {
	expect(previewableChanges({ features: ['A'], title: ['A'] }, getField)).toEqual({ features: ['A'] });
	expect(previewableChanges({ features: [{ name: 'A' }] }, getField)).toEqual({});
});
