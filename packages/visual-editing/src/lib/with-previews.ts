import type { Previews } from './types/index.ts';

type Item = Record<string, unknown>;

/**
 * The site's data with the editor's unsaved values merged in, for data in the shape Directus returned it.
 * The data itself is never changed: what a preview touches is copied, the rest is shared.
 *
 * An item takes the values previewed for its id. Its collection is only known under a many-to-any
 * relation (`collection` next to `item`). Elsewhere only fields the item already has are taken, so that
 * with integer ids, say, a button doesn't gain a hero's headline.
 * Paths (`blocks.<row id>.headline`) step through arrays by row id.
 */
export function withPreviews<T>(data: T, previews: Previews): T {
	const byId = new Map<string, { collection: string; changes: Item }[]>();

	for (const [key, changes] of Object.entries(previews)) {
		const split = key.indexOf(':');
		const id = key.slice(split + 1);
		byId.set(id, [...(byId.get(id) ?? []), { collection: key.slice(0, split), changes }]);
	}

	return byId.size ? (visit(data, byId, undefined) as T) : data;
}

function visit(
	value: unknown,
	byId: Map<string, { collection: string; changes: Item }[]>,
	collection?: string,
): unknown {
	if (Array.isArray(value)) {
		const result = value.map((entry) => visit(entry, byId));
		return result.some((entry, index) => entry !== value[index]) ? result : value;
	}

	if (!isItem(value)) return value;

	let result: Item = value;

	for (const [key, entry] of Object.entries(value)) {
		const inner = key === 'item' && typeof value['collection'] === 'string' ? value['collection'] : undefined;
		const next = visit(entry, byId, inner);
		if (next !== entry) result = { ...result, [key]: next };
	}

	if (value['id'] == null) return result;

	for (const preview of byId.get(String(value['id'])) ?? []) {
		if (collection && collection !== preview.collection) continue;

		const fields = Object.entries(preview.changes).filter(
			([field]) => !field.includes('.') && (collection || field in value),
		);

		if (fields.length) result = { ...result, ...Object.fromEntries(fields) };

		for (const [path, change] of Object.entries(preview.changes)) {
			if (path.includes('.')) result = setPath(result, path.split('.'), change) as Item;
		}
	}

	return result;
}

function setPath(target: unknown, [segment, ...rest]: string[], change: unknown): unknown {
	if (Array.isArray(target)) {
		const index = target.findIndex((row) => isItem(row) && String(row['id']) === segment);
		if (index === -1) return target;
		const next = [...target];
		next[index] = setPath(target[index], rest, change);
		return next;
	}

	if (!isItem(target) || segment === undefined) return target;
	if (!rest.length) return { ...target, [segment]: change };
	if (!(segment in target)) return target;

	return { ...target, [segment]: setPath(target[segment], rest, change) };
}

function isItem(value: unknown): value is Item {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}
