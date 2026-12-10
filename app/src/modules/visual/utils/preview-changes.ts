import type { Field } from '@directus/types';

const RELATIONAL_SPECIALS = ['m2o', 'o2m', 'm2m', 'm2a', 'file', 'files', 'translations'];

/**
 * The part of unsaved changes the site may see to preview them: plain values of visible, non-relational
 * fields. Anything else (hidden fields like internal notes, nested items) stays in Studio, since any script
 * on the site can read what's sent to it.
 */
export function previewableChanges(
	changes: Record<string, unknown>,
	getField: (field: string) => Field | null | undefined,
): Record<string, string | number | boolean | null> {
	const result: Record<string, string | number | boolean | null> = {};

	for (const [key, value] of Object.entries(changes)) {
		if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) continue;

		const field = getField(key);
		if (!field || field.type === 'alias' || field.meta?.hidden) continue;
		if (field.meta?.special?.some((special) => RELATIONAL_SPECIALS.includes(special))) continue;

		result[key] = value as string | number | boolean | null;
	}

	return result;
}
