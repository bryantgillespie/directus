import type { Field } from '@directus/types';
import { expect, test } from 'vitest';
import { previewableChanges } from './preview-changes';

const fields: Record<string, Partial<Field>> = {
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
