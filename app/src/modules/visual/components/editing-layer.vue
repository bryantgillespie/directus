<script setup lang="ts">
import { useCollection } from '@directus/composables';
import { VERSION_KEY_DRAFT } from '@directus/constants';
import type { ContentVersion, DeepPartial, Field, PrimaryKey } from '@directus/types';
import { getEndpoint } from '@directus/utils';
import { sameOrigin } from '@directus/utils/browser';
import type {
	AddToContextData,
	CheckFieldAccessData,
	DraftRowsData,
	EditConfig,
	HighlightElementData,
	InlineEditData,
	InlineInputData,
	ListCapabilitiesData,
	ListData,
	MoveRowData,
	PaletteTargetData,
	PresenceData,
	PresenceMessage,
	PreviewData,
	RowLabelsData,
	RowRef,
	SavedData,
	SelectRowData,
	SendAction,
	VisualEditingTheme,
} from '@directus/visual-editing/types';
import { useEventListener } from '@vueuse/core';
import { debounce } from 'lodash-es';
import { computed, nextTick, onUnmounted, ref, shallowRef, toRaw, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { NavigationData, ReceiveData } from '../types';
import { useContextStaging } from '@/ai/composables/use-context-staging';
import { useAiStore } from '@/ai/stores/use-ai';
import { useAiContextStore } from '@/ai/stores/use-ai-context';
import { useAiToolsStore } from '@/ai/stores/use-ai-tools';
import api from '@/api';
import VButton from '@/components/v-button.vue';
import { useCollectionPermissions } from '@/composables/use-permissions';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useNotificationsStore } from '@/stores/notifications';
import { usePermissionsStore } from '@/stores/permissions';
import { useServerStore } from '@/stores/server';
import { useUserStore } from '@/stores/user';
import { getCollectionRoute, getItemRoute } from '@/utils/get-route';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import { PrivateViewHeaderBarActionButton } from '@/views/private';
import OverlayItem from '@/views/private/components/overlay-item.vue';

const {
	frameSrc,
	frameEl,
	showEditableElements,
	zoom,
	version,
	isBlockCollection = () => false,
	editInPanel = () => false,
	saveToVersion,
	jsonField = () => null,
	refreshSite = () => false,
} = defineProps<{
	frameSrc: string;
	frameEl?: HTMLIFrameElement;
	showEditableElements?: boolean;
	/** The frame's zoom, which presence tags undo to keep the editor's size */
	zoom?: number;
	version: Pick<ContentVersion, 'key' | 'name'> | null;
	/** Block items are saved into the page's version, so they stay editable on a draft without their own */
	isBlockCollection?: (collection: string) => boolean;
	/** Opens a block's fields in the editor's panel instead of the popover; returns whether it did */
	editInPanel?: (collection: string, item: PrimaryKey, fields?: string[]) => boolean;
	/** Saves into a version by merging with what it holds, so a save here can't drop the editor's block changes */
	saveToVersion?: (collection: string, item: PrimaryKey, edits: Record<string, any>) => Promise<boolean>;
	/** A field inside a JSON value, named by its path like `blocks.<id>.headline`, or null while it can't be found */
	jsonField?: (collection: string, item: PrimaryKey | null, path: string) => DeepPartial<Field> | null;
	/** Shows changes made elsewhere in place, through the page's blocks; returns false if the site can't */
	refreshSite?: () => boolean;
}>();

const emit = defineEmits<{
	/** The site loaded a page and registered its elements; it starts without anything sent to the one before */
	siteLoad: [];
	navigation: [data: NavigationData];
	lists: [data: ListData[]];
	selectRow: [data: SelectRowData];
	moveRow: [data: MoveRowData];
	removeRow: [data: RowRef];
	duplicateRow: [data: RowRef];
	/** The AI button on a block's toolbar */
	rowToContext: [data: RowRef];
	inlineEdit: [data: InlineEditData];
	inlineInput: [data: InlineInputData];
	paletteTarget: [data: PaletteTargetData];
	/** The site's answer to a palette drag's release: where the block lands, for the release's own position */
	paletteDrop: [data: PaletteTargetData];
	saved: [data: { collection: string; primaryKey: PrimaryKey }];
	switchVersion: [versionKey: ContentVersion['key'], onSwitched: () => void];
}>();

