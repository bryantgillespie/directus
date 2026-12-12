import type { Field } from '@directus/types';

const RELATIONAL_SPECIALS = ['m2o', 'o2m', 'm2m', 'm2a', 'files', 'translations'];

type PreviewValue = string | number | boolean | null | string[];

export function isPreviewValue(
	value: unknown,
	field: { meta?: { interface?: string | null } | null },
): value is PreviewValue {
	if (Array.isArray(value)) return field.meta?.interface === 'tags' && value.every((tag) => typeof tag === 'string');
	return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/** Only visible values, including single file IDs and tags. Any script on the site can read what's sent. */
export function previewableChanges(
	changes: Record<string, unknown>,
	getField: (field: string) => Field | null | undefined,
): Record<string, PreviewValue> {
	const result: Record<string, PreviewValue> = {};

	for (const [key, value] of Object.entries(changes)) {
		const field = getField(key);
		if (!field || field.type === 'alias' || field.meta?.hidden || !isPreviewValue(value, field)) continue;
		if (field.meta?.special?.some((special) => RELATIONAL_SPECIALS.includes(special))) continue;

		result[key] = Array.isArray(value) ? [...value] : value;
	}

	return result;
}
