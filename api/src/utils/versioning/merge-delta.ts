import { InvalidPayloadError, UnprocessableContentError } from '@directus/errors';
import type { PrimaryKey, SchemaOverview } from '@directus/types';
import { applyJsonListChange, getRelationInfo, isJsonListChange } from '@directus/utils';
import { isPlainObject } from 'lodash-es';

type Change = { create: Record<string, any>[]; update: Record<string, any>[]; delete: PrimaryKey[] };

/** Most rows one save may change in one relational field, so a huge payload can't hold the version lock for long */
export const MAX_CHANGE_ENTRIES = 1000;

/**
 * Starts the reason of the error a merge throws when a save's sort values collide with rows another save added
 * since it read the list. The caller reads the list again and retries.
 */
export const SORT_CONFLICT_REASON = 'Sort conflict';

/**
 * Merges an incoming version delta into the stored one, so savers can send just their own change to a
 * relational field instead of the whole field. Creates and deletes add up, updates to the same row combine,
 * and updates or deletes of a row the version created change or drop its create entry. Anything that isn't
 * a relational change on both sides is replaced, as a plain save does.
 *
 * A change to a list inside a JSON field, like a page's blocks, applies to the draft's list, or to the published
 * one (`published`) when the draft hasn't changed the field yet. The draft then stores the whole list.
 */
export function mergeDelta(
	schema: SchemaOverview,
	collection: string,
	base: Record<string, any>,
	incoming: Record<string, any>,
	published: Record<string, any> = {},
): Record<string, any> {
	assertChangeSizes(schema, collection, incoming);
	return mergeInto(schema, collection, base, incoming, published);
}

/** The JSON fields a save changes part of a list in, whose published value the merge needs if the draft has none */
export function getJsonListChangeFields(
	schema: SchemaOverview,
	collection: string,
	base: Record<string, any>,
	incoming: Record<string, any>,
): string[] {
	return Object.entries(incoming)
		.filter(([field, value]) => isJsonField(schema, collection, field) && isJsonListChange(value) && !(field in base))
		.map(([field]) => field);
}

/** The save with each change to part of a JSON list applied, for a plain save that replaces fields */
export function applyJsonListChanges(
	schema: SchemaOverview,
	collection: string,
	base: Record<string, any>,
	incoming: Record<string, any>,
	published: Record<string, any> = {},
): Record<string, any> {
	const result = { ...incoming };

	for (const [field, value] of Object.entries(incoming)) {
		if (!isJsonField(schema, collection, field) || !isJsonListChange(value)) continue;
		assertJsonChangeSize(value);
		result[field] = applyJsonListChange(field in base ? base[field] : published[field], value);
	}

	return result;
}

