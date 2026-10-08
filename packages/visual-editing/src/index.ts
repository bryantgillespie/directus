import { BlockOverlay } from './lib/block-overlay.ts';
import { DirectusFrame } from './lib/directus-frame.ts';
import { DomObserver } from './lib/dom-observer.ts';
import { EditableElement } from './lib/editable-element.ts';
import { EditableList } from './lib/editable-list.ts';
import { EditableStore } from './lib/editable-store.ts';
import { InlineEditor } from './lib/inline-editor.ts';
import { ListStore } from './lib/list-store.ts';
import { OverlayManager } from './lib/overlay-manager.ts';
import { PageManager } from './lib/page-manager.ts';
import type { CheckFieldAccessData, EditableElementOptions, EditConfig, ListConfig } from './lib/types/index.ts';

export async function apply({
	directusUrl,
	elements = undefined,
	customClass = undefined,
	onSaved = undefined,
}: {
	directusUrl: string;
	elements?: HTMLElement | HTMLElement[] | null;
} & EditableElementOptions): Promise<{ remove(): void; enable(): void; disable(): void } | undefined> {
	const directusFrame = new DirectusFrame();
	const connected = directusFrame.connect(directusUrl);
	if (!connected) return;

	const confirmed = await directusFrame.receiveConfirm();
	if (!confirmed) return;

	PageManager.onNavigation((data) => directusFrame.send('navigation', data));
	OverlayManager.addStyles();

	const options = { customClass, onSaved };

	// Sites often call apply() on every render. Once the page-wide setup runs, the observer keeps it in sync.
	if (!elements && DomObserver.isActive()) return pageWideHandle;

	const scopedItems = registerElements(EditableElement.query(elements), options, !!elements);

	if (elements) {
		return {
			remove() {
				EditableStore.removeItems(scopedItems);
			},
			enable() {
				EditableStore.enableItems(scopedItems);
			},
			disable() {
				EditableStore.disableItems(scopedItems);
			},
		};
	}

	// Page-wide calls also own the block lists and keep everything in sync with re-renders
	registerLists(options);
	sendLists();

	BlockOverlay.start({
		onMove: (data) => directusFrame.send('moveRow', data),
		onSelect: (data) => directusFrame.send('selectRow', data),
		onRemove: (data) => directusFrame.send('removeRow', data),
		onDuplicate: (data) => directusFrame.send('duplicateRow', data),
		onPaletteTarget: (data) => directusFrame.send('paletteTarget', data),
	});

	InlineEditor.start((data) => directusFrame.send('inlineEdit', data));

	ListStore.onRowClick((data) => {
		BlockOverlay.select(data, false);
		directusFrame.send('selectRow', data);
	});

	DomObserver.start(() => {
		InlineEditor.removeDetached();
		EditableStore.removeDetached();
		ListStore.removeDetached();
		BlockOverlay.removeDetached();
		registerElements(EditableElement.query(undefined), options, false);
		registerLists(options);
		sendLists();
	});

	return pageWideHandle;
}

const pageWideHandle = {
	remove,
	enable() {
		EditableStore.enableItems();
	},
	disable() {
		EditableStore.disableItems();
	},
};

function registerElements(elements: HTMLElement[], options: EditableElementOptions, elementsSpecified: boolean) {
	const scopedItems: EditableElement[] = [];
	const itemsToCheck: CheckFieldAccessData[] = [];

	elements.forEach((element) => {
		const existingItem = EditableStore.getItem(element);
		const item = existingItem ?? new EditableElement(element);

		item.applyOptions(options, elementsSpecified);
		scopedItems.push(item);

		if (!existingItem) {
			EditableStore.addItem(item);

			itemsToCheck.push({
				key: item.key,
				collection: item.editConfig.collection,
				item: item.editConfig.item,
				fields: item.editConfig.fields ?? [],
			});
		}
	});

	if (itemsToCheck.length) new DirectusFrame().send('checkFieldAccess', itemsToCheck);

	return scopedItems;
}

function registerLists({ onSaved }: EditableElementOptions) {
	EditableList.query().forEach((element) => {
		if (ListStore.getItem(element)) return;

		const config = EditableList.listAttrToObject(element.dataset['directusList']!);
		const takenKeys = ListStore.getItems().map((item) => item.key);
		const list = new EditableList(element, EditableList.stableKey(config, takenKeys));
		if (!list.isValid()) return;

		list.onSaved = onSaved;
		ListStore.addItem(list);
	});
}

function sendLists() {
	const lists = ListStore.takeChangedSnapshot();
	if (lists) new DirectusFrame().send('lists', lists);
}

export function remove(): void {
	DomObserver.stop();
	PageManager.stop();
	InlineEditor.stop();
	BlockOverlay.stop();
	EditableStore.removeItems();
	ListStore.removeItems();
}

export function disable(): { enable(): void } {
	const items = EditableStore.disableItems();
	return {
		enable() {
			EditableStore.enableItems(items);
		},
	};
}

export function setAttr(editConfig: EditConfig): string {
	return EditableElement.objectToEditAttr(editConfig);
}

export function setListAttr(listConfig: ListConfig): string {
	return EditableList.objectToListAttr(listConfig);
}
