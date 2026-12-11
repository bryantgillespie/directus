import { EditableList, isBlank } from './editable-list.ts';
import { EditableStore } from './editable-store.ts';
import { ListStore } from './list-store.ts';
import type { DraftRowsData } from './types/index.ts';

type Stamp = { row?: string; item?: string };

/**
 * Gives rows a draft created the ids the editor knows them by. Draft reads leave those rows without an id,
 * so the site renders them with an empty row marker; the editor sends each list's full order and which
 * ids in it are new, and the empty markers are matched to them by position. Stamps go in attributes of
 * their own, never the site's, and are recomputed on every pass since frameworks reuse elements freely.
 */
export class DraftRows {
	private static data: DraftRowsData = {};
	private static stamped = new Map<HTMLElement, Stamp>();
	private static onChange: (() => void) | null = null;

	static setListener(listener: (() => void) | null) {
		DraftRows.onChange = listener;
	}

	static set(data: DraftRowsData | null) {
		// Sent again whenever the editor's lists change; an unchanged one would only resync the page
		if (JSON.stringify(data ?? {}) === JSON.stringify(DraftRows.data)) return;
		DraftRows.data = data ?? {};
		DraftRows.onChange?.();
	}

	static clear() {
		DraftRows.data = {};
		DraftRows.apply(new Map());
	}

	/** Restamps every registered list; returns whether any stamp changed */
	static stamp() {
		const next = new Map<HTMLElement, Stamp>();

		for (const list of ListStore.getItems()) {
			const entry = DraftRows.data[list.key];
			if (!entry) continue;

			const rows = list.getRowElements();
			const domIds = rows.map((row) => (isBlank(row.dataset['directusRow']) ? null : row.dataset['directusRow']!));
			if (!domIds.includes(null)) continue;

			const collections = rows.map((row, index) => (domIds[index] === null ? DraftRows.collectionOf(row) : null));
			const match = matchDraftRows(domIds, entry.order, entry.created, collections);
			if (!match) continue;

			rows.forEach((row, index) => {
				const id = match[index];
				if (!id) return;

				next.set(row, { row: id });
				DraftRows.stampInside(row, entry.created[id]!, next);
			});
		}

		return DraftRows.apply(next);
	}

	/** Fills in the item on the new row's own fields and lists, not those of rows nested deeper */
	private static stampInside(
		row: HTMLElement,
		created: { collection: string; item: string },
		next: Map<HTMLElement, Stamp>,
	) {
		for (const { marker, collection } of DraftRows.blankMarkers(row)) {
			if (collection === created.collection) next.set(marker, { ...next.get(marker), item: created.item });
		}
	}

	/**
	 * The collection of the row's own markers with an empty item, when they all agree. Field markers
	 * decide when there are any, since a list in the row may belong to an item the block links to.
	 */
	private static collectionOf(row: HTMLElement) {
		const markers = DraftRows.blankMarkers(row);
		const fields = markers.filter(({ marker }) => marker.dataset['directus'] !== undefined);
		const collections = new Set((fields.length ? fields : markers).map(({ collection }) => collection));
		return collections.size === 1 ? [...collections][0]! : null;
	}

	private static blankMarkers(row: HTMLElement) {
		const markers = [row, ...Array.from(row.querySelectorAll<HTMLElement>('[data-directus],[data-directus-list]'))];
		const result: { marker: HTMLElement; collection: string }[] = [];

		for (const marker of markers) {
			if (marker !== row && marker.closest(EditableList.ROW_SELECTOR) !== row) continue;

			for (const attribute of [marker.dataset['directus'], marker.dataset['directusList']]) {
				if (attribute === undefined) continue;

				const { collection, item } = EditableList.listAttrToObject(attribute);
				if (collection && isBlank(String(item ?? ''))) result.push({ marker, collection });
			}
		}

		return result;
	}

	/** Writes the stamps that differ, and drops what was registered from the old ones so it registers again */
	private static apply(next: Map<HTMLElement, Stamp>) {
		let changed = false;

		for (const element of new Set([...DraftRows.stamped.keys(), ...next.keys()])) {
			const stamp = next.get(element) ?? {};
			let elementChanged = false;

			elementChanged = setData(element, EditableList.DRAFT_ROW_DATASET, stamp.row) || elementChanged;
			elementChanged = setData(element, EditableList.DRAFT_ITEM_DATASET, stamp.item) || elementChanged;
			if (!elementChanged) continue;

			changed = true;
			ListStore.removeItem(element);

			const field = EditableStore.getItem(element);
			if (field) EditableStore.removeItems([field]);
		}

		DraftRows.stamped = next;
		return changed;
	}
}

function setData(element: HTMLElement, key: string, value: string | undefined) {
	if (element.dataset[key] === value) return false;

	if (value === undefined) delete element.dataset[key];
	else element.dataset[key] = value;

	return true;
}

/**
 * Matches a list's rendered rows (ids, or null for an empty marker) to the editor's full order. Real rows
 * must appear in that order. Between two real rows, the empty markers take that stretch's created ids in
 * order, skipping rows the site doesn't render. When the site hides some of the created rows too, the
 * markers are told apart by collection (`collections`, per rendered row); anything still ambiguous or that
 * doesn't line up returns null, so nothing gets a wrong id.
 */
export function matchDraftRows(
	domIds: (string | null)[],
	order: string[],
	created: Record<string, unknown>,
	collections: (string | null)[] = [],
): (string | null)[] | null {
	const result: (string | null)[] = [];
	let position = 0;
	let index = 0;

	while (index < domIds.length) {
		const id = domIds[index]!;

		if (id !== null) {
			const found = order.indexOf(id, position);
			if (found === -1) return null;

			result.push(null);
			position = found + 1;
			index++;
			continue;
		}

		// The stretch of empty markers, and the stretch of the order up to the next real row
		let end = index;
		while (end < domIds.length && domIds[end] === null) end++;

		const nextReal = end < domIds.length ? order.indexOf(domIds[end]!, position) : order.length;
		if (nextReal === -1) return null;

		const candidates = order.slice(position, nextReal).filter((candidate) => candidate in created);
		const stretch = domIds.slice(index, end).map((_, offset) => collections[index + offset] ?? null);
		const matched = matchStretch(candidates, created, stretch);
		if (!matched) return null;

		result.push(...matched);
		position = nextReal;
		index = end;
	}

	return result;
}

function matchStretch(candidates: string[], created: Record<string, unknown>, collections: (string | null)[]) {
	if (collections.length > candidates.length) return null;

	if (collections.length === candidates.length) {
		// A marker whose collection is known must sit where a created row of that collection does
		const fits = collections.every((collection, position) => {
			const candidateCollection = (created[candidates[position]!] as { collection?: string } | undefined)?.collection;
			return !collection || !candidateCollection || collection === candidateCollection;
		});

		return fits ? candidates : null;
	}

	// Some created rows are hidden: each marker takes the next candidate of its collection, which only holds up
	// when every collection's markers and candidates line up one to one
	const byCollection = new Map<string, string[]>();

	for (const candidate of candidates) {
		const collection = (created[candidate] as { collection?: string } | undefined)?.collection;
		if (!collection) return null;
		byCollection.set(collection, [...(byCollection.get(collection) ?? []), candidate]);
	}

	const counts = new Map<string, number>();

	for (const collection of collections) {
		if (!collection) return null;
		counts.set(collection, (counts.get(collection) ?? 0) + 1);
	}

	for (const [collection, count] of counts) {
		if (byCollection.get(collection)?.length !== count) return null;
	}

	return collections.map((collection) => byCollection.get(collection!)!.shift()!);
}