function mergeInto(
	schema: SchemaOverview,
	collection: string,
	base: Record<string, any>,
	incoming: Record<string, any>,
	published: Record<string, any> = {},
): Record<string, any> {
	const result = { ...base };

	for (const [field, value] of Object.entries(incoming)) {
		const current = base[field];

		if (isJsonField(schema, collection, field) && isJsonListChange(value)) {
			assertJsonChangeSize(value);
			result[field] = applyJsonListChange(field in base ? current : published[field], value);
			continue;
		}

		const { relation, relationType } = getRelationInfo(schema.relations, collection, field);

		if (relationType === 'o2m' && relation && isChange(current) && isChange(value)) {
			// The change's own _user and _date come from the newest save
			result[field] = {
				...current,
				...value,
				...mergeChange(
					schema,
					relation.collection,
					toChange(current),
					toChange(value),
					relation.meta?.sort_field ?? null,
				),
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
				? mergeInto(schema, related as string, current, value)
				: value;
	}

	return result;
}

function mergeChange(
	schema: SchemaOverview,
	collection: string,
	base: Change,
	incoming: Change,
	sortField: string | null,
): Change {
	const primaryKey = schema.collections[collection]?.primary ?? 'id';

	const idOf = (entry: unknown) =>
		isPlainObject(entry) && (entry as Record<string, any>)[primaryKey] != null
			? String((entry as Record<string, any>)[primaryKey])
			: null;

	const create = [...base.create];
	const update = [...base.update];
	const createIndex = new Map<string, number>();
	const updateIndex = new Map<string, number>();

	create.forEach((entry, index) => {
		const id = idOf(entry);
		if (id !== null) createIndex.set(id, index);
	});

	update.forEach((entry, index) => {
		const id = idOf(entry);
		if (id !== null) updateIndex.set(id, index);
	});

	assertSortsFree(base, incoming, sortField, idOf);

	for (const entry of incoming.create) {
		const id = idOf(entry);
		const index = id === null ? undefined : createIndex.get(id);

		if (index !== undefined) {
			create[index] = mergeInto(schema, collection, create[index]!, entry);
		} else {
			if (id !== null) createIndex.set(id, create.length);
			create.push(entry);
		}
	}

	const storedDeletes = new Set(base.delete.map(String));
	const incomingDeletes = new Set(incoming.delete.map(String));
	const positionKeys = new Set([primaryKey, sortField, '_user', '_date']);

	for (const entry of incoming.update) {
		const id = idOf(entry);

		// Only a position for a row the draft deleted: a stale reorder, not an undo, so it can't bring the row back
		if (
			id !== null &&
			storedDeletes.has(id) &&
			!incomingDeletes.has(id) &&
			Object.keys(entry).every((key) => positionKeys.has(key))
		) {
			throw new UnprocessableContentError({
				reason: `${SORT_CONFLICT_REASON}: a row in the list was deleted since it was read`,
			});
		}

		const inCreate = id === null ? undefined : createIndex.get(id);
		const inUpdate = id === null ? undefined : updateIndex.get(id);

		if (inCreate !== undefined) {
			create[inCreate] = mergeInto(schema, collection, create[inCreate]!, entry);
		} else if (inUpdate !== undefined) {
			update[inUpdate] = mergeInto(schema, collection, update[inUpdate]!, entry);
		} else {
			if (id !== null) updateIndex.set(id, update.length);
			update.push(entry);
		}
	}

	// A row this save creates or updates is back, e.g. an undone delete; this save's own deletes still win
	const revived = new Set([...incoming.create, ...incoming.update].map(idOf).filter((id): id is string => id !== null));

	const deleted = new Map<string, PrimaryKey>();

	for (const id of base.delete) if (!revived.has(String(id))) deleted.set(String(id), id);
	for (const id of incoming.delete) deleted.set(String(id), id);

	const isDeleted = (entry: Record<string, any>) => {
		const id = idOf(entry);
		return id !== null && deleted.has(id);
	};

	return {
		// Deleting a row the version created just drops its create; there's nothing to delete on promote
		create: create.filter((entry) => !isDeleted(entry)),
		update: update.filter((entry) => !isDeleted(entry)),
		delete: [...deleted].filter(([id]) => !createIndex.has(id)).map(([, id]) => id),
	};
}

/**
 * A save that sets sort values sends them for every row it knew of. A row another save stored since, holding one
 * of those sort values, would end up sharing it, so the save is refused for the caller to retry on a fresh read.
 */
function assertSortsFree(
	base: Change,
	incoming: Change,
	sortField: string | null,
	idOf: (entry: unknown) => string | null,
) {
	if (!sortField) return;

	const sorted = [...incoming.create, ...incoming.update].filter(
		(entry) => isPlainObject(entry) && entry[sortField] != null,
	);

	if (!sorted.length) return;

	const known = new Set(sorted.map(idOf).filter((id): id is string => id !== null));
	const taken = new Set(sorted.map((entry) => String(entry[sortField])));
	const removed = new Set(incoming.delete.map(String));

	const collides = [...base.create, ...base.update].some((entry) => {
		if (!isPlainObject(entry) || entry[sortField] == null) return false;
		const id = idOf(entry);
		if (id !== null && (known.has(id) || removed.has(id))) return false;
		return taken.has(String(entry[sortField]));
	});

	if (collides) {
		throw new UnprocessableContentError({
			reason: `${SORT_CONFLICT_REASON}: the list changed since it was read`,
		});
	}
}

/** Refuses a save with too many rows in one to-many field, at any depth, whether or not the draft holds a change there */
function assertChangeSizes(schema: SchemaOverview, collection: string, value: unknown, depth = 0) {
	if (!isPlainObject(value) || depth > 10) return;

	const row = value as Record<string, any>;

	for (const [field, nested] of Object.entries(row)) {
		const { relation, relationType } = getRelationInfo(schema.relations, collection, field);
		if (!relation || !relationType) continue;

		if (relationType === 'o2m') {
			let entries: unknown[] = [];
			if (isChange(nested)) entries = [...(nested.create ?? []), ...(nested.update ?? []), ...(nested.delete ?? [])];
			else if (Array.isArray(nested)) entries = nested;

			if (entries.length > MAX_CHANGE_ENTRIES) {
				throw new InvalidPayloadError({ reason: `A change can't hold more than ${MAX_CHANGE_ENTRIES} rows` });
			}

			for (const entry of entries) assertChangeSizes(schema, relation.collection, entry, depth + 1);
			continue;
		}

		const related = relationType === 'm2o' ? relation.related_collection : row[relation.meta!.one_collection_field!];

		if (typeof related === 'string' && related in schema.collections) {
			assertChangeSizes(schema, related, nested, depth + 1);
		}
	}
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

function isJsonField(schema: SchemaOverview, collection: string, field: string) {
	return schema.collections[collection]?.fields[field]?.type === 'json';
}

function assertJsonChangeSize(change: { create?: unknown[]; update?: unknown[]; delete?: unknown[] }) {
	const size = (change.create?.length ?? 0) + (change.update?.length ?? 0) + (change.delete?.length ?? 0);

	if (size > MAX_CHANGE_ENTRIES) {
		throw new InvalidPayloadError({ reason: `A change can't hold more than ${MAX_CHANGE_ENTRIES} rows` });
	}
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
