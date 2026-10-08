<script setup lang="ts">
import { isPublishedVersionKey, VERSION_KEY_DRAFT, VERSION_KEY_PUBLISHED } from '@directus/constants';
import type { ContentVersion } from '@directus/types';
import { sameOrigin } from '@directus/utils/browser';
import type { ListData, MoveRowData, RowLabelsData, RowRef, SelectRowData } from '@directus/visual-editing/types';
import { useHead } from '@unhead/vue';
import { useBreakpoints, useElementHover, useLocalStorage } from '@vueuse/core';
import { isNil } from 'lodash-es';
import { computed, type ComputedRef, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import AiConversation from '@/ai/components/ai-conversation.vue';
import AiMagicButton from '@/ai/components/ai-magic-button.vue';
import { useAiStore } from '@/ai/stores/use-ai';
import TransitionExpand from '@/components/transition/expand.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VListItemContent from '@/components/v-list-item-content.vue';
import VListItem from '@/components/v-list-item.vue';
import VList from '@/components/v-list.vue';
import VMenu from '@/components/v-menu.vue';
import { useCollectionPermissions } from '@/composables/use-permissions';
import { BREAKPOINTS } from '@/constants';
import VersionChip from '@/modules/content/components/version-chip.vue';
import BlockOutline from '@/modules/visual/components/block-outline.vue';
import BlockRemoveDialog from '@/modules/visual/components/block-remove-dialog.vue';
import EditingLayer from '@/modules/visual/components/editing-layer.vue';
import { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { useVisualEditorUrls } from '@/modules/visual/composables/use-visual-editor-urls';
import type { NavigationData } from '@/modules/visual/types';
import { getUrlRoute } from '@/modules/visual/utils/get-url-route';
import { analyzeTemplate, extractVersion, matchesTemplate, replaceVersion } from '@/modules/visual/utils/version-url';
import { useServerStore } from '@/stores/server';
import { getVersionDisplayName } from '@/utils/get-version-display-name';
import { unexpectedError } from '@/utils/unexpected-error';
import LivePreviewHeaderButton from '@/views/private/components/live-preview-header-button.vue';
import LivePreview from '@/views/private/components/live-preview.vue';
import ModuleBar from '@/views/private/components/module-bar.vue';
import NotificationDialogs from '@/views/private/components/notification-dialogs.vue';
import NotificationsGroup from '@/views/private/components/notifications-group.vue';
import PrivateViewDrawer from '@/views/private/private-view/components/private-view-drawer.vue';
import { SIDEBAR_DEFAULT_SIZE, SIDEBAR_MIN_SIZE } from '@/views/private/private-view/stores/sidebar';

const { dynamicUrl, invalidUrl } = defineProps<{
	dynamicUrl?: string;
	invalidUrl?: boolean;
}>();

const { t } = useI18n();
const router = useRouter();
const serverStore = useServerStore();
const breakpoints = useBreakpoints(BREAKPOINTS);
const isMobile = breakpoints.smallerOrEqual('sm');

useHead({ title: t('visual_editor') });

const moduleBarOpen = ref(true);
const showEditableElements = ref(false);

const chosenSidebarTab = ref<'blocks' | 'ai' | null>(null);

const { sidebarSize, sidebarCollapsed, splitterCollapsed, mobileDrawerOpen, aiButtonHovering } = useAiSidebar(isMobile);

const teleportTarget = computed(() => (isMobile.value ? '#ve-sidebar-mobile-outlet' : '#ve-sidebar-desktop-outlet'));

const { dynamicDisplay, onNavigation } = usePageInfo();

const { urlTemplates, resolveUrls } = useVisualEditorUrls();

const { versions, selectedVersion, isVersionSelectable, onVersionSelect, onSwitchVersion } = useVersionSelection();

const urls = computed(() => resolveUrls(selectedVersion.value?.key));

const editingLayer = useTemplateRef<InstanceType<typeof EditingLayer>>('editing-layer');

const blocks = useBlockLists({
	version: selectedVersion,
	switchToDraft: () => new Promise<void>((resolve) => onSwitchVersion(VERSION_KEY_DRAFT, resolve)),
	onSaved: (list) =>
		editingLayer.value?.sendSaved({ key: list.key, collection: list.collection, item: list.item, payload: {} }),
});

const hasSidebar = computed(() => serverStore.info.ai_enabled || blocks.lists.value.length > 0);

const sidebarTab = computed(() => {
	if (!serverStore.info.ai_enabled) return 'blocks';
	if (blocks.lists.value.length === 0) return 'ai';
	return chosenSidebarTab.value ?? 'blocks';
});

function toggleSidebarTab(tab: 'blocks' | 'ai') {
	if (!sidebarCollapsed.value && sidebarTab.value === tab) {
		sidebarCollapsed.value = true;
		return;
	}

	chosenSidebarTab.value = tab;
	sidebarCollapsed.value = false;
}

function onSiteLists(lists: ListData[]) {
	blocks.siteLists.value = lists;

	// The site drops its row highlight when a re-render replaces the row element
	const selected = blocks.selected.value;
	const stillPresent = selected && lists.some((list) => list.key === selected.key && list.rows.includes(selected.row));
	if (selected && !stillPresent) blocks.selected.value = null;
	if (stillPresent) editingLayer.value?.sendSelectRow(selected);
}

function onSiteSelectRow(data: SelectRowData) {
	blocks.selected.value = data;
}

watch(blocks.rowInfo, (info) => {
	const labels: RowLabelsData = {};

	for (const list of blocks.lists.value) {
		labels[list.key] = Object.fromEntries(list.rows.map((row) => [row, info[`${list.key}:${row}`]?.label ?? '']));
	}

	editingLayer.value?.sendRowLabels(labels);
});

function onSiteMoveRow({ key, rows }: MoveRowData) {
	const list = blocks.lists.value.find((candidate) => candidate.key === key);
	if (list) reorder(list, rows);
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

function onSelectRow(list: ListData, row: string) {
	blocks.selected.value = { key: list.key, row };
	editingLayer.value?.sendSelectRow(blocks.selected.value);
}

function usePageInfo() {
	const dynamicDisplay = ref<string>();

	return { dynamicDisplay, onNavigation };

	function onNavigation(data: NavigationData) {
		dynamicDisplay.value = data.title;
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
			chosenSidebarTab.value = 'ai';
			sidebarCollapsed.value = false;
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
			:sidebar-collapsed="splitterCollapsed"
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

				<LivePreviewHeaderButton
					v-if="!isMobile && blocks.lists.value.length"
					v-tooltip.bottom.end="$t('toggle_blocks_outline')"
					:active="!sidebarCollapsed && sidebarTab === 'blocks'"
					@click="toggleSidebarTab('blocks')"
				>
					<VIcon name="account_tree" outline />
				</LivePreviewHeaderButton>
			</template>

			<template #append-url>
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
					:active="isMobile ? mobileDrawerOpen : !sidebarCollapsed && sidebarTab === 'ai'"
					@click="isMobile ? (mobileDrawerOpen = !mobileDrawerOpen) : toggleSidebarTab('ai')"
				>
					<AiMagicButton class="ai-magic-button" :animate="aiButtonHovering" />
				</LivePreviewHeaderButton>
			</template>

			<template v-if="hasSidebar" #sidebar>
				<div class="sidebar-outlet sidebar-border">
					<aside v-if="sidebarTab === 'blocks'" class="blocks-sidebar">
						<BlockOutline
							:lists="blocks.lists.value"
							:row-info="blocks.rowInfo.value"
							:selected="blocks.selected.value"
							:saving="blocks.saving.value"
							:get-schema="blocks.getSchema"
							:get-list-label="blocks.getListLabel"
							@select="onSelectRow"
							@reorder="onOutlineReorder"
							@remove="onRemoveRequest"
							@hover="onOutlineHover"
							@insert="blocks.insert"
						/>
					</aside>

					<div v-show="sidebarTab === 'ai'" id="ve-sidebar-desktop-outlet" class="sidebar-outlet" />
				</div>
			</template>

			<template #overlay="{ frameEl, frameSrc }">
				<EditingLayer
					ref="editing-layer"
					:frame-src
					:frame-el
					:show-editable-elements
					:version="selectedVersion"
					@navigation="onNavigation"
					@lists="onSiteLists"
					@select-row="onSiteSelectRow"
					@move-row="onSiteMoveRow"
					@remove-row="onSiteRemoveRow"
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

.blocks-sidebar {
	block-size: 100%;
	overflow-y: auto;
	padding: var(--sidebar-section-content-padding);
	background-color: var(--theme--sidebar--background);
	font-family: var(--theme--sidebar--font-family);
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
