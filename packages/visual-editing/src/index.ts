import { BlockOverlay } from './lib/block-overlay.ts';
import { DirectusFrame } from './lib/directus-frame.ts';
import { DomObserver } from './lib/dom-observer.ts';
import { DraftRows } from './lib/draft-rows.ts';
import { EditableElement } from './lib/editable-element.ts';
import { EditableList } from './lib/editable-list.ts';
import { EditableStore } from './lib/editable-store.ts';
import { InlineEditor } from './lib/inline-editor.ts';
import { ListStore } from './lib/list-store.ts';
import { OverlayManager } from './lib/overlay-manager.ts';
import { PageManager } from './lib/page-manager.ts';
import { PresenceOverlay } from './lib/presence-overlay.ts';
import { RectTracker } from './lib/rect-tracker.ts';
import { ScrollMemory } from './lib/scroll-memory.ts';
import type { CheckFieldAccessData, EditableElementOptions, EditConfig, ListConfig } from './lib/types/index.ts';

export { withPreviews } from './lib/with-previews.ts';

export async function apply({
	directusUrl,
	elements = undefined,
	customClass = undefined,
	onSaved = undefined,
	onPreview,
}: {
	directusUrl: string;
	elements?: HTMLElement | HTMLElement[] | null;
} & EditableElementOptions): Promise<{ remove(): void; enable(): void; disable(): void } | undefined> {
	const directusFrame = new DirectusFrame();
	const connected = directusFrame.connect(directusUrl);
	if (!connected) return;

	const generation = interactionGeneration;
	const confirmed = await directusFrame.receiveConfirm();
	if (!confirmed || generation !== interactionGeneration) return;

	let url = window.location.href;

	PageManager.onNavigation((data) => {
		if (url !== data.url) EditableStore.clearPreviews();
		url = data.url;
		directusFrame.send('navigation', data);

		// The editor drops the old page's lists when it hears of the new page, which can be after the new
		// page's lists went out (client-side routing), so they go out again
		if (directusFrame.isBlocksEnabled()) {
			ListStore.forgetSnapshot();
			sendLists();
		}
	});

	OverlayManager.addStyles();

	const options = { customClass, onSaved };

	// Sites often call apply() on every render. Once the page-wide setup runs, the observer keeps it in sync.
	if (!elements && DomObserver.isActive()) return pageWideHandle;

	const scopedItems = registerElements(EditableElement.query(elements), options, !!elements);

	const stopPreview = onPreview && EditableStore.listenForPreviews(onPreview, elements ? scopedItems : undefined);

	if (elements) {
		return {
			remove() {
				stopPreview?.();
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

	// Page-wide calls also own the block lists and keep everything in sync with re-renders. Editors from
	// before block editing don't confirm it, and keep the classic overlays.
	const blocks = directusFrame.isBlocksEnabled();

	// Stamping a new draft block's id can turn its fields and nested lists into ones to register
	const resync = () => {
		// A list the site re-mounted would otherwise find its old key taken and register under a new one
		ListStore.removeDetached();
		syncLists(options);
		registerElements(EditableElement.query(undefined), options, false);
		BlockOverlay.removeDetached();
		PresenceOverlay.render();
		// The page changed, which can move what the overlays are drawn over
		RectTracker.check();
		sendLists();
	};

	if (blocks) {
		DraftRows.setListener(resync);
		syncLists(options);
		registerElements(EditableElement.query(undefined), options, false);
		// Presence can arrive with the editor's confirm, before there were lists to show it on
		PresenceOverlay.render();
		sendLists();

		startBlockInteraction = () => {
			BlockOverlay.start({
				onMove: (data) => directusFrame.send('moveRow', data),
				onSelect: (data) => directusFrame.send('selectRow', data),
				onRemove: (data) => directusFrame.send('removeRow', data),
				onDuplicate: (data) => directusFrame.send('duplicateRow', data),
				onAddToContext: (data) => directusFrame.send('rowToContext', data),
				onPaletteTarget: (data) => directusFrame.send('paletteTarget', data),
				onPaletteDrop: (data) => directusFrame.send('paletteDrop', data),
			});

			InlineEditor.start(
				(data) => directusFrame.send('inlineEdit', data),
				(data) => directusFrame.send('inlineInput', data),
			);

			ListStore.onRowClick((data) => {
				BlockOverlay.select(data, false);
				directusFrame.send('selectRow', data);
			});
		};

		interactionSuspended = false;
		startBlockInteraction();
	}

	ScrollMemory.start();

	DomObserver.start(() => {
		InlineEditor.removeDetached();
		EditableStore.removeDetached();
		ListStore.removeDetached();

		if (blocks) resync();
		else registerElements(EditableElement.query(undefined), options, false);
	});

	return pageWideHandle;
}

/** Starts block selection, dragging and inline editing; set once the editor confirms block editing */
let startBlockInteraction: (() => void) | null = null;
let interactionSuspended = false;
/** Bumped by remove(), so a disable() from before can't resume the editor set up after it */
let interactionGeneration = 0;

/**
 * While disabled, clicks reach the site again: links navigate and nothing gets selected or edited.
 * Returns whether this call suspended it, so a nested disable() doesn't resume it early.
 */
function suspendBlockInteraction() {
	if (interactionSuspended || !startBlockInteraction) return false;
	interactionSuspended = true;

	InlineEditor.commit();
	InlineEditor.stop();
	BlockOverlay.stop();
	ListStore.offRowClick();
	return true;
}

function resumeBlockInteraction() {
	if (!interactionSuspended) return;
	interactionSuspended = false;
	startBlockInteraction?.();
}

const pageWideHandle = {
	remove,
	enable() {
		EditableStore.enableItems();
		resumeBlockInteraction();
	},
	disable() {
		EditableStore.disableItems();
		suspendBlockInteraction();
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

/** Registers lists, then stamps new draft rows; a stamped block's own nested lists register on the next pass */
function syncLists(options: EditableElementOptions) {
	registerLists(options);

	for (let pass = 0; pass < 3 && DraftRows.stamp(); pass++) registerLists(options);
}

function sendLists() {
	const lists = ListStore.takeChangedSnapshot();
	if (lists) new DirectusFrame().send('lists', lists);
}

export function remove(): void {
	startBlockInteraction = null;
	interactionSuspended = false;
	interactionGeneration++;
	DomObserver.stop();
	ScrollMemory.stop();
	PageManager.stop();
	InlineEditor.stop();
	BlockOverlay.stop();
	PresenceOverlay.stop();
	DraftRows.setListener(null);
	DraftRows.clear();
	EditableStore.stopPreviews();
	EditableStore.removeItems();
	ListStore.removeItems();
	DirectusFrame.disconnect();
}

export function disable(): { enable(): void } {
	const items = EditableStore.disableItems();
	const suspended = suspendBlockInteraction();
	const generation = interactionGeneration;

	return {
		enable() {
			EditableStore.enableItems(items);
			if (suspended && generation === interactionGeneration) resumeBlockInteraction();
		},
	};
}

export function setAttr(editConfig: EditConfig): string {
	return EditableElement.objectToEditAttr(editConfig);
}

export function setListAttr(listConfig: ListConfig): string {
	return EditableList.objectToListAttr(listConfig);
}