const { t } = useI18n();

const {
	collection,
	primaryKey,
	fields,
	mode,
	position,
	isNew,
	edits,
	saving,
	editOverlayActive,
	itemRoute,
	hidePopoverArrow,
	onClickEdit,
} = useItemWithEdits();

const {
	sendSaved,
	sendHighlightElement,
	sendSelectRow,
	sendHoverRow,
	sendPreview,
	sendRowLabels,
	sendRowOrder,
	sendPaletteDrag,
	sendListCapabilities,
	sendDraftRows,
	sendPresence,
	commitInlineEdit,
} = useWebsiteFrame({ onClickEdit });

defineExpose({
	commitInlineEdit,
	sendSaved,
	sendSelectRow,
	sendHoverRow,
	sendPreview,
	sendRowLabels,
	sendRowOrder,
	sendPaletteDrag,
	sendListCapabilities,
	sendDraftRows,
	sendPresence,
});

useVisualEditingAi({ sendSaved, sendHighlightElement, refreshSite: () => refreshSite() });

// Skips the empty preview that follows a save, so the site keeps showing the new value until it re-renders
function onPreview(changes: Record<string, any>) {
	if (saving.value || Object.keys(edits.value).length > 0) return;
	if (!collection.value || !primaryKey.value) return;

	sendPreview({ collection: collection.value, item: primaryKey.value, changes: JSON.parse(JSON.stringify(changes)) });
}

// Clear highlight when edit overlay closes
watch(editOverlayActive, (isActive) => {
	if (!isActive) {
		sendHighlightElement({ key: null });
	}
});

