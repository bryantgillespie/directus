import { sameOrigin } from '@directus/utils/browser';
import { BlockOverlay } from './block-overlay.ts';
import { DraftRows } from './draft-rows.ts';
import type { EditableElement } from './editable-element.ts';
import { EditableStore } from './editable-store.ts';
import { InlineEditor } from './inline-editor.ts';
import { ListStore } from './list-store.ts';
import { PresenceOverlay } from './presence-overlay.ts';
import type {
	ConfirmData,
	DraftRowsData,
	HighlightElementData,
	ListCapabilitiesData,
	MoveRowData,
	PaletteDragData,
	PresenceMessage,
	PreviewData,
	ReceiveData,
	RowLabelsData,
	SavedData,
	SelectRowData,
	SendAction,
	VisualEditingMessages,
	VisualEditingTheme,
} from './types/index.ts';
import { UiScale } from './ui-scale.ts';

/**
 * *Singleton* class to handle communication with Directus in parent frame.
 */
export class DirectusFrame {
	private static SINGLETON: DirectusFrame | undefined;
	private static readonly ERROR_PARENT_NOT_FOUND = 'Error sending message to Directus in parent frame:';

	private origin: string | null = null;
	private confirmed = false;
	private aiEnabled = false;
	private blocksEnabled = false;
	private theme: VisualEditingTheme | null = null;
	private messages: VisualEditingMessages | null = null;
	/** Saves waiting on a drag or inline edit, the latest per list */
	private heldSaves = new Map<string, unknown>();
	private heldTimer: ReturnType<typeof setInterval> | null = null;
	private readonly onMessage = (event: MessageEvent) => this.receive(event);

	constructor() {
		if (DirectusFrame.SINGLETON) return DirectusFrame.SINGLETON;
		DirectusFrame.SINGLETON = this;

		window?.addEventListener('message', this.onMessage);
	}

	/** Stops listening to the editor. The next `apply()` connects again from scratch. */
	static disconnect() {
		const frame = DirectusFrame.SINGLETON;
		if (!frame) return;

		window?.removeEventListener('message', frame.onMessage);
		if (frame.heldTimer) clearInterval(frame.heldTimer);
		DirectusFrame.SINGLETON = undefined;
	}

	isAiEnabled() {
		return this.aiEnabled;
	}

	isBlocksEnabled() {
		return this.blocksEnabled;
	}

	getTheme() {
		return this.theme;
	}

	getMessages() {
		return this.messages;
	}

	send(action: SendAction, data?: unknown) {
		try {
			if (!this.origin) throw new Error();
			window.parent.postMessage({ action, data }, this.origin);
			return true;
		} catch (error) {
			// eslint-disable-next-line
			console.error(DirectusFrame.ERROR_PARENT_NOT_FOUND, error);
			return false;
		}
	}

	/** Tells the editor which page load this is; sites call apply() on every render, and each one connects */
	private static readonly PAGE_LOAD = crypto.randomUUID();

	connect(origin: string) {
		this.origin = origin;
		return this.send('connect', { pageLoad: DirectusFrame.PAGE_LOAD });
	}

