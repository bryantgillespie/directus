import { EditableList } from './editable-list.ts';
import type { ListCapabilities, ListCapabilitiesData, ListData, SelectRowData } from './types/index.ts';

export class ListStore {
	private static items: EditableList[] = [];
	private static byElement = new WeakMap<Element, EditableList>();
	private static lastSnapshot = '';
	private static clickListener: ((event: MouseEvent) => void) | null = null;
	/** Null until the editor says what it supports, so every list gets chrome until then */
	private static capabilities: ListCapabilitiesData | null = null;

	static getItemByKey(key: string) {
		return ListStore.items.find((item) => item.key === key);
	}

	static getItems() {
		return ListStore.items;
	}

	static getItem(element: Element) {
		return ListStore.byElement.get(element);
	}

	static setCapabilities(capabilities: ListCapabilitiesData | null) {
		ListStore.capabilities = capabilities;
	}

	static getCapabilities(list: EditableList): ListCapabilities | null {
		if (!ListStore.capabilities) return { move: true, duplicate: true, remove: true };
		return ListStore.capabilities[list.key] ?? null;
	}

	static addItem(item: EditableList) {
		ListStore.items.push(item);
		ListStore.byElement.set(item.element, item);
	}

	static removeItem(element: Element) {
		ListStore.items = ListStore.items.filter((item) => item.element !== element);
		ListStore.byElement.delete(element);
	}

	static removeDetached() {
		ListStore.items = ListStore.items.filter((item) => {
			if (item.element.isConnected && item.hasCurrentMarker()) return true;

			ListStore.byElement.delete(item.element);
			return false;
		});
	}

	static removeItems() {
		ListStore.offRowClick();
		ListStore.items = [];
		ListStore.byElement = new WeakMap();
		ListStore.lastSnapshot = '';
		ListStore.capabilities = null;
	}

	/** The next snapshot counts as changed, so the lists are sent even if they're the same */
	static forgetSnapshot() {
		ListStore.lastSnapshot = '';
	}

	/** Returns the lists in document order, or null when nothing changed since the last call */
	static takeChangedSnapshot(): ListData[] | null {
		const sorted = [...ListStore.items].sort((a, b) =>
			a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
		);

		const data = sorted.map((item) => item.toData((element) => ListStore.getItem(element)?.key));
		const snapshot = JSON.stringify(data);

		if (snapshot === ListStore.lastSnapshot) return null;

		ListStore.lastSnapshot = snapshot;
		return data;
	}

	/**
	 * The innermost row an element belongs to whose list is registered and editable. Rows of lists that
	 * aren't (a typo'd marker, an unsupported relation) count as part of the row around them.
	 */
	static rowElementFromTarget(target: Element) {
		let row = target.closest<HTMLElement>(EditableList.ROW_SELECTOR);

		while (row) {
			const listElement = EditableList.closestList(row);
			const list = listElement ? ListStore.getItem(listElement) : undefined;
			if (list && ListStore.getCapabilities(list) && EditableList.rowId(row)) return { list, row };

			row = row.parentElement?.closest<HTMLElement>(EditableList.ROW_SELECTOR) ?? null;
		}

		return null;
	}

	static rowFromTarget(target: Element): SelectRowData {
		const hit = ListStore.rowElementFromTarget(target);
		return hit ? { key: hit.list.key, row: EditableList.rowId(hit.row) } : null;
	}

	static offRowClick() {
		if (ListStore.clickListener) document.removeEventListener('click', ListStore.clickListener, true);
		ListStore.clickListener = null;
	}

	static onRowClick(callback: (data: NonNullable<SelectRowData>) => void) {
		if (ListStore.clickListener) return;

		ListStore.clickListener = (event: MouseEvent) => {
			if (!(event.target instanceof Element)) return;

			const data = ListStore.rowFromTarget(event.target);
			if (!data) return;

			// Like Puck, clicking a block selects it instead of following links or submitting forms
			event.preventDefault();
			callback(data);
		};

		document.addEventListener('click', ListStore.clickListener, true);
	}
}
