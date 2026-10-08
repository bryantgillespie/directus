import { EditableList } from './editable-list.ts';
import type { ListData, SelectRowData } from './types/index.ts';

export class ListStore {
	private static items: EditableList[] = [];
	private static lastSnapshot = '';
	private static clickListener: ((event: MouseEvent) => void) | null = null;

	static getItemByKey(key: string) {
		return ListStore.items.find((item) => item.key === key);
	}

	static getItem(element: Element) {
		return ListStore.items.find((item) => item.element === element);
	}

	static addItem(item: EditableList) {
		ListStore.items.push(item);
	}

	static removeDetached() {
		ListStore.items = ListStore.items.filter((item) => item.element.isConnected);
	}

	static removeItems() {
		if (ListStore.clickListener) document.removeEventListener('click', ListStore.clickListener, true);
		ListStore.clickListener = null;
		ListStore.items = [];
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

	/** The innermost registered row an element belongs to */
	static rowElementFromTarget(target: Element) {
		const row = target.closest<HTMLElement>(EditableList.ROW_SELECTOR);
		if (!row) return null;

		const listElement = EditableList.closestList(row);
		const list = listElement ? ListStore.getItem(listElement) : undefined;
		if (!list) return null;

		return { list, row };
	}

	static rowFromTarget(target: Element): SelectRowData {
		const hit = ListStore.rowElementFromTarget(target);
		return hit ? { key: hit.list.key, row: EditableList.rowId(hit.row) } : null;
	}

	static onRowClick(callback: (data: NonNullable<SelectRowData>) => void) {
		if (ListStore.clickListener) return;

		ListStore.clickListener = (event: MouseEvent) => {
			if (!(event.target instanceof Element)) return;

			const data = ListStore.rowFromTarget(event.target);
			if (data) callback(data);
		};

		document.addEventListener('click', ListStore.clickListener, true);
	}
}
