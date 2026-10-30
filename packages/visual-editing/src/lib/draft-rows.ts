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

			const match = matchDraftRows(domIds, entry.order, entry.created);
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
		const markers = [row, ...Array.from(row.querySelectorAll<HTMLElement>('[data-directus],[data-directus-list]'))];

		for (const marker of markers) {
			if (marker !== row && marker.closest(EditableList.ROW_SELECTOR) !== row) continue;

			for (const attribute of [marker.dataset['directus'], marker.dataset['directusList']]) {
				if (attribute === undefined) continue;

				const { collection, item } = EditableList.listAttrToObject(attribute);
				if (collection !== created.collection || !isBlank(String(item ?? ''))) continue;

				next.set(marker, { ...next.get(marker), item: created.item });
			}
		}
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
 * must appear in that order; each empty marker takes the next unused created id, skipping only rows the
 * site doesn't render. Anything that doesn't line up returns null, so nothing gets a wrong id.
 */
export function matchDraftRows(
	domIds: (string | null)[],
	order: string[],
	created: Record<string, unknown>,
): (string | null)[] | null {
	const rendered = new Set(domIds.filter((id): id is string => id !== null));
	const result: (string | null)[] = [];
	let position = 0;

	for (const id of domIds) {
		if (id !== null) {
			const index = order.indexOf(id, position);
			if (index === -1) return null;

			result.push(null);
			position = index + 1;
			continue;
		}

		let index = position;

		while (index < order.length && !(order[index]! in created)) {
			// A rendered row can't be skipped over: the empty marker would be out of place
			if (rendered.has(order[index]!)) return null;
			index++;
		}

		if (index === order.length) return null;

		result.push(order[index]!);
		position = index + 1;
	}

	return result;
}
