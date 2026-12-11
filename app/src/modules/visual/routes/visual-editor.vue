<script setup lang="ts">
import { isPublishedVersionKey, VERSION_KEY_DRAFT, VERSION_KEY_PUBLISHED } from '@directus/constants';
import type { ContentVersion, PrimaryKey } from '@directus/types';
import { sameOrigin } from '@directus/utils/browser';
import type {
	InlineEditData,
	ListCapabilitiesData,
	ListData,
	MoveRowData,
	PaletteTargetData,
	RowLabelsData,
	RowRef,
	SelectRowData,
} from '@directus/visual-editing/types';
import { useHead } from '@unhead/vue';
import { useBreakpoints, useElementHover, useLocalStorage } from '@vueuse/core';
import { isNil, uniqBy } from 'lodash-es';
import { computed, type ComputedRef, onBeforeUnmount, provide, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import AiConversation from '@/ai/components/ai-conversation.vue';
import AiMagicButton from '@/ai/components/ai-magic-button.vue';
import { useAiStore } from '@/ai/stores/use-ai';
import { useAiContextStore } from '@/ai/stores/use-ai-context';
import TransitionExpand from '@/components/transition/expand.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VListItemContent from '@/components/v-list-item-content.vue';
import VListItem from '@/components/v-list-item.vue';
import VList from '@/components/v-list.vue';
import VMenu from '@/components/v-menu.vue';
import { useCollectionPermissions } from '@/composables/use-permissions';
import { BREAKPOINTS } from '@/constants';
import VersionChip from '@/modules/content/components/version-chip.vue';
import BlockCollab from '@/modules/visual/components/block-collab.vue';
import BlockFields from '@/modules/visual/components/block-fields.vue';
import BlockOutline from '@/modules/visual/components/block-outline.vue';
import BlockPalette from '@/modules/visual/components/block-palette.vue';
import BlockRemoveDialog from '@/modules/visual/components/block-remove-dialog.vue';
import EditingLayer from '@/modules/visual/components/editing-layer.vue';
import { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { type BlockRoomState, useBlockPresence } from '@/modules/visual/composables/use-block-presence';
import { BLOCK_TYPE_INFO } from '@/modules/visual/composables/use-block-type-info';
import { useVisualEditorUrls } from '@/modules/visual/composables/use-visual-editor-urls';
import type { NavigationData } from '@/modules/visual/types';
import { getUrlRoute } from '@/modules/visual/utils/get-url-route';
import { parseJsonFieldPath } from '@/modules/visual/utils/json-lists';
import { previewableChanges } from '@/modules/visual/utils/preview-changes';
import { analyzeTemplate, extractVersion, matchesTemplate, replaceVersion } from '@/modules/visual/utils/version-url';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useNotificationsStore } from '@/stores/notifications';
import { usePermissionsStore } from '@/stores/permissions';
import { useServerStore } from '@/stores/server';
import { getVersionDisplayName } from '@/utils/get-version-display-name';
import { unexpectedError } from '@/utils/unexpected-error';
import CollabIndicatorHeader from '@/views/private/components/collab/CollabIndicatorHeader.vue';
import LivePreviewHeaderButton from '@/views/private/components/live-preview-header-button.vue';
import LivePreview from '@/views/private/components/live-preview.vue';
import ModuleBar from '@/views/private/components/module-bar.vue';
import NotificationDialogs from '@/views/private/components/notification-dialogs.vue';
import NotificationsGroup from '@/views/private/components/notifications-group.vue';
import OverlayItem from '@/views/private/components/overlay-item.vue';
import PrivateViewDrawer from '@/views/private/private-view/components/private-view-drawer.vue';
import { SIDEBAR_DEFAULT_SIZE, SIDEBAR_MIN_SIZE } from '@/views/private/private-view/stores/sidebar';

const { dynamicUrl, invalidUrl } = defineProps<{
	dynamicUrl?: string;
	invalidUrl?: boolean;
}>();

const { t } = useI18n();
const router = useRouter();
const serverStore = useServerStore();
const collectionsStore = useCollectionsStore();
const fieldsStore = useFieldsStore();
const permissionsStore = usePermissionsStore();
const notificationsStore = useNotificationsStore();
const breakpoints = useBreakpoints(BREAKPOINTS);
const isMobile = breakpoints.smallerOrEqual('sm');

useHead({ title: t('visual_editor') });

const moduleBarOpen = ref(true);
const showEditableElements = ref(false);

type LeftTab = 'blocks' | 'outline' | 'ai';

const LEFT_PANEL_DEFAULT_WIDTH = 280;
const LEFT_PANEL_MIN_WIDTH = 220;
const LEFT_PANEL_MAX_WIDTH = 520;

const chosenLeftTab = ref<LeftTab | null>(null);
const hoveredTab = ref<LeftTab | null>(null);
const leftCollapsed = useLocalStorage('visual-editor-left-panel-collapsed', false);
const leftWidth = useLocalStorage('visual-editor-left-panel-width', LEFT_PANEL_DEFAULT_WIDTH);

const { sidebarSize, sidebarCollapsed, splitterCollapsed, mobileDrawerOpen, aiButtonHovering } = useAiSidebar(isMobile);

const teleportTarget = computed(() => (isMobile.value ? '#ve-sidebar-mobile-outlet' : '#ve-sidebar-desktop-outlet'));

const { dynamicDisplay, onNavigation } = usePageInfo();

const { urlTemplates, resolveUrls } = useVisualEditorUrls();

const { versions, selectedVersion, isVersionSelectable, onVersionSelect, onSwitchVersion } = useVersionSelection();

const urls = computed(() => resolveUrls(selectedVersion.value?.key));

const editingLayer = useTemplateRef<InstanceType<typeof EditingLayer>>('editing-layer');

const blocks = useBlockLists({
	version: selectedVersion,
	canUseDraft: isVersionSelectable,
	switchToDraft: () => new Promise<void>((resolve) => onSwitchVersion(VERSION_KEY_DRAFT, resolve)),
	onSaved: (list) =>
		editingLayer.value?.sendSaved({ key: list.key, collection: list.collection, item: list.item, payload: {} }),
});

provide(BLOCK_TYPE_INFO, blocks.getTypeInfo);

// Edits made against the draft that went away are dropped with the fields panel, which starts over
watch(blocks.draftGone, () => notificationsStore.add({ title: t('visual_editor_draft_gone'), icon: 'warning' }));

watch(blocks.refusedSaves, () =>
	notificationsStore.add({ title: t('visual_editor_draft_gone_save'), icon: 'warning' }),
);

watch(blocks.linkWithoutId, () =>
	notificationsStore.add({ title: t('visual_editor_link_without_id'), icon: 'warning' }),
);

const hasBlocks = computed(() => blocks.lists.value.length > 0);
const hasSidebar = computed(() => serverStore.info.ai_enabled || hasBlocks.value);

const leftTabs = computed(() => {
	const tabs: { value: LeftTab; icon: string; label: string }[] = [];

	if (hasBlocks.value) {
		tabs.push({ value: 'blocks', icon: 'add_box', label: t('visual_editor_blocks') });
		tabs.push({ value: 'outline', icon: 'account_tree', label: t('visual_editor_outline') });
	}

	if (serverStore.info.ai_enabled) tabs.push({ value: 'ai', icon: 'magic_button', label: t('ai_assistant') });

	return tabs;
});

const leftTab = computed(() => {
	const available = leftTabs.value.map((tab) => tab.value);
	if (chosenLeftTab.value && available.includes(chosenLeftTab.value)) return chosenLeftTab.value;
	return available[0] === 'blocks' ? 'outline' : (available[0] ?? null);
});

/** Captures the pointer so the drag keeps going over the site's frame */
function onLeftResizeStart(event: PointerEvent) {
	if (event.button !== 0) return;

	const handle = event.currentTarget as HTMLElement;
	const startX = event.clientX;
	const startWidth = leftWidth.value;
	handle.setPointerCapture(event.pointerId);

	const onMove = (moveEvent: PointerEvent) => {
		const width = startWidth + moveEvent.clientX - startX;
		leftWidth.value = Math.round(Math.min(LEFT_PANEL_MAX_WIDTH, Math.max(LEFT_PANEL_MIN_WIDTH, width)));
	};

	const onEnd = () => {
		handle.removeEventListener('pointermove', onMove);
		handle.removeEventListener('lostpointercapture', onEnd);
	};

	handle.addEventListener('pointermove', onMove);
	handle.addEventListener('lostpointercapture', onEnd);
}

function toggleLeftTab(tab: LeftTab) {
	if (!leftCollapsed.value && leftTab.value === tab) {
		leftCollapsed.value = true;
		return;
	}

	chosenLeftTab.value = tab;
	leftCollapsed.value = false;
}

const rootList = computed(() => blocks.lists.value.find((list) => !list.parent) ?? null);

const selectedList = computed(() => {
	const selected = blocks.selected.value;
	return selected ? (blocks.lists.value.find((list) => list.key === selected.key) ?? null) : null;
});

// Joined first so the array only changes when the fields do, not on every lists message
const pageListFieldsKey = computed(() => {
	const root = rootList.value;
	if (!root) return '';

	return blocks.lists.value
		.filter((list) => list.collection === root.collection && list.item === root.item)
		.map((list) => list.field)
		.join(',');
});

const pageListFields = computed(() => (pageListFieldsKey.value ? pageListFieldsKey.value.split(',') : []));

/** What the fields panel edits: the selected block, or the page when nothing is selected */
const fieldsTarget = computed(() => {
	const selected = blocks.selected.value;
	const list = selectedList.value;

	if (selected && list) {
		const info = blocks.rowInfo.value[`${list.key}:${selected.row}`];
		if (!info) return null;

		const parentList = list.parent && blocks.lists.value.find((candidate) => candidate.key === list.parent!.key);
		const parentTitle = parentList ? blocks.rowInfo.value[`${parentList.key}:${list.parent!.row}`]?.label : null;
		const json = blocks.getJsonType(info.collection);

		return {
			collection: info.collection,
			primaryKey: info.item,
			// A block inside a JSON field: its form comes from its type, and its changes show on the site by path
			json: json ? { fields: json.fields, icon: json.icon, list } : null,
			title: info.label,
			parentTitle: parentTitle ?? dynamicDisplay.value ?? collectionsStore.getCollection(list.collection)?.name,
			// Lists of blocks inside this one are edited in the outline
			hiddenFields: blocks.getListFields(info.collection),
			read: () => blocks.readRow(list, selected.row),
			save: (edits: Record<string, any>) => blocks.updateRow(list, selected.row, edits),
			back: () => (parentList ? onSelectRow(parentList, list.parent!.row) : clearSelection()),
		};
	}

	const root = rootList.value;
	if (!root) return null;

	return {
		collection: root.collection,
		primaryKey: root.item,
		title: dynamicDisplay.value ?? collectionsStore.getCollection(root.collection)?.name ?? root.collection,
		parentTitle: null,
		// The outline already covers the page's block lists
		hiddenFields: pageListFields.value,
		json: null,
		read: () => blocks.readItem(root),
		save: (edits: Record<string, any>) => blocks.updateItem(root, edits),
		back: () => {},
	};
});

const aiContextStore = useAiContextStore();

aiContextStore.visualEditorContext = async () => {
	const root = rootList.value;
	const version = selectedVersion.value?.key ?? null;

	// Without the site's blocks the page is unknown, but the server still has to know a draft is showing
	if (!root) return version ? { page: null, version, selected: null } : null;

	const target = blocks.selected.value ? fieldsTarget.value : null;

	return {
		page: {
			collection: root.collection,
			item: root.item,
			title: dynamicDisplay.value,
			version: selectedVersion.value?.key ?? null,
		},
		selected: target && {
			collection: target.collection,
			item: target.primaryKey,
			label: target.title,
			values: await target.read().catch(() => null),
		},
	};
};

onBeforeUnmount(() => (aiContextStore.visualEditorContext = null));

const panelItem = computed(() =>
	fieldsTarget.value ? `${fieldsTarget.value.collection}:${fieldsTarget.value.primaryKey}` : null,
);

const remoteSaves = ref(0);

const presence = useBlockPresence({
	blocks,
	panelItem,
	sendPresence: (data) => editingLayer.value?.sendPresence(data),
	sendPreview,
	refreshCanvas: () => {
		const root = rootList.value;
		if (root)
			editingLayer.value?.sendSaved({ key: root.key, collection: root.collection, item: root.item, payload: {} });
		blocks.refreshAll();
		remoteSaves.value++;
	},
});

/** The page's draft, if it has one. Its blocks are edited apart from their published rooms. */
const pageVersionId = ref<PrimaryKey | null>(null);
/** The page's draft while the published page is open, so the editor can see who's in it */
const draftVersionId = ref<PrimaryKey | null>(null);

watch(
	[rootList, selectedVersion, blocks.saving, remoteSaves],
	async ([root, version], _, onCleanup) => {
		// A lookup that resolves after the page or version changed again is dropped
		let stale = false;
		onCleanup(() => (stale = true));

		const pageVersion = root && version ? await getPageVersionId(root, version.key) : null;
		if (stale) return;
		pageVersionId.value = pageVersion;

		const draftVersion =
			root && !version
				? ((await blocks.getVersionId(root.collection, root.item, VERSION_KEY_DRAFT, false)) ?? null)
				: null;

		if (stale) return;
		draftVersionId.value = draftVersion;
	},
	{ immediate: true },
);

/**
 * The draft block edits land in, for their typing to share its room: the open draft, or on a published view
 * whose edits go to the draft, that draft. Published edits stay in the published rooms.
 */
const blockScope = computed(() => {
	if (pageVersionId.value) return pageVersionId.value;
	const root = rootList.value;
	return root && blocks.savesToDraft(root) ? draftVersionId.value : null;
});

/** A published view whose first edit creates the draft has no room yet that matches where typing would land */
const blockRoomsOff = computed(() => {
	const root = rootList.value;
	return !!root && !pageVersionId.value && !draftVersionId.value && blocks.savesToDraft(root);
});

/**
 * An open draft that doesn't exist yet is created, so its typing has a room apart from the published page's
 * from the start. Two editors can race to create it, so a failed create looks again.
 */
async function getPageVersionId(root: { collection: string; item: PrimaryKey }, key: string) {
	try {
		return (await blocks.getVersionId(root.collection, root.item, key, key === VERSION_KEY_DRAFT)) ?? null;
	} catch {
		return (await blocks.getVersionId(root.collection, root.item, key, false).catch(() => null)) ?? null;
	}
}

/** The page in the mode not open here: published while in a draft, the draft (if any) while published */
const otherPageRoom = computed(() => {
	const root = rootList.value;
	if (!root) return null;
	if (pageVersionId.value) return { collection: root.collection, item: root.item, version: null, published: true };
	if (draftVersionId.value)
		return { collection: root.collection, item: root.item, version: draftVersionId.value, published: false };
	return null;
});

const pageState = ref<BlockRoomState | null>(null);
const otherPageState = ref<BlockRoomState | null>(null);

/** Everyone on the page in either mode. Both page rooms have everyone, since each editor joins both. */
const headerUsers = computed(() =>
	uniqBy(
		[...presence.users.value, ...(pageState.value?.users ?? []), ...(otherPageState.value?.users ?? [])],
		'connection',
	),
);

/**
 * Someone in the other mode's page room but none of our block rooms is in the other mode. Editors here join
 * both page rooms, but block rooms only for their own mode; the content module joins just its own page room.
 */
const headerStatuses = computed(() => {
	if (!otherPageRoom.value || !presence.rooms.value.length) return {};

	const status = otherPageRoom.value.published ? t('collab_viewing_published') : t('collab_viewing_draft');
	const here = new Set(presence.users.value.map((user) => user.connection));

	return Object.fromEntries(
		(otherPageState.value?.users ?? [])
			.filter((user) => !here.has(user.connection))
			.map((user) => [user.connection, status]),
	);
});

/** A published save changes what a draft shows, since the draft is built on it. Not the other way round. */
function onOtherPageSaved() {
	if (otherPageRoom.value?.published) presence.onSaved();
}

function onFieldsPreview(changes: Record<string, any>) {
	const target = fieldsTarget.value;
	if (!target) return;

	if (target.json) {
		const { list, fields } = target.json;
		const prefix = `${list.field}.${target.primaryKey}.`;

		const shown = Object.entries(changes).filter(([key, value]) => {
			const field = fields.find((candidate) => candidate.field === key);
			const plain = value === null || ['string', 'number', 'boolean'].includes(typeof value);
			return plain && field && !field.meta?.hidden;
		});

		editingLayer.value?.sendPreview({
			collection: list.collection,
			item: list.item,
			changes: Object.fromEntries(shown.map(([key, value]) => [`${prefix}${key}`, value])),
		});

		return;
	}

	sendPreview({ collection: target.collection, item: target.primaryKey, changes });
}

/** Unsaved changes shown on the site, cut down to what it may see (see previewableChanges) */
function sendPreview({
	collection,
	item,
	changes,
}: {
	collection: string;
	item: PrimaryKey;
	changes: Record<string, any>;
}) {
	editingLayer.value?.sendPreview({
		collection,
		item,
		changes: previewableChanges(changes, (field) => fieldsStore.getField(collection, field)),
	});
}

function clearSelection() {
	blocks.selected.value = null;
	editingLayer.value?.sendSelectRow(null);
}

const creating = ref<{ list: ListData; collection: string; index: number } | null>(null);

const creatingActive = computed({
	get: () => creating.value !== null,
	set: (active) => {
		if (!active) creating.value = null;
	},
});

const paletteDrag = ref<{ label: string; x: number; y: number } | null>(null);
let paletteTarget: PaletteTargetData = null;

/** Sites from before the release got its own answer only report the spot as it changes */
const PALETTE_DROP_TIMEOUT = 300;
let paletteDropWaiter: ((target: PaletteTargetData) => void) | null = null;

function onPaletteTarget(target: PaletteTargetData) {
	paletteTarget = target;
}

function onPaletteDrop(target: PaletteTargetData) {
	paletteDropWaiter?.(target);
}

function waitForPaletteDrop() {
	return new Promise<PaletteTargetData>((resolve) => {
		const timeout = setTimeout(() => done(paletteTarget), PALETTE_DROP_TIMEOUT);

		const done = (target: PaletteTargetData) => {
			clearTimeout(timeout);
			paletteDropWaiter = null;
			resolve(target);
		};

		paletteDropWaiter = done;
	});
}

function onPaletteDragStart(collection: string, event: PointerEvent) {
	const keys = blocks.lists.value
		.filter((list) => blocks.getCreatableCollections(list).includes(collection))
		.map((list) => list.key);

	paletteTarget = null;
	paletteDrag.value = { label: blocks.getTypeInfo(collection)?.name ?? collection, x: 0, y: 0 };

	let latest: { x: number; y: number } | null = null;
	let frame: number | null = null;

	// One ghost update and one message per frame, however fast the pointer reports
	const flush = () => {
		frame = null;
		if (!latest || !paletteDrag.value) return;

		paletteDrag.value = { ...paletteDrag.value, ...latest };
		// Off the site there's nowhere to drop, whatever the site last reported
		if (!editingLayer.value?.sendPaletteDrag({ ...latest, keys })) paletteTarget = null;
	};

	const onMove = (moveEvent: PointerEvent) => {
		latest = { x: moveEvent.clientX, y: moveEvent.clientY };
		frame ??= requestAnimationFrame(flush);
	};

	const onKeyDown = (keyEvent: KeyboardEvent) => {
		if (keyEvent.key === 'Escape') finish(false);
	};

	const onCancel = () => finish(false);

	const finish = async (commit: boolean) => {
		if (frame !== null) cancelAnimationFrame(frame);
		frame = null;

		window.removeEventListener('pointermove', onMove);
		window.removeEventListener('pointerup', onUp);
		window.removeEventListener('pointercancel', onCancel);
		window.removeEventListener('keydown', onKeyDown);
		cancelPaletteDrag = null;
		paletteDrag.value = null;

		// The spot the site last reported is for an earlier position, so the release asks for its own
		const overSite = commit && !!latest && !!editingLayer.value?.sendPaletteDrag({ ...latest, keys, drop: true });
		const target = overSite ? await waitForPaletteDrop() : null;
		editingLayer.value?.sendPaletteDrag(null);

		const list = target && blocks.lists.value.find((candidate) => candidate.key === target.key);
		if (target && list) dropNewBlock(list, collection, target.index);
	};

	const onUp = () => finish(true);

	window.addEventListener('pointermove', onMove);
	window.addEventListener('pointerup', onUp);
	window.addEventListener('pointercancel', onCancel);
	window.addEventListener('keydown', onKeyDown);
	cancelPaletteDrag = onCancel;
	onMove(event);
}

let cancelPaletteDrag: (() => void) | null = null;

onBeforeUnmount(() => cancelPaletteDrag?.());

const AUTO_SPECIALS = new Set(['uuid', 'date-created', 'user-created', 'date-updated', 'user-updated']);

/** Like Puck, a dropped block appears right away, unless it has required fields to fill in first */
function dropNewBlock(list: ListData, collection: string, index: number) {
	const values = blocks.getStarterValues(collection);
	// Set by the insert itself
	const setByInsert = new Set(blocks.getInsertFields(list));

	const needsInput = fieldsStore.getFieldsForCollection(collection).some((field) => {
		if (field.schema?.is_primary_key || setByInsert.has(field.field) || values[field.field] !== undefined) return false;
		if (field.schema?.default_value != null || field.meta?.special?.some((special) => AUTO_SPECIALS.has(special)))
			return false;

		// A NOT NULL column without a default fails the insert just like a required field
		return field.meta?.required || (field.schema && !field.schema.is_nullable);
	});

	if (needsInput) creating.value = { list, collection, index };
	else blocks.insert(list, collection, values, index);
}

/** Clicking a block type adds it after the selected block in that list, or at the end */
function onAdd(list: ListData, collection: string) {
	const selected = blocks.selected.value;
	const selectedIndex = selected?.key === list.key ? list.rows.indexOf(selected.row) : -1;
	dropNewBlock(list, collection, selectedIndex === -1 ? list.rows.length : selectedIndex + 1);
}

function onCreated(edits: Record<string, any>) {
	if (!creating.value) return;

	const { list, collection, index } = creating.value;
	blocks.insert(list, collection, edits, index);
	creating.value = null;
}

function onSiteLists(lists: ListData[]) {
	blocks.siteLists.value = lists;

	const pending = blocks.pendingSelect.value;
	const pendingList = pending && lists.find((list) => list.key === pending.key);

	if (pending && pendingList && pendingList.rows.length === pending.count) {
		blocks.pendingSelect.value = null;
		onSelectRow(pendingList, pendingList.rows[pending.index]!);
		return;
	}

	// The site drops its row highlight when a re-render replaces the row element
	const selected = blocks.selected.value;
	const stillPresent = selected && lists.some((list) => list.key === selected.key && list.rows.includes(selected.row));
	if (selected && !stillPresent) blocks.selected.value = null;
	if (stillPresent) editingLayer.value?.sendSelectRow(selected);
}

function onSiteSelectRow(data: SelectRowData) {
	blocks.selected.value = data;
}

// Unchanged ones aren't sent again (see the editing layer); a reloaded site gets them with its first lists
watch([blocks.siteLists, blocks.rowInfo, isMobile, blocks.draftRows], ([, info]) => {
	const labels: RowLabelsData = {};

	for (const list of blocks.lists.value) {
		labels[list.key] = Object.fromEntries(list.rows.map((row) => [row, info[`${list.key}:${row}`]?.label ?? '']));
	}

	editingLayer.value?.sendRowLabels(labels);
	editingLayer.value?.sendListCapabilities(getListCapabilities());
	editingLayer.value?.sendDraftRows(blocks.draftRows.value);
});

/**
 * What the user may do in each list; lists left out (unsupported ones) get no block controls on the site.
 * The mobile layout has no panels to edit a block in, so it gets none.
 */
function getListCapabilities() {
	const capabilities: ListCapabilitiesData = {};
	if (isMobile.value) return capabilities;

	for (const list of blocks.lists.value) {
		// Lists the site reports outside the page get no block controls
		if (!blocks.isOnPage(list)) continue;

		const { rowCollection, type } = blocks.getSchema(list)!;

		capabilities[list.key] = {
			move: permissionsStore.hasPermission(rowCollection, 'update'),
			duplicate: blocks.getCreatableCollections(list).length > 0,
			// Removing a block from a JSON field is an update of the item holding it
			remove: permissionsStore.hasPermission(rowCollection, type === 'json' ? 'update' : 'delete'),
		};
	}

	return capabilities;
}

function onSiteMoveRow({ key, rows }: MoveRowData) {
	const list = blocks.lists.value.find((candidate) => candidate.key === key);
	if (!list) return;

	// A move from a stale view of the list would drop or repeat rows, so the site is put back instead
	const same = rows.length === list.rows.length && rows.every((row) => list.rows.includes(row));
	if (same) reorder(list, rows);
	else editingLayer.value?.sendRowOrder({ key: list.key, rows: [...list.rows] });
}

function onOutlineReorder(list: ListData, rows: string[]) {
	editingLayer.value?.sendRowOrder({ key: list.key, rows });
	reorder(list, rows);
}

async function reorder(list: ListData, rows: string[]) {
	const previous = [...list.rows];
	const saved = await blocks.reorder(list, rows);

	// Puts the site back right away instead of waiting for its fallback timeout
	if (!saved) editingLayer.value?.sendRowOrder({ key: list.key, rows: previous });
}

const removing = ref<{ list: ListData; row: string } | null>(null);

const removeDialogActive = computed({
	get: () => removing.value !== null,
	set: (active) => {
		if (!active) removing.value = null;
	},
});

const removingLabel = computed(() => {
	if (!removing.value) return null;
	return blocks.rowInfo.value[`${removing.value.list.key}:${removing.value.row}`]?.label ?? null;
});

function onRemoveRequest(list: ListData, row: string) {
	removing.value = { list, row };
}

function onSiteDuplicateRow({ key, row }: RowRef) {
	const list = blocks.lists.value.find((candidate) => candidate.key === key);
	if (list) blocks.duplicate(list, row);
}

/** Text edited in place on the site: saved through its block when it has one, so drafts nest correctly */
function onSiteInlineEdit({ key, collection, item, field, value, previous }: InlineEditData) {
	const refuse = () => {
		editingLayer.value?.sendSaved({ key, collection, item, payload: {} });
		return false;
	};

	// Saves go wherever the editor points when they run, so an edit made on one page or version isn't saved to
	// another the editor switched to while the stored value was being read
	const destination = () => `${rootList.value?.collection}:${rootList.value?.item}:${selectedVersion.value?.key}`;
	const editedOn = destination();

	// The site shows a rendered value. When it differs from what's stored (truncated, formatted, translated),
	// saving the edited text would overwrite the real value.
	const saveIfStored = (read: Promise<Record<string, any>>, save: () => Promise<unknown>) =>
		read.then(
			(stored) => {
				if (destination() !== editedOn) return refuse();
				// Site libraries from before `previous` leave it out
				if (previous === undefined || String(stored[field] ?? '').trim() === previous.trim()) return save();
				notificationsStore.add({ title: t('visual_editor_inline_mismatch'), icon: 'warning' });
				return refuse();
			},
			(error) => {
				unexpectedError(error);
				return refuse();
			},
		);

	// A field of a block inside a JSON field, named by its path from the page, e.g. `blocks.<id>.headline`
	const path = parseJsonFieldPath(field);

	const jsonList =
		path &&
		blocks.lists.value.find(
			(list) =>
				blocks.isJsonList(list) &&
				list.collection === collection &&
				String(list.item) === String(item) &&
				list.field === path.list &&
				list.rows.includes(path.row) &&
				blocks.isOnPage(list),
		);

	if (path && jsonList) {
		return saveIfStored(
			blocks.readRow(jsonList, path.row).then((entry) => ({ [field]: entry[path.field] })),
			() => blocks.updateRow(jsonList, path.row, { [path.field]: value }),
		);
	}

	for (const list of blocks.lists.value) {
		if (!blocks.isOnPage(list)) continue;

		const row = list.rows.find((candidate) => {
			const info = blocks.rowInfo.value[`${list.key}:${candidate}`];
			return info?.collection === collection && String(info.item) === String(item);
		});

		if (row) return saveIfStored(blocks.readRow(list, row), () => blocks.updateRow(list, row, { [field]: value }));
	}

	// A block not found yet (labels still loading) would otherwise be written live, around the draft
	if (blocks.isBlockCollection(collection)) return refuse();

	// Only the page itself saves straight from the site; anything else it names is edited through its edit button
	if (!blocks.isPageItem(collection, item)) {
		notificationsStore.add({ title: t('visual_editor_inline_off_page'), icon: 'warning' });
		return refuse();
	}

	const target = { key, collection, item };
	return saveIfStored(blocks.readItem(target), () => blocks.updateItem(target, { [field]: value }));
}

/** A block's fields on a versioned page are edited in the panel, which reads and saves them through the draft */
function editInPanel(collection: string, item: PrimaryKey, fields: string[] = []) {
	// A block inside a JSON field is named by a path from the page, like `blocks.<id>.image`
	const path = fields.length ? parseJsonFieldPath(fields[0]!) : null;

	if (path) {
		const list = blocks.lists.value.find(
			(candidate) =>
				blocks.isJsonList(candidate) &&
				candidate.collection === collection &&
				String(candidate.item) === String(item) &&
				candidate.field === path.list &&
				candidate.rows.includes(path.row),
		);

		if (list) {
			onSelectRow(list, path.row);
			sidebarCollapsed.value = false;
			return true;
		}
	}

	for (const list of blocks.lists.value) {
		const row = list.rows.find((candidate) => {
			const info = blocks.rowInfo.value[`${list.key}:${candidate}`];
			return info?.collection === collection && String(info.item) === String(item);
		});

		if (!row || !blocks.savesToDraft(list)) continue;

		onSelectRow(list, row);
		sidebarCollapsed.value = false;
		return true;
	}

	return false;
}

function onSiteRemoveRow({ key, row }: RowRef) {
	const list = blocks.lists.value.find((candidate) => candidate.key === key);
	if (list) onRemoveRequest(list, row);
}

function confirmRemove() {
	if (!removing.value) return;
	blocks.remove(removing.value.list, removing.value.row);
	removing.value = null;
}

function onOutlineHover(list: ListData | null, row: string | null) {
	editingLayer.value?.sendHoverRow(list && row ? { key: list.key, row } : null);
}

function resetBlocks() {
	cancelPaletteDrag?.();
	blocks.siteLists.value = [];
	blocks.selected.value = null;
	blocks.pendingSelect.value = null;
	creating.value = null;
	removing.value = null;
}

function getPath(url: string) {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

function onSelectRow(list: ListData, row: string) {
	blocks.selected.value = { key: list.key, row };
	editingLayer.value?.sendSelectRow(blocks.selected.value);
}

function usePageInfo() {
	const dynamicDisplay = ref<string>();
	let lastPath: string | null = null;

	return { dynamicDisplay, onNavigation };

	function onNavigation(data: NavigationData) {
		dynamicDisplay.value = data.title;

		// Another page in the frame: what's on screen belongs to the old one until the new one reports in
		if (lastPath !== null && getPath(data.url) !== lastPath) resetBlocks();
		lastPath = getPath(data.url);

		router.replace(getUrlRoute(data.url));
	}
}

function onSelectUrl(newUrl: string, oldUrl: string) {
	const differentOrigin = newUrl !== oldUrl && !sameOrigin(newUrl, oldUrl);

	dynamicDisplay.value = undefined;

	if (invalidUrl) {
		router.push(getUrlRoute(newUrl));
	} else if (differentOrigin) {
		window.location.assign(router.resolve(getUrlRoute(newUrl)).href);
	} else {
		router.replace(getUrlRoute(newUrl));
	}
}

function useAiSidebar(isMobile: ComputedRef<boolean>) {
	const aiStore = useAiStore();
	const storedSize = ref(SIDEBAR_DEFAULT_SIZE);
	const enforceDefault = ref(false);

	const sidebarSize = computed({
		get() {
			// Enforce default size when the AI sidebar is below the minimum size
			if (enforceDefault.value && storedSize.value <= SIDEBAR_MIN_SIZE) {
				return SIDEBAR_DEFAULT_SIZE;
			}

			return storedSize.value;
		},
		set(val: number) {
			// Remove default size enforcement once the sidebar is larger than the minimum size
			if (enforceDefault.value && val > SIDEBAR_MIN_SIZE) {
				enforceDefault.value = false;
			}

			storedSize.value = val;
		},
	});

	const sidebarCollapsed = useLocalStorage('visual-editor-ai-sidebar-collapsed', false);
	const mobileDrawerOpen = ref(false);

	const splitterCollapsed = computed({
		get() {
			return isMobile.value ? true : sidebarCollapsed.value;
		},
		set(val: boolean) {
			if (isMobile.value) return;
			sidebarCollapsed.value = val;
		},
	});

	watch(sidebarCollapsed, (isCollapsed) => {
		if (!isCollapsed) enforceDefault.value = true;
	});

	watch(isMobile, () => {
		mobileDrawerOpen.value = false;
	});

	aiStore.onFocusInput(() => {
		if (isMobile.value) {
			mobileDrawerOpen.value = true;
		} else {
			chosenLeftTab.value = 'ai';
			leftCollapsed.value = false;
		}
	});

	const aiButtonRef = useTemplateRef<HTMLButtonElement>('ai-button');
	const aiButtonHovering = useElementHover(aiButtonRef);

	return { sidebarSize, sidebarCollapsed, splitterCollapsed, mobileDrawerOpen, aiButtonHovering };
}

function useVersionSelection() {
	const { readAllowed: readVersionsAllowed } = useCollectionPermissions('directus_versions');
	const versionPlacements = computed(() => urlTemplates.value.map(analyzeTemplate));

	const activeVersionPlacement = computed(() => {
		if (!dynamicUrl) return null;

		for (let i = 0; i < urlTemplates.value.length; i++) {
			if (matchesTemplate(urlTemplates.value[i]!, dynamicUrl, versionPlacements.value[i]!)) {
				return versionPlacements.value[i]!;
			}
		}

		return null;
	});

	const isVersionSelectable = computed(() => readVersionsAllowed.value && activeVersionPlacement.value !== null);

	const detectedVersion = computed<ContentVersion['key'] | null | undefined>(() => {
		if (!dynamicUrl || !isVersionSelectable.value) return undefined;

		const extractedVersion = extractVersion(dynamicUrl, activeVersionPlacement.value);

		return isPublishedVersionKey(extractedVersion) ? null : extractedVersion;
	});

	const versions = computed<Pick<ContentVersion, 'key' | 'name'>[]>(() => {
		const versionList = [{ key: VERSION_KEY_DRAFT, name: null }];
		const isDetectedVersionCustom = !isNil(detectedVersion.value) && detectedVersion.value !== VERSION_KEY_DRAFT;

		if (isDetectedVersionCustom) versionList.push({ key: detectedVersion.value!, name: null });

		return versionList.map((version) => ({
			key: version.key,
			name: getVersionDisplayName(version),
		}));
	});

	const selectedVersion = computed(() => {
		if (isNil(detectedVersion.value)) return null;
		return versions.value.find((version) => version.key === detectedVersion.value) ?? null;
	});

	return { versions, selectedVersion, isVersionSelectable, onVersionSelect, onSwitchVersion };

	async function onVersionSelect(versionKey: ContentVersion['key'] | null) {
		if (!activeVersionPlacement.value || !dynamicUrl) return;

		const newUrl = replaceVersion(dynamicUrl, activeVersionPlacement.value, versionKey ?? VERSION_KEY_PUBLISHED);
		await router.replace(getUrlRoute(newUrl));
	}

	async function onSwitchVersion(key: ContentVersion['key'], onSwitched: () => void) {
		try {
			await onVersionSelect(key);
		} catch (error) {
			unexpectedError(error);
		} finally {
			onSwitched();
		}
	}
}
</script>

<template>
	<div class="module">
		<TransitionExpand x-axis>
			<ModuleBar v-if="moduleBarOpen" />
		</TransitionExpand>

		<LivePreview
			:url="urls"
			:invalid-url
			:dynamic-url
			:dynamic-display
			:single-url-subdued="false"
			header-expanded
			:sidebar-size="sidebarSize"
			:sidebar-collapsed="splitterCollapsed || !hasBlocks"
			:sidebar-disabled="isMobile"
			hide-refresh-button
			hide-popup-button
			centered
			device-presets
			@select-url="onSelectUrl"
			@update:sidebar-size="sidebarSize = $event"
			@update:sidebar-collapsed="splitterCollapsed = $event"
		>
			<template #prepend-header>
				<LivePreviewHeaderButton v-tooltip.bottom.end="$t('toggle_navigation')" @click="moduleBarOpen = !moduleBarOpen">
					<VIcon :name="moduleBarOpen ? 'left_panel_close' : 'left_panel_open'" outline />
				</LivePreviewHeaderButton>

				<LivePreviewHeaderButton
					v-tooltip.bottom.end="$t('toggle_editable_elements')"
					:active="showEditableElements"
					@click="showEditableElements = !showEditableElements"
				>
					<VIcon name="edit" outline />
				</LivePreviewHeaderButton>
			</template>

			<template #append-url>
				<CollabIndicatorHeader v-if="headerUsers.length > 1" :model-value="headerUsers" :statuses="headerStatuses" />

				<BlockCollab
					v-if="rootList"
					:key="`${rootList.collection}:${rootList.item}:${pageVersionId}`"
					:collection="rootList.collection"
					:item="rootList.item"
					:version="pageVersionId"
					:selected="false"
					@state="pageState = $event"
					@saved="presence.onSaved"
					@deleted="blocks.forgetVersions(rootList.collection, rootList.item)"
					@vue:unmounted="pageState = null"
				/>

				<BlockCollab
					v-if="otherPageRoom"
					:key="`${otherPageRoom.collection}:${otherPageRoom.item}:${otherPageRoom.version}`"
					:collection="otherPageRoom.collection"
					:item="otherPageRoom.item"
					:version="otherPageRoom.version"
					:selected="false"
					@state="otherPageState = $event"
					@saved="onOtherPageSaved"
					@vue:unmounted="otherPageState = null"
				/>

				<template v-if="!blockRoomsOff">
					<BlockCollab
						v-for="room in presence.rooms.value"
						:key="room.key"
						:collection="room.collection"
						:item="room.item"
						:scope="blockScope"
						:selected="room.selected"
						@state="presence.onState(room.key, $event)"
						@saved="presence.onSaved"
						@vue:unmounted="presence.onRemove(room.key)"
					/>
				</template>

				<VMenu v-if="isVersionSelectable" show-arrow :placement="'bottom'">
					<template #activator="{ toggle }">
						<VersionChip :version="selectedVersion" @click="toggle()" />
					</template>

					<VList>
						<VListItem clickable :active="selectedVersion === null" @click="onVersionSelect(null)">
							<VListItemContent>{{ $t('published') }}</VListItemContent>
						</VListItem>
						<VListItem
							v-for="version in versions"
							:key="version.key"
							:active="version.key === selectedVersion?.key"
							clickable
							@click="onVersionSelect(version.key)"
						>
							<VListItemContent>{{ version.name }}</VListItemContent>
						</VListItem>
					</VList>
				</VMenu>
			</template>

			<template #append-header>
				<LivePreviewHeaderButton
					v-if="serverStore.info.ai_enabled"
					ref="ai-button"
					v-tooltip.bottom.start="$t('ai_assistant')"
					:active="isMobile ? mobileDrawerOpen : !leftCollapsed && leftTab === 'ai'"
					@click="isMobile ? (mobileDrawerOpen = !mobileDrawerOpen) : toggleLeftTab('ai')"
				>
					<AiMagicButton class="ai-magic-button" :animate="aiButtonHovering" />
				</LivePreviewHeaderButton>

				<LivePreviewHeaderButton
					v-if="!isMobile && hasBlocks"
					v-tooltip.bottom.start="$t('toggle_fields_panel')"
					:active="!sidebarCollapsed"
					@click="sidebarCollapsed = !sidebarCollapsed"
				>
					<VIcon :name="sidebarCollapsed ? 'right_panel_open' : 'right_panel_close'" outline />
				</LivePreviewHeaderButton>
			</template>

			<template v-if="hasSidebar && !isMobile" #start-sidebar>
				<nav class="rail">
					<button
						v-for="tab in leftTabs"
						:key="tab.value"
						v-tooltip.right="tab.label"
						type="button"
						class="rail-button"
						:class="{ active: !leftCollapsed && leftTab === tab.value }"
						@click="toggleLeftTab(tab.value)"
						@mouseenter="hoveredTab = tab.value"
						@mouseleave="hoveredTab = null"
					>
						<AiMagicButton v-if="tab.value === 'ai'" class="ai-magic-button" :animate="hoveredTab === 'ai'" />
						<VIcon v-else :name="tab.icon" outline />
					</button>
				</nav>

				<div v-show="!leftCollapsed" class="left-panel" :style="{ inlineSize: `${leftWidth}px` }">
					<template v-if="leftTab === 'blocks' || leftTab === 'outline'">
						<div class="panel-title">{{ leftTabs.find((tab) => tab.value === leftTab)?.label }}</div>

						<div class="panel-content">
							<BlockPalette
								v-if="leftTab === 'blocks'"
								:lists="blocks.lists.value"
								:selected="blocks.selected.value"
								:row-info="blocks.rowInfo.value"
								:saving="blocks.saving.value"
								:get-creatable-collections="blocks.getCreatableCollections"
								:get-list-label="blocks.getListLabel"
								@add="onAdd"
								@drag-start="onPaletteDragStart"
							/>

							<BlockOutline
								v-else
								:lists="blocks.lists.value"
								:row-info="blocks.rowInfo.value"
								:selected="blocks.selected.value"
								:saving="blocks.saving.value"
								:get-creatable-collections="blocks.getCreatableCollections"
								:get-list-label="blocks.getListLabel"
								:get-rows="blocks.getRows"
								@select="onSelectRow"
								@reorder="onOutlineReorder"
								@remove="onRemoveRequest"
								@duplicate="blocks.duplicate"
								@hover="onOutlineHover"
								@add="onAdd"
							/>
						</div>
					</template>

					<div v-show="leftTab === 'ai'" id="ve-sidebar-desktop-outlet" class="sidebar-outlet" />

					<div
						class="left-resize"
						role="separator"
						aria-orientation="vertical"
						@pointerdown="onLeftResizeStart"
						@dblclick="leftWidth = LEFT_PANEL_DEFAULT_WIDTH"
					/>
				</div>
			</template>

			<template v-if="hasSidebar" #sidebar>
				<div class="sidebar-outlet sidebar-border">
					<BlockFields
						v-if="fieldsTarget"
						:key="blocks.draftGone.value"
						:collection="fieldsTarget.collection"
						:primary-key="fieldsTarget.primaryKey"
						:title="fieldsTarget.title"
						:parent-title="fieldsTarget.parentTitle"
						:hidden-fields="fieldsTarget.hiddenFields"
						:field-definitions="fieldsTarget.json?.fields"
						:icon="fieldsTarget.json?.icon"
						:saving="blocks.saving.value"
						:saved-item="blocks.savedItem.value"
						:scope="blockScope"
						:collab="!blockRoomsOff && !fieldsTarget.json"
						:read="fieldsTarget.read"
						:save="fieldsTarget.save"
						@preview="onFieldsPreview"
						@back="fieldsTarget.back"
					/>
				</div>
			</template>

			<template #overlay="{ frameEl, frameSrc, zoom }">
				<EditingLayer
					ref="editing-layer"
					:frame-src
					:frame-el
					:zoom
					:show-editable-elements
					:version="selectedVersion"
					:is-block-collection="blocks.isBlockCollection"
					:edit-in-panel="editInPanel"
					:json-field="blocks.getJsonField"
					:save-to-version="(collection, item, edits) => blocks.updateItem({ key: '', collection, item }, edits)"
					@navigation="onNavigation"
					@lists="onSiteLists"
					@select-row="onSiteSelectRow"
					@move-row="onSiteMoveRow"
					@remove-row="onSiteRemoveRow"
					@duplicate-row="onSiteDuplicateRow"
					@inline-edit="(data) => presence.trackCommit(data, onSiteInlineEdit(data))"
					@inline-input="presence.onInlineInput"
					@site-load="presence.resendPreviews"
					@palette-target="onPaletteTarget"
					@palette-drop="onPaletteDrop"
					@switch-version="onSwitchVersion"
				/>
			</template>

			<template #notifications>
				<NotificationDialogs />
				<NotificationsGroup />
			</template>
		</LivePreview>

		<PrivateViewDrawer
			v-if="serverStore.info.ai_enabled"
			:collapsed="!mobileDrawerOpen"
			placement="right"
			keep-mounted
			@update:collapsed="mobileDrawerOpen = !$event"
		>
			<div id="ve-sidebar-mobile-outlet" class="sidebar-outlet" />
		</PrivateViewDrawer>

		<div
			v-if="paletteDrag"
			class="palette-ghost"
			:style="{ transform: `translate(${paletteDrag.x + 12}px, ${paletteDrag.y + 12}px)` }"
		>
			{{ paletteDrag.label }}
		</div>

		<BlockRemoveDialog v-model="removeDialogActive" :label="removingLabel" @confirm="confirmRemove" />

		<OverlayItem
			v-if="creating"
			v-model:active="creatingActive"
			overlay="drawer"
			:collection="creating.collection"
			primary-key="+"
			@input="onCreated"
		/>

		<Teleport v-if="serverStore.info.ai_enabled" defer :to="teleportTarget">
			<aside class="ai-sidebar">
				<AiConversation />
			</aside>
		</Teleport>
	</div>
</template>

<style scoped lang="scss">
.module {
	position: relative;
	display: flex;
	block-size: 100%;
	inline-size: 100%;
	overflow: hidden;
}

.sidebar-outlet {
	block-size: 100%;
	inline-size: 100%;
}

.sidebar-border {
	border-inline-start: var(--theme--sidebar--border-width) solid var(--theme--sidebar--border-color);
}

.palette-ghost {
	position: fixed;
	inset-block-start: 0;
	inset-inline-start: 0;
	z-index: 1000;
	padding: 0.375rem 0.625rem;
	border-radius: var(--theme--border-radius);
	background-color: #172940;
	color: #fff;
	font-size: 0.75rem;
	font-weight: 600;
	white-space: nowrap;
	pointer-events: none;
	box-shadow: 0 8px 24px rgb(0 0 0 / 0.25);
}

.rail {
	display: flex;
	flex-direction: column;
	flex-shrink: 0;
	gap: 0.25rem;
	padding: 0.5rem 0.375rem;
	background-color: var(--theme--sidebar--background);
	border-inline-end: var(--theme--sidebar--border-width) solid var(--theme--sidebar--border-color);
}

.rail-button {
	display: flex;
	align-items: center;
	justify-content: center;
	inline-size: 2.25rem;
	block-size: 2.25rem;
	border-radius: var(--theme--border-radius);
	color: var(--theme--foreground-subdued);
	cursor: pointer;

	&:hover {
		color: var(--theme--foreground);
		background-color: var(--theme--background-normal);
	}

	&.active {
		color: var(--theme--primary);
		background-color: var(--theme--primary-background);
	}
}

.left-panel {
	position: relative;
	display: flex;
	flex-direction: column;
	flex-shrink: 0;
	background-color: var(--theme--sidebar--background);
	font-family: var(--theme--sidebar--font-family);
	border-inline-end: var(--theme--sidebar--border-width) solid var(--theme--sidebar--border-color);
}

.left-resize {
	position: absolute;
	inset-block: 0;
	inset-inline-end: -0.25rem;
	z-index: 8;
	inline-size: 0.5rem;
	cursor: col-resize;
	touch-action: none;

	&::after {
		content: '';
		position: absolute;
		inset-block: 0;
		inset-inline-start: calc(0.25rem - var(--drag-handle-width) / 2);
		inline-size: var(--drag-handle-width);
		background: var(--theme--primary);
		opacity: 0;
		transition: opacity var(--fast) var(--transition);
	}

	&:hover::after,
	&:active::after {
		opacity: 1;
		transition-delay: var(--medium);
	}
}

.panel-title {
	padding: 0.75rem var(--sidebar-section-content-padding);
	border-block-end: var(--theme--border-width) solid var(--theme--border-color-subdued);
	font-weight: 600;
}

.panel-content {
	flex: 1;
	overflow-y: auto;
	padding: var(--sidebar-section-content-padding);
}

.ai-magic-button {
	block-size: 1.25rem;
	inline-size: 1.25rem;
}

.ai-sidebar {
	block-size: 100%;
	inline-size: 100%;
	padding: var(--sidebar-section-content-padding);
	background-color: var(--theme--sidebar--background);
	font-family: var(--theme--sidebar--font-family);
	display: flex;
	flex-direction: column;

	/* Border set by parent element; hidden on mobile */
}

.spacer {
	flex: 1;
}
</style>
