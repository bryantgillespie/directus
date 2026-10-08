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
import BlockFields from '@/modules/visual/components/block-fields.vue';
import BlockOutline from '@/modules/visual/components/block-outline.vue';
import BlockPalette from '@/modules/visual/components/block-palette.vue';
import BlockRemoveDialog from '@/modules/visual/components/block-remove-dialog.vue';
import EditingLayer from '@/modules/visual/components/editing-layer.vue';
import { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { useVisualEditorUrls } from '@/modules/visual/composables/use-visual-editor-urls';
import type { NavigationData } from '@/modules/visual/types';
import { getUrlRoute } from '@/modules/visual/utils/get-url-route';
import { analyzeTemplate, extractVersion, matchesTemplate, replaceVersion } from '@/modules/visual/utils/version-url';
import { useCollectionsStore } from '@/stores/collections';
import { useServerStore } from '@/stores/server';
import { getVersionDisplayName } from '@/utils/get-version-display-name';
import { unexpectedError } from '@/utils/unexpected-error';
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
const breakpoints = useBreakpoints(BREAKPOINTS);
const isMobile = breakpoints.smallerOrEqual('sm');

useHead({ title: t('visual_editor') });

const moduleBarOpen = ref(true);
const showEditableElements = ref(false);

type LeftTab = 'blocks' | 'outline' | 'ai';

const chosenLeftTab = ref<LeftTab | null>(null);
const leftCollapsed = useLocalStorage('visual-editor-left-panel-collapsed', false);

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

const paletteList = computed(() => selectedList.value ?? rootList.value);

/** What the fields panel edits: the selected block, or the page when nothing is selected */
const fieldsTarget = computed(() => {
	const selected = blocks.selected.value;
	const list = selectedList.value;

	if (selected && list) {
		const info = blocks.rowInfo.value[`${list.key}:${selected.row}`];
		if (!info) return null;

		const parentList = list.parent && blocks.lists.value.find((candidate) => candidate.key === list.parent!.key);
		const parentTitle = parentList ? blocks.rowInfo.value[`${parentList.key}:${list.parent!.row}`]?.label : null;

		return {
			collection: info.collection,
			primaryKey: info.item,
			title: info.label,
			parentTitle: parentTitle ?? dynamicDisplay.value ?? collectionsStore.getCollection(list.collection)?.name,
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
		save: (edits: Record<string, any>) => blocks.updateItem(root, edits),
		back: () => {},
	};
});

function onFieldsPreview(changes: Record<string, any>) {
	const target = fieldsTarget.value;
	if (!target) return;

	editingLayer.value?.sendPreview({
		collection: target.collection,
		item: target.primaryKey,
		changes: JSON.parse(JSON.stringify(changes)),
	});
}

function clearSelection() {
	blocks.selected.value = null;
	editingLayer.value?.sendSelectRow(null);
}

const creating = ref<{ list: ListData; collection: string } | null>(null);

const creatingActive = computed({
	get: () => creating.value !== null,
	set: (active) => {
		if (!active) creating.value = null;
	},
});

function onAdd(list: ListData, collection: string) {
	creating.value = { list, collection };
}

function onCreated(edits: Record<string, any>) {
	if (!creating.value) return;

	const { list, collection } = creating.value;
	const selected = blocks.selected.value;
	const selectedIndex = selected?.key === list.key ? list.rows.indexOf(selected.row) : -1;
	const index = selectedIndex === -1 ? list.rows.length : selectedIndex + 1;

	blocks.insert(list, collection, edits, index);
	creating.value = null;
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
					>
						<VIcon :name="tab.icon" outline />
					</button>
				</nav>

				<div v-show="!leftCollapsed" class="left-panel">
					<template v-if="leftTab === 'blocks' || leftTab === 'outline'">
						<div class="panel-title">{{ leftTabs.find((tab) => tab.value === leftTab)?.label }}</div>

						<div class="panel-content">
							<BlockPalette
								v-if="leftTab === 'blocks'"
								:list="paletteList"
								:selected-row="selectedList ? blocks.selected.value!.row : null"
								:row-info="blocks.rowInfo.value"
								:saving="blocks.saving.value"
								:get-schema="blocks.getSchema"
								:get-list-label="blocks.getListLabel"
								@add="onAdd"
							/>

							<BlockOutline
								v-else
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
								@add="onAdd"
							/>
						</div>
					</template>

					<div v-show="leftTab === 'ai'" id="ve-sidebar-desktop-outlet" class="sidebar-outlet" />
				</div>
			</template>

			<template v-if="hasSidebar" #sidebar>
				<div class="sidebar-outlet sidebar-border">
					<BlockFields
						v-if="fieldsTarget"
						:collection="fieldsTarget.collection"
						:primary-key="fieldsTarget.primaryKey"
						:title="fieldsTarget.title"
						:parent-title="fieldsTarget.parentTitle"
						:saving="blocks.saving.value"
						@preview="onFieldsPreview"
						@save="fieldsTarget.save"
						@back="fieldsTarget.back"
					/>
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

.rail {
	display: flex;
	flex-direction: column;
	flex-shrink: 0;
	gap: 4px;
	padding: 8px 6px;
	background-color: var(--theme--sidebar--background);
	border-inline-end: var(--theme--sidebar--border-width) solid var(--theme--sidebar--border-color);
}

.rail-button {
	display: flex;
	align-items: center;
	justify-content: center;
	inline-size: 36px;
	block-size: 36px;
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
	display: flex;
	flex-direction: column;
	flex-shrink: 0;
	inline-size: 280px;
	background-color: var(--theme--sidebar--background);
	font-family: var(--theme--sidebar--font-family);
	border-inline-end: var(--theme--sidebar--border-width) solid var(--theme--sidebar--border-color);
}

.panel-title {
	padding: 12px var(--sidebar-section-content-padding);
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