function useWebsiteFrame({ onClickEdit }: { onClickEdit: (data: unknown) => void }) {
	/** Measured once per palette drag; the frame doesn't move while dragging */
	let paletteFrameBox: { rect: DOMRect; scale: number } | null = null;

	const serverStore = useServerStore();
	const userStore = useUserStore();
	const permissionsStore = usePermissionsStore();
	const collectionsStore = useCollectionsStore();
	const fieldsStore = useFieldsStore();
	const contextStore = useAiContextStore();
	const { stageVisualElement } = useContextStaging();

	const {
		readAllowed: readVersionsAllowed,
		createAllowed: createVersionsAllowed,
		updateAllowed: updateVersionsAllowed,
	} = useCollectionPermissions('directus_versions');

	useEventListener('message', (event) => {
		// Same origin isn't enough: another tab or frame on the site could post too
		if (!sameOrigin(event.origin, frameSrc) || event.source !== frameEl?.contentWindow) {
			return;
		}

		const { action = null, data = null }: ReceiveData = event.data;

		if (action === 'connect') {
			// A new page starts without the state sent to the last one. Older sites don't say, so start over.
			const pageLoad = (data as { pageLoad?: string } | null)?.pageLoad ?? null;
			const newPage = !pageLoad || pageLoad !== sitePageLoad;

			if (newPage) {
				sentState.clear();
				inlineFields.clear();
				unresolvedJson.value = [];
			}

			sitePageLoad = pageLoad;

			sendConfirm();
			if (showEditableElements) sendShowEditableElements(true);
			contextStore.syncVisualElementContextUrl(frameSrc);
			sendState('presence', { scale: zoom ?? 1, blocks: lastPresence } satisfies PresenceMessage);
			if (newPage) siteLoading = true;
		}

		if (action === 'checkFieldAccess') receiveCheckFieldAccess(data);

		if (action === 'navigation') receiveNavigation(data);

		if (action === 'edit') onClickEdit(data);

		if (action === 'addToContext') receiveAddToContext(data);

		if (action === 'lists') {
			emit('lists', Array.isArray(data) ? (data as ListData[]) : []);

			// The new page's elements are registered by its first lists
			if (siteLoading) emit('siteLoad');
			siteLoading = false;
		}

		if (action === 'selectRow') emit('selectRow', data as SelectRowData);

		if (action === 'moveRow') emit('moveRow', data as MoveRowData);

		if (action === 'removeRow') emit('removeRow', data as RowRef);
		if (action === 'duplicateRow') emit('duplicateRow', data as RowRef);
		if (action === 'rowToContext') emit('rowToContext', data as RowRef);
		// Only fields this editor marked inline-editable, so a script on the site can't write other fields
		if (action === 'inlineEdit' && isInlineField(data)) emit('inlineEdit', data as InlineEditData);
		if (action === 'inlineInput' && isInlineField(data)) emit('inlineInput', data as InlineInputData);
		if (action === 'paletteTarget') emit('paletteTarget', data as PaletteTargetData);
		if (action === 'paletteDrop') emit('paletteDrop', data as PaletteTargetData);
	});

	// Focus moving from the site into the editor (its panels, Save) looks to the site like switching windows,
	// which keeps an inline edit open. A click or focus here ends it, so the text is saved, not left behind.
	useEventListener('pointerdown', () => commitInlineEdit(), { capture: true });

	useEventListener(
		'focusin',
		(event: FocusEvent) => {
			if (event.target !== frameEl) commitInlineEdit();
		},
		{ capture: true },
	);

	watch(
		() => showEditableElements,
		(newValue, oldValue) => {
			if (newValue !== oldValue) sendShowEditableElements(newValue);
		},
	);

	let lastPresence: PresenceData = {};

	watch(
		() => zoom,
		() => sendState('presence', { scale: zoom ?? 1, blocks: lastPresence } satisfies PresenceMessage),
	);

	/**
	 * The last message of each kind that replaces the site's state, so an unchanged one isn't sent and
	 * re-rendered again. The site keeps them across re-renders; a page load starts it over.
	 */
	const sentState = new Map<SendAction, string>();
	/** Fields marked inline-editable, by collection, item, and field */
	const inlineFields = new Set<string>();
	/** Fields in a JSON value the editor couldn't find yet, since the value loads after the site registers them */
	const unresolvedJson = shallowRef<CheckFieldAccessData[]>([]);

	watch(
		() => unresolvedJson.value.some(({ collection, item, fields }) => !!jsonField(collection, item, fields[0]!)),
		(found) => {
			if (found) receiveCheckFieldAccess(unresolvedJson.value);
		},
	);

	let sitePageLoad: string | null = null;
	let siteLoading = false;

	return {
		sendSaved,
		sendHighlightElement,
		sendSelectRow,
		sendHoverRow,
		sendPreview,
		sendRowLabels,
		sendRowOrder,
		sendPaletteDrag,
		sendListCapabilities,
		sendDraftRows,
		sendPresence,
		commitInlineEdit,
	};

	/** Ends an inline edit on the site, saving it; the site ignores it when nothing is being edited */
	function commitInlineEdit() {
		send('commitInlineEdit', null);
	}

	function receiveNavigation(data: unknown) {
		const { url, title } = data as NavigationData;
		if (url === undefined || title === undefined) return;

		emit('navigation', { url, title });
	}

	function receiveCheckFieldAccess(data: unknown) {
		const elements = data as CheckFieldAccessData[];
		const canEditVersions = readVersionsAllowed.value && (createVersionsAllowed.value || updateVersionsAllowed.value);

		// Elements checked again (re-registered after a re-render) only stay inline-editable if they still pass
		for (const { collection, item, fields } of elements) {
			if (fields.length === 1) inlineFields.delete(inlineFieldKey(collection, item, fields[0]));
		}

		if (version && !userStore.isAdmin && !canEditVersions) {
			send('activateElements', []);
			return;
		}

		const permitted = elements.filter((element) => hasAnyUpdatableField(element));

		send(
			'activateElements',
			permitted.map(({ key }) => key),
		);

		// Pages repeat the same few fields hundreds of times, and each store lookup scans every field
		const plainText = new Map<string, boolean>();

		const unresolved: CheckFieldAccessData[] = [];

		const inline = permitted.filter((element) => {
			const { collection, item, fields } = element;
			if (fields.length !== 1) return false;

			if (fields[0]!.includes('.')) {
				const field = jsonField(collection, item, fields[0]!);
				if (!field) unresolved.push(element);
				return !!field && isPlainText(field);
			}

			const cacheKey = `${collection}:${fields[0]}`;
			if (!plainText.has(cacheKey)) plainText.set(cacheKey, isPlainTextField(collection, fields[0]!));
			return plainText.get(cacheKey);
		});

		for (const { collection, item, fields } of inline) inlineFields.add(inlineFieldKey(collection, item, fields[0]!));

		const checked = new Set(elements.map(({ key }) => key));
		unresolvedJson.value = [...unresolvedJson.value.filter(({ key }) => !checked.has(key)), ...unresolved];

		send(
			'inlineElements',
			inline.map(({ key }) => key),
		);
	}

	function inlineFieldKey(collection: unknown, item: unknown, field: unknown) {
		return `${collection}:${item}:${field}`;
	}

	function isInlineField(data: unknown) {
		const { collection, item, field } = (data ?? {}) as Partial<InlineEditData>;
		return inlineFields.has(inlineFieldKey(collection, item, field));
	}

	/** Single text fields with a plain input can be edited in place on the site */
	function isPlainTextField(collection: string, fieldKey: string) {
		const field = fieldsStore.getField(collection, fieldKey);
		return !!field && isPlainText(field);
	}

	function isPlainText(field: DeepPartial<Field>) {
		if (field.schema?.is_primary_key || field.meta?.readonly) return false;
		if (!['string', 'text'].includes(field.type ?? '')) return false;

		return [null, undefined, 'input', 'input-multiline'].includes(field.meta?.interface);
	}

	function hasAnyUpdatableField({ collection, item, fields }: CheckFieldAccessData) {
		if (item == null || item === '') return false;

		const collectionInfo = collectionsStore.getCollection(collection);
		if (!collectionInfo) return false;

		if (version && !collectionInfo.meta?.versioning && !isBlockCollection(collection)) return false;

		if (userStore.isAdmin) return true;

		const permission = permissionsStore.getPermission(collection, 'update');
		if (!permission || permission.access === 'none') return false;

		if (fields.length && permission.fields && !permission.fields.includes('*')) {
			// A path into a JSON value, like `blocks.<id>.headline`, is allowed by its field
			if (!fields.some((field) => permission.fields!.includes(field.split('.')[0]!))) return false;
		}

		return true;
	}

	function send(action: SendAction, data: unknown) {
		frameEl?.contentWindow?.postMessage({ action, data }, frameSrc);
	}

	function sendState(action: SendAction, data: unknown) {
		const json = JSON.stringify(data);
		if (sentState.get(action) === json) return;
		sentState.set(action, json);
		send(action, JSON.parse(json));
	}

	function sendConfirm() {
		const aiEnabled = serverStore.info.ai_enabled && (serverStore.info.ai_providers?.length ?? 0) > 0;

		send('confirm', {
			aiEnabled,
			blocks: true,
			theme: getTheme(),
			messages: {
				edit: t('edit'),
				addToContext: t('add_to_ai_context'),
				dragBlock: t('visual_editor_drag_block'),
				duplicateBlock: t('duplicate'),
				deleteBlock: t('delete_label'),
			},
		});
	}

	function getTheme(): VisualEditingTheme {
		const style = getComputedStyle(document.documentElement);

		return {
			primaryColor: read('--theme--primary'),
			primaryAccentColor: read('--theme--primary-accent'),
			borderRadius: read('--theme--border-radius'),
			buttonSize: resolveButtonHeightFromDom(),
			focusRingWidth: read('--focus-ring-width'),
			focusRingOffset: read('--focus-ring-offset'),
		};

		function read(name: string) {
			return style.getPropertyValue(name).trim() || undefined;
		}

		function resolveButtonHeightFromDom() {
			const probe = document.createElement('div');
			probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;height:var(--button-height-xs);';
			document.body.append(probe);
			const size = getComputedStyle(probe).height || undefined;
			probe.remove();
			return size;
		}
	}

	function sendShowEditableElements(show: boolean) {
		send('showEditableElements', show);
	}

	function sendSaved(data: SavedData) {
		send('saved', data);
	}

	function sendHighlightElement(data: HighlightElementData) {
		send('highlightElement', data);
	}

	function sendListCapabilities(data: ListCapabilitiesData) {
		sendState('listCapabilities', data);
	}

	function sendDraftRows(data: DraftRowsData) {
		sendState('draftRows', data);
	}

	function sendPresence(data: PresenceData) {
		lastPresence = JSON.parse(JSON.stringify(data));
		sendState('presence', { scale: zoom ?? 1, blocks: lastPresence } satisfies PresenceMessage);
	}

	function sendRowLabels(data: RowLabelsData) {
		sendState('rowLabels', data);
	}

	function sendRowOrder(data: MoveRowData) {
		send('rowOrder', { key: data.key, rows: [...data.rows] });
	}

	/**
	 * Forwards a palette drag's pointer into the site's viewport, accounting for the frame's zoom. Returns
	 * whether the pointer is over the site. `drop` marks the release, which the site answers with `paletteDrop`.
	 */
	function sendPaletteDrag(pointer: { x: number; y: number; keys: string[]; drop?: boolean } | null) {
		if (!pointer || !frameEl) {
			paletteFrameBox = null;
			send('paletteDrag', null);
			return false;
		}

		if (!paletteFrameBox) {
			const rect = frameEl.getBoundingClientRect();
			paletteFrameBox = { rect, scale: rect.width / frameEl.offsetWidth || 1 };
		}

		const { rect, scale } = paletteFrameBox;

		const inside =
			pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;

		send(
			'paletteDrag',
			inside
				? {
						x: (pointer.x - rect.left) / scale,
						y: (pointer.y - rect.top) / scale,
						keys: [...pointer.keys],
						...(pointer.drop ? { drop: true } : {}),
					}
				: null,
		);

		return inside;
	}

	function sendPreview(data: PreviewData) {
		send('preview', data);
	}

	function sendHoverRow(data: SelectRowData) {
		send('hoverRow', data ? { key: data.key, row: data.row } : null);
	}

	function sendSelectRow(data: SelectRowData) {
		// Plain copy: reactive proxies can't be cloned by postMessage
		send('selectRow', data ? { key: data.key, row: data.row } : null);
	}

	function receiveAddToContext(data: unknown) {
		const { key, editConfig, rect } = data as AddToContextData;

		if (!key || !editConfig?.collection || editConfig.item == null) return;

		stageVisualElement({
			key,
			collection: editConfig.collection,
			item: editConfig.item,
			fields: editConfig.fields,
			rect,
		});
	}
}

