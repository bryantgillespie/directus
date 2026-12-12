import type { PrimaryKey } from '@directus/types';
import { EditableElement } from './editable-element.ts';
import { ListStore } from './list-store.ts';
import type { PreviewData, Previews } from './types/index.ts';

/**
 * On editable fields inside the selected block: "text" for plain text a click edits in place, "edit" for
 * anything else, which a click opens in the editor's popover
 */
export const FIELD_READY_ATTRIBUTE = 'data-directus-ready';

type PreviewListener = {
	callback: (previews: Previews) => void;
	items?: EditableElement[] | undefined;
	active: Map<string, Previews[string]>;
};

export class EditableStore {
	private static listeners = new Set<PreviewListener>();
	private static items: EditableElement[] = [];
	private static byElement = new WeakMap<Element, EditableElement>();
	private static byKey = new Map<EditableElement['key'], EditableElement>();
	/** Fields currently marked by markInSelection */
	private static marked = new Set<EditableElement>();
	static highlightOverlayElements = false;
	private static highlightedKey: string | null = null;

	static getItem(element: Element) {
		return EditableStore.byElement.get(element);
	}

	static getItemByKey(key: EditableElement['key']) {
		return EditableStore.byKey.get(key);
	}

	static getItemByEditConfig(collection: string, item: string | number, fields?: string[]) {
		return EditableStore.items.find((i) => {
			if (i.editConfig.collection !== collection) return false;
			if (String(i.editConfig.item) !== String(item)) return false;

			const itemFields = i.editConfig.fields ?? [];
			const targetFields = fields ?? [];

			if (itemFields.length !== targetFields.length) return false;

			return itemFields.every((f) => targetFields.includes(f));
		});
	}

	static getHoveredItems() {
		return EditableStore.items.filter((item) => item.hover);
	}

	static addItem(item: EditableElement) {
		EditableStore.items.push(item);
		EditableStore.byElement.set(item.element, item);
		EditableStore.byKey.set(item.key, item);
	}

	static activateItems(keys: EditableElement['key'][]) {
		keys.forEach((key) => EditableStore.byKey.get(key)?.activate());
	}

	static enableItems(selectedItems?: EditableElement[]) {
		const items = selectedItems ?? EditableStore.items;

		items.forEach((item) => {
			if (!item.disabled || EditableStore.getItem(item.element) !== item) return;
			item.disabled = false;
			item.rectObserver?.observe();
			item.overlayElement?.enable();
		});
	}

	static disableItems(selectedItems?: EditableElement[]) {
		const items = selectedItems ?? EditableStore.items.filter((item) => !item.disabled);

		items.forEach((item) => {
			item.disabled = true;
			item.hover = false;
			item.rectObserver?.unobserve();
			item.overlayElement?.disable();
		});

		return [...items];
	}

	static removeItems(selectedItems?: EditableElement[]) {
		const items = selectedItems ?? EditableStore.items;

		items.forEach((item) => {
			item.rectObserver?.unobserve();
			item.overlayElement?.remove();
			item.removeHoverListener();
			if (EditableStore.getItem(item.element) === item) EditableStore.byElement.delete(item.element);
			EditableStore.byKey.delete(item.key);
			if (EditableStore.marked.delete(item)) item.element.removeAttribute(FIELD_READY_ATTRIBUTE);
		});

		const removed = new Set(items);
		EditableStore.items = EditableStore.items.filter((item) => !removed.has(item));
	}

	static listenForPreviews(callback: PreviewListener['callback'], items?: EditableElement[]) {
		const listener: PreviewListener = { callback, items, active: new Map() };
		this.listeners.add(listener);

		return () => {
			this.listeners.delete(listener);
			this.clearPreviews(listener);
		};
	}

	static clearPreviews(only?: PreviewListener) {
		for (const listener of only ? [only] : this.listeners) {
			if (!listener.active.size) continue;
			listener.active.clear();
			listener.callback({});
		}
	}

	static stopPreviews() {
		this.clearPreviews();
		this.listeners.clear();
	}

