<script setup lang="ts">
import { isPublishedVersionKey, VERSION_KEY_DRAFT, VERSION_KEY_PUBLISHED } from '@directus/constants';
import type { ContentVersion } from '@directus/types';
import { sameOrigin } from '@directus/utils/browser';
import { useHead } from '@unhead/vue';
import { useBreakpoints, useElementHover, useLocalStorage } from '@vueuse/core';
import { isNil } from 'lodash-es';
import { computed, type ComputedRef, onBeforeUnmount, provide, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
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
import BlockFields from '@/modules/visual/components/block-fields.vue';
import BlockRemoveDialog from '@/modules/visual/components/block-remove-dialog.vue';
import BuilderCollabRooms from '@/modules/visual/components/builder-collab-rooms.vue';
import BuilderConversation from '@/modules/visual/components/builder-conversation.vue';
import BuilderLeftPanel from '@/modules/visual/components/builder-left-panel.vue';
import EditingLayer from '@/modules/visual/components/editing-layer.vue';
import NewPageButton from '@/modules/visual/components/new-page-button.vue';
import { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { BLOCK_TYPE_INFO } from '@/modules/visual/composables/use-block-type-info';
import { useBuilderCollab } from '@/modules/visual/composables/use-builder-collab';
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

const collab = useBuilderCollab({
	blocks,
	rootList,
	version: selectedVersion,
	fieldsTarget,
	editingLayer,
	sendPreview,
});

const { presence, blockScope, blockRoomsOff, headerUsers, headerStatuses } = collab;

/** A published save changes what a draft shows, since the draft is built on it. Not the other way round. */
function onFieldsPreview(changes: Record<string, any>) {
	if (fieldsTarget.value) previewFields(fieldsTarget.value, changes);
}

function onSiteLoad() {
	presence.resendPreviews();
	resendFieldsPreview();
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

	const focusListener = aiStore.onFocusInput(() => {
		if (isMobile.value) mobileDrawerOpen.value = true;
	});

	onBeforeUnmount(focusListener.off);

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
			:show-fields-toggle="!isMobile && hasBlocks"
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

				<BuilderCollabRooms :collab :root="rootList" :blocks />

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
						:json-list="fieldsTarget.json?.list"
						:collab="!blockRoomsOff"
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
					:refresh-site="collab.refreshSite"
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
			<BuilderConversation />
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

.spacer {
	flex: 1;
}
</style>