function useVisualEditingAi({
	sendSaved,
	sendHighlightElement,
	refreshSite,
}: {
	sendSaved: (data: SavedData) => void;
	sendHighlightElement: (data: HighlightElementData) => void;
	refreshSite: () => boolean;
}) {
	const aiStore = useAiStore();
	const contextStore = useAiContextStore();
	const toolsStore = useAiToolsStore();

	// A site without blocks to refresh through reloads, once for a burst of the AI's changes
	const reloadSite = debounce(
		(collection: string) => sendSaved({ key: '', collection, item: null, payload: {} }),
		300,
	);

	// Any non-read mutation should trigger a preview refresh
	const unsubscribeItemsResult = toolsStore.onSystemToolResult((tool, input) => {
		if (tool !== 'items') return;
		if (input.action === 'read') return;
		if (refreshSite()) return;

		reloadSite(input.collection as string);
	});

	const unsubscribeHighlight = aiStore.onVisualElementHighlight((data) => {
		if (data === null) {
			sendHighlightElement({ key: null });
		} else {
			const payload: HighlightElementData = {
				collection: data.collection,
				item: data.item,
			};

			if (data.fields) {
				const rawFields = Array.from(toRaw(data.fields)).filter((field) => typeof field === 'string');

				if (rawFields.length > 0) {
					payload.fields = rawFields;
				}
			}

			sendHighlightElement(payload);
		}
	});

	onUnmounted(() => {
		reloadSite.cancel();
		unsubscribeItemsResult.off();
		unsubscribeHighlight.off();
		contextStore.clearVisualElementContext();
	});
}

