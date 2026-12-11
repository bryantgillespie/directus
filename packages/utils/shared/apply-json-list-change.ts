import { isEqual } from 'lodash-es';
import { isObject } from './is-object.js';

type Entry = Record<string, unknown>;

/**
 * A change to a list of objects stored inside a JSON value, in the same shape as a relational change. Entries
 * are matched by their `id`. An entry's `sort` is the 1-based position it should end up at and isn't stored.
 */
export type JsonListChange = {
	create?: Entry[];
	update?: Entry[];
	delete?: (string | number)[];
};

const ACTIONS = ['create', 'update', 'delete'];

/** Only these three keys, each a list, so a stored object that happens to have one of them isn't mistaken for one */
export function isJsonListChange(value: unknown): value is JsonListChange {
	if (!isObject(value)) return false;
	const keys = Object.keys(value);

	return (
		keys.length > 0 &&
		keys.every((key) => ACTIONS.includes(key)) &&
		keys.every((key) => Array.isArray((value as Record<string, unknown>)[key]))
	);
}

/**
 * Applies a change to the current list, so editors changing different entries of the same list keep each other's
 * edits. An update merges into its entry, and a nested change in it applies to that entry's list. An update or
 * delete of an entry that's gone is dropped (the delete won), a create of an entry that exists updates it. Entries
 * without a position keep their order, and the ones with one are put there afterwards, lowest first.
 */
export function applyJsonListChange(current: unknown, change: JsonListChange): Entry[] {
	const list: Entry[] = Array.isArray(current) ? current.filter(isObject).map((entry) => ({ ...entry })) : [];
	const indexOf = (id: unknown) => list.findIndex((entry) => entry['id'] != null && String(entry['id']) === String(id));
	const positions = new Map<Entry, number>();

	const upsert = (incoming: Entry, create: boolean) => {
		if (!isObject(incoming)) return;
		const { sort, ...values } = incoming;
		const index = indexOf(values['id']);
		let entry: Entry;

		if (index === -1) {
			if (!create || values['id'] == null) return;
			entry = materialize(values);
			list.push(entry);
		} else {
			entry = mergeEntry(list[index]!, values);
			list[index] = entry;
		}

		if (typeof sort === 'number' && Number.isFinite(sort)) positions.set(entry, sort);
	};

	for (const entry of change.create ?? []) upsert(entry, true);
	for (const entry of change.update ?? []) upsert(entry, false);

	const deleted = new Set((change.delete ?? []).map(String));
	const kept = list.filter((entry) => !deleted.has(String(entry['id'])));

	const placed = kept.filter((entry) => positions.has(entry)).sort((a, b) => positions.get(a)! - positions.get(b)!);
	const result = kept.filter((entry) => !positions.has(entry));

	for (const entry of placed) {
		const index = Math.min(Math.max(positions.get(entry)! - 1, 0), result.length);
		result.splice(index, 0, entry);
	}

	return result;
}

function mergeEntry(current: Entry, incoming: Entry): Entry {
	const result = { ...current };

	for (const [key, value] of Object.entries(incoming)) {
		result[key] = isJsonListChange(value) ? applyJsonListChange(current[key], value) : value;
	}

	return result;
}

/** A new entry can still hold changes for its own lists, e.g. a copy of a block with its buttons as creates */
function materialize(values: Entry): Entry {
	return mergeEntry({}, values);
}

/** A list whose entries are all objects with an id, so a change to it can be told entry by entry */
export function isJsonList(value: unknown): value is Entry[] {
	return Array.isArray(value) && value.every((entry) => isObject(entry) && entry['id'] != null);
}

/**
 * The change that turns `base` into `next`, entry by entry: whole entries for new or changed ones, deleted ids,
 * and every entry's position when the order changed. `null` when they hold the same entries in the same order.
 */
export function diffJsonList(base: Entry[], next: Entry[]): JsonListChange | null {
	const before = new Map(base.map((entry) => [String(entry['id']), entry]));
	const after = new Set(next.map((entry) => String(entry['id'])));
	const kept = next.filter((entry) => before.has(String(entry['id'])));

	const reordered = !isEqual(
		kept.map((entry) => String(entry['id'])),
		base.filter((entry) => after.has(String(entry['id']))).map((entry) => String(entry['id'])),
	);

	const create: Entry[] = [];
	const update: Entry[] = [];

	next.forEach((entry, index) => {
		const previous = before.get(String(entry['id']));
		const sort = { sort: index + 1 };

		if (!previous) create.push({ ...entry, ...sort });
		else if (!isEqual(previous, entry)) update.push({ ...entry, ...(reordered ? sort : {}) });
		else if (reordered) update.push({ id: entry['id'], ...sort });
	});

	const deleted = base
		.filter((entry) => !after.has(String(entry['id'])))
		.map((entry) => entry['id'] as string | number);

	if (!create.length && !update.length && !deleted.length) return null;

	return {
		...(create.length ? { create } : {}),
		...(update.length ? { update } : {}),
		...(deleted.length ? { delete: deleted } : {}),
	};
}
