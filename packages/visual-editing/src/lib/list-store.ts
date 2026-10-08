import observeRect from '@reach/observe-rect';
import { EditableList } from './editable-list.ts';
import { OverlayManager } from './overlay-manager.ts';
import type { ListData, SelectRowData } from './types/index.ts';

export class ListStore {
	private static items: EditableList[] = [];
	private static lastSnapshot = '';
	private static clickListener: ((event: MouseEvent) => void) | null = null;
	private static selection: { element: HTMLElement; overlay: HTMLElement; observer: { unobserve(): void } } | null =
		null;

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
		if (ListStore.selection && !ListStore.selection.element.isConnected) ListStore.selectRow(null);
	}

	static removeItems() {
		if (ListStore.clickListener) document.removeEventListener('click', ListStore.clickListener, true);
		ListStore.clickListener = null;
		ListStore.items = [];
		ListStore.lastSnapshot = '';
		ListStore.selectRow(null);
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

	/** Maps a clicked element to the innermost registered row it belongs to */
	static rowFromTarget(target: Element): SelectRowData {
		const row = target.closest<HTMLElement>(EditableList.ROW_SELECTOR);
		if (!row) return null;

		const listElement = EditableList.closestList(row);
		const list = listElement ? ListStore.getItem(listElement) : undefined;
		if (!list) return null;

		return { key: list.key, row: EditableList.rowId(row) };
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

	static selectRow(data: SelectRowData) {
		if (ListStore.selection) {
			ListStore.selection.observer.unobserve();
			ListStore.selection.overlay.remove();
			ListStore.selection = null;
		}

		if (!data) return;

		const element = ListStore.getItemByKey(data.key)?.getRow(data.row);
		if (!element) return;

		const overlay = document.createElement('div');
		overlay.classList.add(OverlayManager.CONTAINER_RECT_CLASS_NAME);

		const rect = document.createElement('div');
		rect.classList.add(OverlayManager.RECT_CLASS_NAME, OverlayManager.RECT_HIGHLIGHT_ACTIVE_CLASS_NAME);

		const inner = document.createElement('div');
		inner.classList.add(OverlayManager.RECT_INNER_CLASS_NAME);

		rect.appendChild(inner);
		overlay.appendChild(rect);
		OverlayManager.getGlobalOverlay().appendChild(overlay);

		const update = (box: DOMRect) => {
			rect.style.width = `${box.width}px`;
			rect.style.height = `${box.height}px`;
			rect.style.transform = `translate(${box.left}px,${box.top}px)`;
		};

		update(element.getBoundingClientRect());

		// @ts-expect-error
		const observer = observeRect(element, update) as { observe(): void; unobserve(): void };
		observer.observe();

		ListStore.selection = { element, overlay, observer };

		element.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
	}
}