function useItemWithEdits() {
	const edits = ref<Record<string, any>>({});
	const saving = ref(false);
	const editOverlayActive = ref(false);
	const hidePopoverArrow = ref(false);
	const msgKey = ref('');
	const collection = ref<EditConfig['collection']>('');
	const primaryKey = ref<PrimaryKey>('');
	const fields = ref<EditConfig['fields']>([]);
	const availableModes: EditConfig['mode'][] = ['drawer', 'modal', 'popover'];
	const mode = ref<EditConfig['mode']>('drawer');
	const position = ref<Pick<DOMRect, 'top' | 'left' | 'width' | 'height'>>({ top: 0, left: 0, width: 0, height: 0 });
	const isNew = computed(() => primaryKey.value === '+');
	const itemEndpoint = computed(getItemEndpoint);
	const itemRoute = computed(getContentRoute);
	const notificationsStore = useNotificationsStore();
	const { info: collectionInfo } = useCollection(collection);

	const editingLayerEl = useTemplateRef<HTMLElement>('editing-layer');

	watch([edits, saving], ([newEdits, isSaving]) => {
		const hasEdits = Object.keys(newEdits)?.length;
		if (!hasEdits || isSaving) return;

		save();
	});

	return {
		collection,
		primaryKey,
		fields,
		mode,
		position,
		isNew,
		edits,
		saving,
		editOverlayActive,
		itemRoute,
		hidePopoverArrow,
		onClickEdit,
	};

	function getItemEndpoint() {
		if (isNew.value || collectionInfo.value?.meta?.singleton) {
			return getEndpoint(collection.value);
		}

		return `${getEndpoint(collection.value)}/${encodeURIComponent(primaryKey.value as string)}`;
	}

	function getContentRoute() {
		if (isNew.value || collectionInfo.value?.meta?.singleton) {
			return getCollectionRoute(collection.value);
		}

		return getItemRoute(collection.value, primaryKey.value, version?.key);
	}

	function resetEdits() {
		edits.value = {};
	}

	async function fetchOrCreateVersionId(versionKey: ContentVersion['key']) {
		const {
			data: { data: existing },
		} = await api.get('/versions', {
			params: {
				filter: {
					collection: { _eq: collection.value },
					item: { _eq: String(primaryKey.value) },
					key: { _eq: versionKey },
				},
				limit: 1,
				fields: ['id'],
			},
		});

		if (existing.length) return existing[0].id;

		const {
			data: { data: created },
		} = await api.post('/versions', {
			key: versionKey,
			collection: collection.value,
			item: String(primaryKey.value),
		});

		return created.id;
	}

	async function save() {
		saving.value = true;

		try {
			let response;

			if (version && saveToVersion) {
				if (!(await saveToVersion(collection.value, primaryKey.value, edits.value))) return;

				emit('saved', { collection: collection.value, primaryKey: primaryKey.value });
				resetEdits();
				return;
			}

			if (version) {
				const versionId: PrimaryKey = await fetchOrCreateVersionId(version.key);
				response = await api.post(`/versions/${versionId}/save`, edits.value);
			} else if (isNew.value) {
				response = await api.post(itemEndpoint.value, edits.value);
				notify({ title: t('item_create_success', 1), icon: 'check' });
			} else {
				response = await api.patch(itemEndpoint.value, edits.value);
				notify({ title: t('item_update_success', 1), icon: 'check' });
			}

			const replaceEditsWithResponseData = (key: string) => (edits.value[key] = response.data.data[key]);
			Object.keys(edits.value).forEach(replaceEditsWithResponseData);

			sendSaved({
				key: msgKey.value,
				collection: collection.value,
				item: primaryKey.value,
				payload: JSON.parse(JSON.stringify(edits.value)),
			});

			emit('saved', { collection: collection.value, primaryKey: primaryKey.value });

			resetEdits();
		} catch (error) {
			unexpectedError(error);
		} finally {
			saving.value = false;
		}
	}

	function setEditConfigData(data: unknown, createNew = false) {
		const { key, editConfig, rect } = data as { key: string; editConfig: EditConfig; rect: DOMRect };

		if (!key || !editConfig?.collection || !editConfig.item || (!createNew && editConfig.item === '+')) {
			notificationsStore.add({
				title: t(`errors.ITEM_NOT_FOUND`),
				text: `${t('collection')}: ${JSON.stringify(editConfig.collection)}, ${t('primary_key')}: ${JSON.stringify(
					editConfig.item,
				)}`,
				type: 'error',
				dialog: true,
			});

			resetEditConfigData();
			return false;
		}

		msgKey.value = key;
		collection.value = editConfig.collection;
		primaryKey.value = editConfig.item;
		fields.value = editConfig.fields ?? [];
		mode.value = availableModes.includes(editConfig.mode) ? editConfig.mode : 'drawer';

		position.value = {
			top: rect.top ?? 0,
			left: rect.left ?? 0,
			width: rect.width ?? 0,
			height: rect.height ?? 0,
		};

		return true;
	}

	function resetEditConfigData() {
		collection.value = '';
		primaryKey.value = '';
		fields.value = [];
		mode.value = 'drawer';
		position.value = { top: 0, left: 0, width: 0, height: 0 };
	}

	async function onClickEdit(data: unknown) {
		const { editConfig } = (data ?? {}) as { editConfig?: EditConfig };
		if (
			editConfig?.collection &&
			editConfig.item != null &&
			editInPanel(editConfig.collection, editConfig.item, editConfig.fields ?? undefined)
		)
			return;

		const success = setEditConfigData(data);
		if (!success) return;
		await nextTick();

		// Blocks are only editable as part of the page's draft (through the panel), even ones with their own
		// versioning, so one publish covers the page
		if (version && (!collectionInfo.value?.meta?.versioning || isBlockCollection(collection.value))) {
			notificationsStore.add({ title: t('visual_editor_not_in_draft'), type: 'warning' });
			resetEditConfigData();
			return;
		}

		const switchToDraftVersion = version === null && !!collectionInfo.value?.meta?.versioning;
		hidePopoverArrow.value = switchToDraftVersion;

		if (switchToDraftVersion) {
			await new Promise<void>((resolve) => emit('switchVersion', VERSION_KEY_DRAFT, resolve));

			notificationsStore.add({
				title: t('editing_draft_version'),
				icon: 'edit',
			});
		}

		// `setFocusTemporarily()` makes sure that after clicking an edit button inside the iframe, the :focus moves to the Studio module, so the shortcuts work as expected.
		setFocusTemporarily();

		editOverlayActive.value = true;
	}

	async function setFocusTemporarily() {
		if (!editingLayerEl.value) return;

		editingLayerEl.value.setAttribute('tabindex', '0');
		editingLayerEl.value.focus();

		await nextTick();
		editingLayerEl.value.removeAttribute('tabindex');
	}
}
</script>