	receive(event: MessageEvent) {
		if (!this.origin || !sameOrigin(event.origin, this.origin)) {
			return;
		}

		const { action, data }: ReceiveData = event.data;

		if (action === 'confirm') this.receiveConfirmAction(data);
		if (action === 'activateElements') this.receiveActivateElements(data);

		if (action === 'inlineElements') {
			EditableStore.setInline(Array.isArray(data) ? data : []);
			EditableStore.markInSelection(BlockOverlay.getSelectedRow());
		}

		if (action === 'showEditableElements') this.receiveShowEditableElements(data);
		if (action === 'saved') this.receiveSaved(data);
		if (action === 'highlightElement') this.receiveHighlightElement(data);

		if (action === 'selectRow') {
			// The editor echoes the selection back, e.g. after a collaborator's save re-renders the page
			if (!InlineEditor.isEditingIn(data as SelectRowData)) InlineEditor.commit();
			BlockOverlay.select(data as SelectRowData);
		}

		if (action === 'listCapabilities') {
			ListStore.setCapabilities(data as ListCapabilitiesData);
			BlockOverlay.refreshCapabilities();
			EditableStore.refreshInRow();
		}

		if (action === 'draftRows' && this.blocksEnabled) DraftRows.set(data as DraftRowsData);
		if (action === 'hoverRow') BlockOverlay.hover(data as SelectRowData);
		if (action === 'preview') EditableStore.preview(data as PreviewData, InlineEditor.editingItem);
		if (action === 'rowLabels') BlockOverlay.setLabels(data as RowLabelsData);
		if (action === 'rowOrder') BlockOverlay.applyOrder(data as MoveRowData);
		if (action === 'paletteDrag') BlockOverlay.paletteDrag(data as PaletteDragData);

		if (action === 'presence') {
			// Presence carries the editor's zoom, which every control drawn on the site undoes
			if (UiScale.set((data as PresenceMessage)?.scale)) {
				BlockOverlay.rescale();
				InlineEditor.rescale();
			}

			if (this.blocksEnabled) PresenceOverlay.set(data as PresenceMessage);
		}

		// The editor took focus (a click on its panels or Save), which the site can't tell from switching windows
		if (action === 'commitInlineEdit' && InlineEditor.active) {
			InlineEditor.commit();
			this.flushHeldSaves();
		}
	}

	receiveConfirm() {
		let attempts = 0;
		const maxAttempts = 10;
		const timeout = 100;

		return new Promise<boolean>((resolve) => {
			const checkConfirmed = () => {
				if (attempts >= maxAttempts) return resolve(false);
				attempts++;

				if (this.confirmed) resolve(true);
				else setTimeout(checkConfirmed, timeout);
			};

			checkConfirmed();
		});
	}

	private receiveConfirmAction(data: unknown) {
		const confirmData = data as ConfirmData;
		this.confirmed = true;
		this.aiEnabled = !!confirmData?.aiEnabled;
		this.blocksEnabled = !!confirmData?.blocks;
		this.theme = confirmData?.theme ?? null;
		this.messages = confirmData?.messages ?? null;
	}

	private receiveActivateElements(data: unknown) {
		const keys: EditableElement['key'][] = Array.isArray(data) ? data : [];
		EditableStore.activateItems(keys);
	}

	private receiveShowEditableElements(data: unknown) {
		const show = !!data;
		EditableStore.highlightItems(show);
	}

	private receiveSaved(data: unknown) {
		// A refresh mid-drag or mid-edit would pull the page out from under it, so it waits for either to end
		if (BlockOverlay.dragging || InlineEditor.active) {
			this.heldSaves.set((data as SavedData)?.key ?? '', data);
			this.heldTimer ??= setInterval(() => this.flushHeldSaves(), 200);
			return;
		}

		const { key = '', collection = '', item = null, payload = {} } = data as SavedData;

		this.heldSaves.delete(key);
		EditableStore.clearPreview(collection, item);

		const storeItem = EditableStore.getItemByKey(key) ?? ListStore.getItemByKey(key);

		if (storeItem && collection && typeof storeItem.onSaved === 'function') {
			storeItem.onSaved({ collection, item, payload });
			return;
		}

		window.location.reload();
	}

	private flushHeldSaves() {
		if (BlockOverlay.dragging || InlineEditor.active) return;

		if (this.heldTimer) clearInterval(this.heldTimer);
		this.heldTimer = null;

		const saves = [...this.heldSaves.values()];
		this.heldSaves.clear();
		saves.forEach((data) => this.receiveSaved(data));
	}

	private receiveHighlightElement(data: unknown) {
		if (!data || typeof data !== 'object') {
			EditableStore.highlightElement(null);
			return;
		}

		const { key, collection, item, fields } = data as HighlightElementData;

		if (key === null) {
			// Clear highlight (edit overlay closed or AI store emits null)
			EditableStore.highlightElement(null);
		} else if (collection && item !== undefined) {
			// Key absent, collection+item present: AI context panel hover
			// Looks up via getItemByEditConfig(). fields included for relational/multi-field items
			EditableStore.highlightElement(fields ? { collection, item, fields } : { collection, item });
		} else if (typeof key === 'string') {
			// Key of type string = UUID from editable-element.ts, looks up via getItemByKey()
			EditableStore.highlightElement({ key });
		}
	}
}
