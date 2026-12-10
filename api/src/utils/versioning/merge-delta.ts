import type { PrimaryKey, SchemaOverview } from '@directus/types';
import { getRelationInfo } from '@directus/utils';
import { isPlainObject } from 'lodash-es';

type Change = { create: Record<string, any>[]; update: Record<string, any>[]; delete: PrimaryKey[] };

/**
 * Merges an incoming version delta into the stored one, so savers can send just their own change to a
 * relational field instead of the whole field. Creates and deletes add up, updates to the same row combine,
 * and updates or deletes of a row the version created change or drop its create entry. Anything that isn't
 * a relational change on both sides is replaced, as a plain save does.
 */
export function mergeDelta(
	schema: SchemaOverview,
	collection: string,
	base: Record<string, any>,
	incoming: Record<string, any>,
): Record<string, any> {
	const result = { ...base };

	for (const [field, value] of Object.entries(incoming)) {
		const current = base[field];
		const { relation, relationType } = getRelationInfo(schema.relations, collection, field);

		if (relationType === 'o2m' && relation && isChange(current) && isChange(value)) {
			// The change's own _user and _date come from the newest save
			result[field] = {
				...current,
				...value,
				...mergeChange(schema, relation.collection, toChange(current), toChange(value)),
			};

			continue;
		}

		let related: unknown = null;
		if (relationType === 'm2o') related = relation?.related_collection;

		if (relationType === 'a2o') {
			const collectionField = relation!.meta!.one_collection_field!;
			const before = base[collectionField];
			related = incoming[collectionField] ?? before;
			// Pointing at another collection is a different item, so nothing carries over
			if (before != null && String(before) !== String(related)) related = null;
		}

		const nested = typeof related === 'string' && related in schema.collections;

		result[field] =
			nested && isSameItem(schema, related as string, current, value)
				? mergeDelta(schema, related as string, current, value)
				: value;
	}

	return result;
}

function mergeChange(schema: SchemaOverview, collection: string, base: Change, incoming: Change): Change {
	const primaryKey = schema.collections[collection]?.primary ?? 'id';
	const create = [...base.create];
	const update = [...base.update];

	const findIn = (entries: Record<string, any>[], id: unknown) =>
		id == null ? -1 : entries.findIndex((other) => isPlainObject(other) && String(other[primaryKey]) === String(id));

	for (const entry of incoming.create) {
		const index = findIn(create, entry?.[primaryKey]);
		if (index !== -1) create[index] = mergeDelta(schema, collection, create[index]!, entry);
		else create.push(entry);
	}

	for (const entry of incoming.update) {
		const createIndex = findIn(create, entry?.[primaryKey]);
		const updateIndex = findIn(update, entry?.[primaryKey]);

		if (createIndex !== -1) create[createIndex] = mergeDelta(schema, collection, create[createIndex]!, entry);
		else if (updateIndex !== -1) update[updateIndex] = mergeDelta(schema, collection, update[updateIndex]!, entry);
		else update.push(entry);
	}

	const deleted = [...new Set([...base.delete, ...incoming.delete].map(String))];
	const isDeleted = (entry: Record<string, any>) => isPlainObject(entry) && deleted.includes(String(entry[primaryKey]));

	return {
		// Deleting a row the version created just drops its create; there's nothing to delete on promote
		create: create.filter((entry) => !isDeleted(entry)),
		update: update.filter((entry) => !isDeleted(entry)),
		delete: [...base.delete, ...incoming.delete]
			.filter((id, index, all) => all.findIndex((other) => String(other) === String(id)) === index)
			.filter((id) => findIn(create, id) === -1),
	};
}

/**
 * Nested objects merge only when both are the same row. Merging a reassigned relation would carry the old
 * item's edits onto the new one, and new items without a key can't be told apart.
 */
function isSameItem(schema: SchemaOverview, collection: string, base: unknown, incoming: unknown) {
	if (!isPlainObject(base) || !isPlainObject(incoming)) return false;

	const primaryKey = schema.collections[collection]?.primary ?? 'id';
	const before = (base as Record<string, any>)[primaryKey];
	const after = (incoming as Record<string, any>)[primaryKey];

	return before != null && after != null && String(before) === String(after);
}

/** Each list of a detailed change is optional */
function isChange(value: unknown): value is Partial<Change> {
	return (
		isPlainObject(value) &&
		['create', 'update', 'delete'].some((action) => Array.isArray((value as any)[action])) &&
		Object.keys(value as object).every((key) => ['create', 'update', 'delete', '_user', '_date'].includes(key))
	);
}

function toChange(value: Partial<Change>): Change {
	return { create: value.create ?? [], update: value.update ?? [], delete: value.delete ?? [] };
}