<template>
	<div ref="editing-layer" class="editing-layer" :class="{ editing: editOverlayActive }">
		<OverlayItem
			v-if="collection"
			v-model:active="editOverlayActive"
			:overlay="mode"
			:collection
			:primary-key
			:selected-fields="fields"
			:edits="edits"
			:version="version?.key"
			:popover-props="
				({ popoverWidth }) => ({
					...(position.width > popoverWidth ? { arrowPlacement: 'start' } : {}),
					showArrow: !hidePopoverArrow,
				})
			"
			apply-shortcut="meta+s"
			prevent-cancel-with-edits
			@input="(value: any) => (edits = value)"
			@preview="onPreview"
		>
			<template #popover-activator>
				<div
					class="popover-rect"
					:style="{
						inlineSize: `${position.width}px`,
						blockSize: `${position.height}px`,
						transform: `translate(${position.left}px,${position.top}px)`,
					}"
				></div>
			</template>

			<template #actions>
				<template v-if="primaryKey">
					<VButton
						v-if="mode === 'modal' || mode === 'popover'"
						:to="itemRoute"
						:active="false"
						:disabled="isNew"
						:x-small="mode === 'popover'"
						secondary
					>
						{{ t('navigate_to_item') }}
					</VButton>

					<PrivateViewHeaderBarActionButton
						v-else
						v-tooltip.bottom="t('navigate_to_item')"
						:to="itemRoute"
						:disabled="isNew"
						icon="launch"
						variant="ghost"
					/>
				</template>
			</template>
		</OverlayItem>
	</div>
</template>

<style scoped lang="scss">
.editing-layer {
	position: absolute;
	inset: 0;
	pointer-events: none;
	overflow: hidden;

	&.editing {
		pointer-events: all;
	}

	.popover-rect {
		pointer-events: none;
		position: absolute;
		inset-block-start: 0;
		inset-inline-start: 0;
	}
}
</style>
