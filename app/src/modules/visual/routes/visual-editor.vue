<script setup lang="ts">
import { isPublishedVersionKey, VERSION_KEY_DRAFT, VERSION_KEY_PUBLISHED } from '@directus/constants';
import type { ContentVersion, PrimaryKey } from '@directus/types';
import { sameOrigin } from '@directus/utils/browser';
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
import BlockRemoveDialog from '@/modules/visual/components/block-remove-dialog.vue';
import BuilderLeftPanel from '@/modules/visual/components/builder-left-panel.vue';
import EditingLayer from '@/modules/visual/components/editing-layer.vue';
import NewPageButton from '@/modules/visual/components/new-page-button.vue';
import { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { type BlockRoomState, useBlockPresence } from '@/modules/visual/composables/use-block-presence';
import { BLOCK_TYPE_INFO } from '@/modules/visual/composables/use-block-type-info';
import { useBuilderTabs } from '@/modules/visual/composables/use-builder-tabs';
import { usePaletteDrag } from '@/modules/visual/composables/use-palette-drag';
import { useSiteBlocks } from '@/modules/visual/composables/use-site-blocks';
import { useVisualEditorUrls } from '@/modules/visual/composables/use-visual-editor-urls';
import type { NavigationData } from '@/modules/visual/types';
import { getUrlRoute } from '@/modules/visual/utils/get-url-route';
import { analyzeTemplate, extractVersion, matchesTemplate, replaceVersion } from '@/modules/visual/utils/version-url';
import { useNotificationsStore } from '@/stores/notifications';
import { useServerStore } from '@/stores/server';
import { getVersionDisplayName } from '@/utils/get-version-display-name';
import { unexpectedError } from '@/utils/unexpected-error';
import CollabIndicatorHeader from '@/views/private/components/collab/CollabIndicatorHeader.vue';
import LivePreviewHeaderButton from '@/views/private/components/live-preview-header-button.vue';
import LivePreviewHeaderPill from '@/views/private/components/live-preview-header-pill.vue';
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
const notificationsStore = useNotificationsStore();
const breakpoints = useBreakpoints(BREAKPOINTS);
const isMobile = breakpoints.smallerOrEqual('sm');

useHead({ title: t('visual_editor') });

const moduleBarOpen = ref(true);
const showEditableElements = ref(false);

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

const {
	rootList,
	removing,
	removeDialogActive,
	removingLabel,
	onSiteLists,
	onSiteSelectRow,
	onSelectRow,
	onSiteMoveRow,
	onSiteDuplicateRow,
	onSiteRowToContext,
	onSiteRemoveRow,
	onRemoveRequest,
	confirmRemove,
	onSiteInlineEdit,
	editInPanel,
	onFieldsPreview: previewFields,
	onSiteLoad: resendFieldsPreview,
	onFieldsFocus,
	sendPreview,
	creating,
	creatingActive,
	dropNewBlock,
	onAdd,
	onCreated,
	onOutlineReorder,
	onOutlineHover,
	fieldsTarget,
} = useSiteBlocks({
	blocks,
	editingLayer,
	version: selectedVersion,
	pageTitle: dynamicDisplay,
	disabled: isMobile,
	openRow: () => (sidebarCollapsed.value = false),
});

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

const builderTabs = useBuilderTabs({ hasBlocks, aiEnabled: computed(() => !!serverStore.info.ai_enabled) });

// Joined first so the array only changes when the fields do, not on every lists message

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
function onFieldsPreview(changes: Record<string, any>) {
	if (fieldsTarget.value) previewFields(fieldsTarget.value, changes);
}

function onSiteLoad() {
	presence.resendPreviews();
	resendFieldsPreview();
}

function onOtherPageSaved() {
	if (otherPageRoom.value?.published) presence.onSaved();
}

const { paletteDrag, onPaletteTarget, onPaletteDrop, onPaletteDragStart, cancelPaletteDrag } = usePaletteDrag({
	blocks,
	editingLayer,
	dropNewBlock,
});

function resetBlocks() {
	cancelPaletteDrag();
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
			builderTabs.open('ai');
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

				<LivePreviewHeaderPill
					v-tooltip.bottom.end="$t('toggle_editable_elements')"
					icon="edit"
					:label="$t('visual_editor_edit_toggle')"
					:active="showEditableElements"
					@click="showEditableElements = !showEditableElements"
				/>

				<NewPageButton :site-urls="urls" @created="(url) => onSelectUrl(url, dynamicUrl ?? url)" />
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
					:active="isMobile ? mobileDrawerOpen : builderTabs.isOpen('ai')"
					@click="isMobile ? (mobileDrawerOpen = !mobileDrawerOpen) : builderTabs.toggle('ai')"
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
				<BuilderLeftPanel
					:tabs="builderTabs"
					:blocks
					:palette-drag="paletteDrag"
					@add="onAdd"
					@palette-drag-start="onPaletteDragStart"
					@select="onSelectRow"
					@reorder="onOutlineReorder"
					@remove="onRemoveRequest"
					@duplicate="blocks.duplicate"
					@hover="onOutlineHover"
				>
					<template #ai>
						<div id="ve-sidebar-desktop-outlet" class="sidebar-outlet" />
					</template>
				</BuilderLeftPanel>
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
						:version-key="selectedVersion?.key"
						:scope="blockScope"
						:collab="!blockRoomsOff && !fieldsTarget.json"
						:read="fieldsTarget.read"
						:save="fieldsTarget.save"
						@preview="onFieldsPreview"
						@focusin="onFieldsFocus"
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
					@row-to-context="onSiteRowToContext"
					@inline-edit="(data) => presence.trackCommit(data, onSiteInlineEdit(data))"
					@inline-input="presence.onInlineInput"
					@site-load="onSiteLoad"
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