	/** `skip` is the field being typed in on the site, whose text the preview would reset under the caret */
	static preview(data: PreviewData, skip: EditableElement | null = null) {
		const { collection, item, changes, parent } = data;
		const key = `${collection}:${item}`;
		let handled = false;

		for (const listener of this.listeners) {
			if (
				listener.items &&
				!listener.items.some(
					({ editConfig }) => editConfig.collection === collection && String(editConfig.item) === String(item),
				)
			)
				continue;

			if (Object.keys(changes).length) listener.active.set(key, parent ? { changes, parent } : { changes });
			else listener.active.delete(key);
			listener.callback(Object.fromEntries(listener.active));
			handled = true;
		}

		if (handled) return;

		EditableStore.items.forEach((element) => {
			if (element === skip) return;

			const { editConfig } = element;
			if (editConfig.collection !== collection || String(editConfig.item) !== String(item)) return;
			if (editConfig.fields?.length !== 1) return;

			element.preview(changes[editConfig.fields[0]!]);
		});
	}

	static clearPreview(collection: string, item: PrimaryKey | null) {
		const key = `${collection}:${item}`;

		for (const listener of this.listeners) {
			if (listener.active.delete(key)) listener.callback(Object.fromEntries(listener.active));
		}

		EditableStore.items.forEach((element) => {
			const { editConfig } = element;
			if (editConfig.collection === collection && String(editConfig.item) === String(item)) element.clearPreview();
		});
	}

	/** Marks the editable fields inside the selected block, or clears them with null */
	static markInSelection(row: HTMLElement | null) {
		const next = new Map<EditableElement, string>();

		const candidates = row ? [row, ...Array.from(row.querySelectorAll('[data-directus]'))] : [];

		candidates.forEach((element) => {
			if (!element.matches('[data-directus]')) return;

			const item = EditableStore.byElement.get(element);

			// Fields in nested rows (cards in a pricing block) belong to those rows, not this one
			if (!item?.isActive() || ListStore.rowElementFromTarget(element)?.row !== row) return;

			next.set(item, item.inline && item.getTextNode() ? 'text' : 'edit');
		});

		EditableStore.marked.forEach((item) => {
			if (!next.has(item)) item.element.removeAttribute(FIELD_READY_ATTRIBUTE);
		});

		next.forEach((value, item) => {
			if (item.element.getAttribute(FIELD_READY_ATTRIBUTE) !== value)
				item.element.setAttribute(FIELD_READY_ATTRIBUTE, value);
		});

		EditableStore.marked = new Set(next.keys());
	}

	/** Additive, since the editor answers each batch of newly registered elements separately */
	static setInline(keys: EditableElement['key'][]) {
		keys.forEach((key) => {
			const item = EditableStore.getItemByKey(key);
			if (item) item.inline = true;
		});
	}

	static refreshInRow() {
		EditableStore.items.forEach((item) => item.refreshInRow());
	}

	static removeDetached() {
		EditableStore.removeItems(
			EditableStore.items.filter((item) => !item.element.isConnected || !item.hasCurrentMarker()),
		);
	}

	static highlightItems(show: boolean) {
		if (this.highlightOverlayElements === show) return;

		this.highlightOverlayElements = show;

		EditableStore.items.forEach((item) => {
			item.overlayElement?.toggleHighlight(show);
		});
	}

	static highlightElement(
		identifier: { key: string } | { collection: string; item: string | number; fields?: string[] } | null,
	) {
		if (this.highlightedKey !== null) {
			EditableStore.getItemByKey(this.highlightedKey)?.overlayElement?.toggleHighlightActive(false);
		}

		if (identifier === null) {
			this.highlightedKey = null;
			return;
		}

		let element: EditableElement | undefined;

		if ('key' in identifier) {
			element = EditableStore.getItemByKey(identifier.key);
		} else {
			element = EditableStore.getItemByEditConfig(identifier.collection, identifier.item, identifier.fields);
		}

		if (element) {
			this.highlightedKey = element.key;
			element.overlayElement?.toggleHighlightActive(true);
		} else {
			this.highlightedKey = null;
		}
	}
}
