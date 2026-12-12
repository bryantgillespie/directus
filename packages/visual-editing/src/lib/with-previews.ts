import type { Previews } from './types/index.ts';

type Item = Record<string, unknown>;
type Preview = Previews[string] & { collection: string };
/** The item holding a value and the field it's under; an array's entries share their array's */
type Place = { holder: Item; field: string } | null;

/**
 * The site's data with the editor's unsaved values merged in, for data in the shape Directus returned it.
 * The data itself is never changed: what a preview touches is copied, the rest is shared.
 *
 * An item takes the values previewed for its id, if it's where the editor says it is: e.g. a card under
 * its own group's `cards`, not a metric with the same integer id elsewhere. Under a many-to-any relation
 * (`collection` next to `item`) its collection has to match too. Without a place (e.g. the page itself),
 * only fields the item already has are taken. Paths (`blocks.<row id>.headline`) step through arrays by
 * row id.
 */
export function withPreviews<T>(data: T, previews: Previews): T {
	const byId = new Map<string, Preview[]>();

	for (const [key, preview] of Object.entries(previews)) {
		const split = key.indexOf(':');
		const id = key.slice(split + 1);
		byId.set(id, [...(byId.get(id) ?? []), { ...preview, collection: key.slice(0, split) }]);
	}

	return byId.size ? (visit(data, byId, null) as T) : data;
}

function visit(value: unknown, byId: Map<string, Preview[]>, place: Place): unknown {
	if (Array.isArray(value)) {
		const result = value.map((entry) => visit(entry, byId, place));
		return result.some((entry, index) => entry !== value[index]) ? result : value;
	}

	if (!isItem(value)) return value;

	let result: Item = value;

	for (const [field, entry] of Object.entries(value)) {
		const next = visit(entry, byId, { holder: value, field });
		if (next !== entry) result = { ...result, [field]: next };
	}

	if (value['id'] == null) return result;

	// Under a many-to-any relation, the item's collection sits next to it
	const collection =
		place?.field === 'item' && typeof place.holder['collection'] === 'string' ? place.holder['collection'] : null;

	for (const { collection: previewed, changes, parent } of byId.get(String(value['id'])) ?? []) {
		if (collection && collection !== previewed) continue;

		if (
			parent &&
			(place?.field !== parent.field ||
				place.holder['id'] == null ||
				String(place.holder['id']) !== String(parent.item))
		)
			continue;

		const known = !!parent || !!collection;

		const fields = Object.entries(changes).filter(([field]) => !field.includes('.') && (known || field in value));
		if (fields.length) result = { ...result, ...Object.fromEntries(fields) };

		for (const [path, change] of Object.entries(changes)) {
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
