<script setup lang="ts">
import { useElementSize } from '@directus/composables';
import type { ContentVersion } from '@directus/types';
import { sameOrigin } from '@directus/utils/browser';
import { SplitPanel } from '@directus/vue-split-panel';
import { computed, type CSSProperties, ref, useSlots, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import LivePreviewHeaderButton from './live-preview-header-button.vue';
import LivePreviewHeaderPill from './live-preview-header-pill.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VInfo from '@/components/v-info.vue';
import VListItemContent from '@/components/v-list-item-content.vue';
import VListItemIcon from '@/components/v-list-item-icon.vue';
import VListItem from '@/components/v-list-item.vue';
import VList from '@/components/v-list.vue';
import VMenu from '@/components/v-menu.vue';
import VProgressCircular from '@/components/v-progress-circular.vue';
import VSelect from '@/components/v-select/v-select.vue';
import VTextOverflow from '@/components/v-text-overflow.vue';
import SiteBlockLayer from '@/modules/visual/components/site-block-layer.vue';
import { useVisualEditorUrls } from '@/modules/visual/composables/use-visual-editor-urls';
import { getUrlRoute } from '@/modules/visual/utils/get-url-route';
import { parseUrl } from '@/utils/parse-url';
import { unexpectedError } from '@/utils/unexpected-error';
import PrivateViewResizeHandle from '@/views/private/private-view/components/private-view-resize-handle.vue';
import { SIDEBAR_DEFAULT_SIZE, SIDEBAR_MIN_SIZE } from '@/views/private/private-view/stores/sidebar';

declare global {
	interface Window {
		refreshLivePreview: (url: string | null) => void;
	}
}

const {
	url,
	invalidUrl = false,
	dynamicUrl,
	dynamicDisplay,
	singleUrlSubdued = true,
	canEnableVisualEditing = false,
	version = null,
	showOpenInVisualEditor = true,
	defaultShowEditableElements = false,
	isFullWidth = false,
	sidebarSize,
	sidebarCollapsed = true,
	sidebarDisabled = false,
	showFieldsToggle = false,
	devicePresets = false,
	canBuild = false,
	centered = false,
	blocksCanUseDraft = false,
	beforeBlockWrite,
} = defineProps<{
	url: string | string[];
	invalidUrl?: boolean;
	dynamicUrl?: string;
	dynamicDisplay?: string;
	singleUrlSubdued?: boolean;
	headerExpanded?: boolean;
	hideRefreshButton?: boolean;
	hidePopupButton?: boolean;
	inPopup?: boolean;
	centered?: boolean;
	canEnableVisualEditing?: boolean;
	version?: Pick<ContentVersion, 'key' | 'name'> | null;
	showOpenInVisualEditor?: boolean;
	defaultShowEditableElements?: boolean;
	isFullWidth?: boolean;
	sidebarSize?: number;
	sidebarCollapsed?: boolean;
	sidebarDisabled?: boolean;
	showFieldsToggle?: boolean;
	/** Mobile, tablet, and desktop buttons with an "Auto" zoom that fits the site to the available space */
	devicePresets?: boolean;
	/** Shows the builder button, which asks for the full-width preview (see `full-width`) */
	canBuild?: boolean;
	/** Whether the previewed URL can show the draft, so block edits on the published page move to it */
	blocksCanUseDraft?: boolean;
	/** Runs before each block edit made on the site is saved, e.g. to save the item form's edits first */
	beforeBlockWrite?: () => Promise<unknown>;
}>();

const emit = defineEmits<{
	'new-window': [];
	selectUrl: [newUrl: string, oldUrl: string];
	saved: [data: { collection: string; primaryKey: string | number }];
	'exit-full-width': [];
	/** The builder button: the preview takes the whole page */
	'full-width': [];
	'update:sidebarSize': [size: number];
	'update:sidebarCollapsed': [collapsed: boolean];
	/** A block edit made on the site was saved into the page's draft */
	blocksSaved: [];
}>();

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const slots = useSlots();

const { urls, frameSrc, urlDisplay, multipleUrls, dynamicUrlIncluded, matchesDynamicUrl, selectUrl } = useUrls();
const { visualEditingEnabled, showEditableElements, openInVisualEditor } = useVisualEditing();

const width = ref<number>();
const height = ref<number>();
const zoom = ref<number>(1);

const zoomOptions = [
	{ text: '25%', value: 0.25 },
	{ text: '50%', value: 0.5 },
	{ text: '75%', value: 0.75 },
	{ text: '100%', value: 1 },
	{ text: '150%', value: 1.5 },
	{ text: '200%', value: 2 },
];

const devices = [
	{ icon: 'smartphone', label: 'live_preview.mobile', width: 375 },
	{ icon: 'tablet', label: 'live_preview.tablet', width: 768 },
	{ icon: 'desktop_windows', label: 'live_preview.desktop', width: 1280 },
];

const displayWidth = ref<number>();
const displayHeight = ref<number>();
const isRefreshing = ref(false);
const overlayProvided = computed(() => !!slots.overlay);
const hasDisplayOptions = computed(() => !!slots['display-options']);
const hasSidebar = computed(() => !!slots.sidebar);

const livePreviewEl = ref<HTMLElement>();
const resizeHandle = ref<HTMLDivElement>();

watch(resizeHandle, (handle, _, onCleanup) => {
	if (!handle) return;

	const observer = new ResizeObserver(() => {
		if (resizeHandle.value !== handle) return;
		const measuredWidth = handle.offsetWidth;
		const measuredHeight = handle.offsetHeight;
		displayWidth.value = measuredWidth;
		displayHeight.value = measuredHeight;

		if (fullscreen.value || fitToCanvas.value) return;
		width.value = measuredWidth;
		height.value = measuredHeight;
	});

	observer.observe(handle);
	onCleanup(() => observer.disconnect());
});

const frameEl = ref<HTMLIFrameElement>();

const livePreviewSize = useElementSize(livePreviewEl);

// Full width, the page's outline and block fields sit beside the site, like in the visual editor. Too narrow for
// them, a block's fields open in a drawer instead.
const BUILDER_MIN_WIDTH = 960;

const builder = computed(
	() =>
		isFullWidth &&
		visualEditingEnabled.value &&
		!overlayProvided.value &&
		livePreviewSize.width.value >= BUILDER_MIN_WIDTH,
);

defineExpose({ builder, queueSiteRefresh });

const siteBlockLayer = useTemplateRef('site-block-layer');

// The builder looks like the visual editor, device sizes and all
const presets = computed(() => devicePresets || builder.value);
const isCentered = computed(() => centered || builder.value);

const builderStartEl = ref<HTMLElement>();
const builderEndEl = ref<HTMLElement>();

const builderPanels = computed(() =>
	builder.value && builderStartEl.value && builderEndEl.value
		? { start: builderStartEl.value, end: builderEndEl.value }
		: null,
);

const containerEl = ref<HTMLElement>();
const containerSize = useElementSize(containerEl);
const AUTO_ZOOM_PADDING = 48;

const { zoomModel, zoomItems, zoomLabel, selectDevice } = useDevicePresets();

/** Device presets lay the site out centered and filling the canvas height, at whatever zoom is picked */
const fitToCanvas = computed(() => presets.value && !!width.value);

const iframeViewStyle = computed(() => {
	const style: CSSProperties = {};

	// The scaled site is positioned by frameBoxStyle instead, scrolling sideways when zoomed past the width
	if (fitToCanvas.value) {
		style.display = 'block';
		style.position = 'relative';
		style.overflowX = zoom.value > 1 ? 'auto' : 'hidden';
		style.overflowY = 'hidden';
		return style;
	}

	if (zoom.value <= 1) {
		style.placeItems = 'center';
	}

	if (zoom.value > 1 && width.value && height.value) {
		const paddingWidth = (livePreviewSize.width.value - width.value * zoom.value) / 2;
		const paddingInlineStart = Math.max((livePreviewSize.width.value - width.value * zoom.value) / 2, 48);
		style.paddingInlineStart = `${paddingInlineStart}px`;

		if (paddingWidth < 48) {
			const iframeViewWidth = 48 + width.value * zoom.value + 48;
			style.inlineSize = `${iframeViewWidth}px`;
		}

		const paddingHeight = (livePreviewSize.height.value - 44 - height.value * zoom.value) / 2;
		const paddingBlockStart = Math.max(paddingHeight, 48);
		style.paddingBlockStart = `${paddingBlockStart}px`;

		if (paddingHeight < 48) {
			const iframeViewHeight = 48 + height.value * zoom.value + 48;
			style.blockSize = `${iframeViewHeight}px`;
		}
	}

	return style;
});

const frameBoxStyle = computed<CSSProperties>(() => {
	const style: CSSProperties = {
		inlineSize: width.value ? `${width.value}px` : '100%',
		blockSize: height.value ? `${height.value}px` : '100%',
		resize: fullscreen.value || fitToCanvas.value ? 'none' : 'both',
		transform: `scale(${zoom.value})`,
		transformOrigin: zoom.value >= 1 ? 'top left' : 'center center',
	};

	if (fitToCanvas.value) {
		style.position = 'absolute';
		style.insetBlockStart = `${AUTO_ZOOM_PADDING / 2}px`;
		style.insetInlineStart = `${Math.max(AUTO_ZOOM_PADDING / 2, (containerSize.width.value - width.value! * zoom.value) / 2)}px`;
		style.transformOrigin = 'top left';
	}

	return style;
});

const fullscreen = computed(() => {
	return width.value === undefined && height.value === undefined;
});

function useDevicePresets() {
	const autoZoom = ref(false);

	// Turned on and off with the builder too, which starts at desktop size and goes back to filling the pane
	watch(
		presets,
		(on) => {
			if (on && width.value === undefined) {
				width.value = 1280;
				autoZoom.value = true;
			} else if (!on) {
				selectDevice(undefined);
			}
		},
		{ immediate: true },
	);

	/**
	 * Auto scales the chosen device width down to fit. At any zoom the height stretches to fill the space,
	 * so zooming out shows more of the page rather than a smaller box.
	 */
	watch([autoZoom, zoom, width, () => containerSize.width.value, () => containerSize.height.value], () => {
		if (!fitToCanvas.value) return;

		const availableWidth = containerSize.width.value - AUTO_ZOOM_PADDING;
		const availableHeight = containerSize.height.value - AUTO_ZOOM_PADDING;
		if (availableWidth <= 0 || availableHeight <= 0) return;

		if (autoZoom.value) zoom.value = Math.min(1, availableWidth / width.value!);
		height.value = Math.floor(availableHeight / zoom.value);
	});

	const zoomItems = computed(() => [{ text: t('live_preview.auto'), value: 'auto' }, ...zoomOptions]);

	const zoomModel = computed<number | 'auto'>({
		get: () => (autoZoom.value ? 'auto' : zoom.value),
		set: (value) => {
			autoZoom.value = value === 'auto';
			if (value !== 'auto') zoom.value = value;
		},
	});

	const zoomLabel = computed(() => {
		const percentage = `${Math.round(zoom.value * 100)}%`;
		return autoZoom.value ? `${percentage} (${t('live_preview.auto')})` : percentage;
	});

	return { zoomModel, zoomItems, zoomLabel, selectDevice };

	function selectDevice(deviceWidth: number | undefined) {
		if (deviceWidth === undefined) {
			width.value = undefined;
			height.value = undefined;
			zoom.value = 1;
			autoZoom.value = false;
			return;
		}

		width.value = deviceWidth;
		autoZoom.value = true;
	}
}

function toggleFullscreen() {
	if (fullscreen.value) {
		width.value = 400;
		height.value = 600;
	} else {
		width.value = undefined;
		height.value = undefined;
		zoom.value = 1;
	}
}

function refresh(url: string | null) {
	if (!frameEl.value || isRefreshing.value) return;

	isRefreshing.value = true;

	// this is technically a self-assignment, but it works to refresh the iframe
	const newSrc = url || frameEl.value.src;
	frameEl.value.src = newSrc;
}

function onIframeLoad() {
	isRefreshing.value = false;
}

async function onSwitchVersion(key: ContentVersion['key'], onSwitched: () => void) {
	try {
		await router.replace({ ...route, query: { ...route.query, version: key } });
	} catch (error) {
		unexpectedError(error);
	} finally {
		onSwitched();
	}
}

/**
 * Saves elsewhere (the form, a collaborator, the AI) show in place when the site's block editing is connected,
 * batched and without a reload, so the page keeps its scroll and selection. A new URL still loads it again.
 */
function queueSiteRefresh(url: string | null) {
	const sameUrl = !url || !frameEl.value || new URL(url, location.href).href === frameEl.value.src;
	return sameUrl && !!siteBlockLayer.value?.refreshSite();
}

window.refreshLivePreview = (url: string | null) => {
	if (!queueSiteRefresh(url)) refresh(url);
};

function useVisualEditing() {
	const { resolveUrls } = useVisualEditorUrls();
	const showEditableElements = ref(defaultShowEditableElements);

	const visualEditingEnabled = computed(() => {
		if (!canEnableVisualEditing) return false;
		if (invalidUrl) return false;

		const currentUrl = frameSrc.value;
		if (!currentUrl) return false;

		const allowedUrls = resolveUrls(version?.key);
		if (!allowedUrls.length) return false;

		return allowedUrls.some((allowedUrl) => sameOrigin(allowedUrl, currentUrl));
	});

	watch(
		() => frameSrc.value,
		() => {
			showEditableElements.value = false;
		},
	);

	watch(visualEditingEnabled, (enabled) => {
		if (!enabled) showEditableElements.value = false;
	});

	return { visualEditingEnabled, showEditableElements, openInVisualEditor };

	function openInVisualEditor() {
		if (frameSrc.value) router.push(getUrlRoute(frameSrc.value));
	}
}

function useUrls() {
	const internalFrameSrc = ref<string>();
	const urlArray = computed(() => (Array.isArray(url) ? url : [url]));
	const multipleUrls = computed(() => urls.value.length > 1);

	const dynamicUrlIncluded = computed(
		() => dynamicUrl && urlArray.value.map((url) => normalizeUrl(url)).includes(normalizeUrl(dynamicUrl)),
	);

	const urls = computed(() => {
		if (dynamicUrl && !dynamicUrlIncluded.value) return [dynamicUrl, ...urlArray.value];
		return urlArray.value;
	});

	const frameSrc = computed({
		get: () => internalFrameSrc.value ?? urls.value[0],
		set(value) {
			internalFrameSrc.value = value;
		},
	});

	const urlDisplay = computed(() => {
		if (invalidUrl) return t('select');
		return dynamicDisplay ?? frameSrc.value;
	});

	watch(urlArray, updateFrameSrcWithDynamicUrl, { immediate: true });

	return {
		urls,
		frameSrc,
		urlDisplay,
		multipleUrls,
		dynamicUrlIncluded,
		matchesDynamicUrl,
		selectUrl,
	};

	function matchesDynamicUrl(url: string): boolean {
		if (!dynamicUrl) return false;
		return normalizeUrl(url) === normalizeUrl(dynamicUrl);
	}

	function normalizeUrl(url: string): string {
		const parsed = parseUrl(url);
		if (!parsed) return '';

		return parsed.href.replace(/\/$/, '');
	}

	function updateFrameSrcWithDynamicUrl() {
		if (dynamicUrl) internalFrameSrc.value = dynamicUrl;
	}

	function selectUrl(newUrl: string) {
		emit('selectUrl', newUrl, String(frameSrc.value));

		if (frameSrc.value === newUrl) {
			refresh(null);
			return;
		}

		frameSrc.value = newUrl;
	}
}
</script>

<template>
	<div
		ref="livePreviewEl"
		class="live-preview"
		:class="{
			fullscreen,
			'full-width': isFullWidth,
			'header-expanded': headerExpanded,
			'device-presets': presets,
		}"
	>
		<div class="header">
			<div class="group">
				<slot name="prepend-header" />

				<LivePreviewHeaderButton
					v-if="isFullWidth && !builder"
					v-tooltip.bottom.end="t('live_preview.exit_full_width')"
					active
					@click="emit('exit-full-width')"
				>
					<VIcon name="width_full" />
				</LivePreviewHeaderButton>

				<LivePreviewHeaderButton
					v-else-if="inPopup"
					v-tooltip.bottom.end="$t('live_preview.close_window')"
					@click="emit('new-window')"
				>
					<VIcon name="exit_to_app" outline />
				</LivePreviewHeaderButton>

				<VMenu v-else-if="hasDisplayOptions" show-arrow placement="bottom-start">
					<template #activator="{ toggle }">
						<LivePreviewHeaderButton v-tooltip.bottom.end="t('live_preview.display_options')" @click="toggle">
							<VIcon name="display_settings" />
						</LivePreviewHeaderButton>
					</template>

					<VList>
						<slot name="display-options" />
						<VListItem v-if="!hidePopupButton" clickable @click="emit('new-window')">
							<VListItemIcon><VIcon name="open_in_new" /></VListItemIcon>
							<VListItemContent>{{ t('live_preview.new_window') }}</VListItemContent>
						</VListItem>
						<VListItem v-if="visualEditingEnabled && showOpenInVisualEditor" clickable @click="openInVisualEditor">
							<VListItemIcon><VIcon name="edit_square" /></VListItemIcon>
							<VListItemContent>{{ t('live_preview.open_in_visual_editor') }}</VListItemContent>
						</VListItem>
					</VList>
				</VMenu>

				<LivePreviewHeaderPill
					v-if="canBuild && visualEditingEnabled && !overlayProvided"
					v-tooltip.bottom.end="isFullWidth ? t('live_preview.exit_full_width') : t('visual_editor_build_tooltip')"
					:icon="isFullWidth ? 'close_fullscreen' : 'dashboard_customize'"
					:label="isFullWidth ? t('visual_editor_exit_builder') : t('visual_editor_build')"
					:active="isFullWidth"
					@click="isFullWidth ? emit('exit-full-width') : emit('full-width')"
				/>

				<LivePreviewHeaderPill
					v-if="visualEditingEnabled"
					v-tooltip.bottom.end="$t('toggle_editable_elements')"
					icon="edit"
					:label="t('visual_editor_edit_toggle')"
					:active="showEditableElements"
					@click="showEditableElements = !showEditableElements"
				/>

				<LivePreviewHeaderButton
					v-if="!hideRefreshButton"
					v-tooltip.bottom.end="$t('live_preview.refresh')"
					:disabled="isRefreshing || !frameSrc || invalidUrl"
					@click="refresh(null)"
				>
					<VProgressCircular v-if="isRefreshing" indeterminate x-small />
					<VIcon v-else name="refresh" />
				</LivePreviewHeaderButton>

				<div v-if="isCentered" class="spacer" />

				<VMenu
					v-if="urls.length"
					class="url"
					:class="{ disabled: singleUrlSubdued, clickable: multipleUrls }"
					:disabled="!multipleUrls"
					show-arrow
					:placement="isCentered ? 'bottom' : 'bottom-start'"
				>
					<template #activator="{ toggle }">
						<component
							:is="multipleUrls ? 'button' : 'div'"
							:type="multipleUrls ? 'button' : undefined"
							class="activator"
							@click="toggle"
						>
							<VTextOverflow :text="urlDisplay" placement="bottom" />
							<VIcon v-if="multipleUrls" small name="arrow_drop_down" />
						</component>
					</template>

					<VList v-if="multipleUrls">
						<VListItem
							v-for="(urlItem, index) in urls"
							:key="index"
							:active="matchesDynamicUrl(urlItem)"
							clickable
							@click="selectUrl(urlItem)"
						>
							<VListItemContent :class="{ dynamic: !dynamicUrlIncluded && urlItem === dynamicUrl }">
								{{ urlItem }}
							</VListItemContent>
						</VListItem>
					</VList>
				</VMenu>

				<slot name="append-url" />
			</div>

			<div class="spacer" />

			<div v-if="presets && frameSrc && !invalidUrl" class="device-presets">
				<LivePreviewHeaderButton
					v-for="device in devices"
					:key="device.width"
					v-tooltip.bottom="$t(device.label)"
					:active="width === device.width"
					@click="selectDevice(device.width)"
				>
					<VIcon :name="device.icon" />
				</LivePreviewHeaderButton>

				<LivePreviewHeaderButton
					v-tooltip.bottom="$t('live_preview.full_size')"
					:active="fullscreen"
					@click="selectDevice(undefined)"
				>
					<VIcon name="fit_screen" />
				</LivePreviewHeaderButton>

				<VSelect v-model="zoomModel" :items="zoomItems" :disabled="fullscreen" :attached="false" show-arrow>
					<template #preview="{ toggle, active }">
						<button type="button" :disabled="fullscreen" :aria-pressed="active" class="zoom-select" @click="toggle">
							<span>{{ zoomLabel }}</span>
							<VIcon small name="arrow_drop_down" :class="{ active }" />
						</button>
					</template>
				</VSelect>
			</div>

			<div v-else-if="frameSrc && !invalidUrl" class="dimensions" :class="{ disabled: fullscreen }">
				<input
					:value="displayWidth"
					class="width"
					:disabled="fullscreen"
					@input="width = Number(($event as any).target.value)"
				/>
				<VIcon x-small name="close" />
				<input
					:value="displayHeight"
					class="height"
					:disabled="fullscreen"
					@input="height = Number(($event as any).target.value)"
				/>

				<VSelect v-model="zoom" :items="zoomOptions" :disabled="fullscreen" :attached="false" show-arrow>
					<template #preview="{ toggle, active }">
						<button type="button" :disabled="fullscreen" :aria-pressed="active" class="zoom-select" @click="toggle">
							<span>{{ zoomOptions.find((option) => option.value === zoom)?.text || zoom }}</span>
							<VIcon small name="arrow_drop_down" :class="{ active }" />
						</button>
					</template>
				</VSelect>
			</div>
			<LivePreviewHeaderButton
				v-if="!presets"
				v-tooltip.bottom.start="$t('live_preview.change_size')"
				:active="!fullscreen"
				:disabled="!frameSrc || invalidUrl"
				@click="toggleFullscreen"
			>
				<VIcon name="devices" />
			</LivePreviewHeaderButton>
			<slot name="append-header" />
			<LivePreviewHeaderButton
				v-if="showFieldsToggle || (builder && siteBlockLayer?.hasBlocks)"
				v-tooltip.bottom.start="$t('toggle_fields_panel')"
				:active="!sidebarCollapsed"
				@click="emit('update:sidebarCollapsed', !sidebarCollapsed)"
			>
				<VIcon :name="sidebarCollapsed ? 'right_panel_open' : 'right_panel_close'" outline />
			</LivePreviewHeaderButton>
		</div>

		<VInfo v-if="!frameSrc" :title="$t('no_url')" icon="edit_square" center>
			{{ $t('no_url_copy') }}
		</VInfo>

		<VInfo v-else-if="invalidUrl" :title="$t('invalid_url')" type="danger" icon="edit_square" center>
			{{ $t('invalid_url_copy') }}
		</VInfo>

		<div v-else-if="hasSidebar" class="content-split">
			<slot name="start-sidebar" />

			<SplitPanel
				:size="sidebarSize"
				:collapsed="sidebarCollapsed"
				:disabled="sidebarDisabled"
				primary="end"
				size-unit="px"
				collapsible
				:collapsed-size="0"
				:collapse-threshold="70"
				:min-size="SIDEBAR_MIN_SIZE"
				:max-size="540"
				:snap-points="[SIDEBAR_DEFAULT_SIZE]"
				:snap-threshold="6"
				:transition-duration="125"
				divider-hit-area="4px"
				class="split"
				@update:size="(size: number) => emit('update:sidebarSize', size)"
				@update:collapsed="
					(collapsed: boolean) => {
						emit('update:sidebarCollapsed', collapsed);
					}
				"
			>
				<template #start>
					<div ref="containerEl" class="container">
						<div class="iframe-view" :style="iframeViewStyle">
							<div ref="resizeHandle" class="resize-handle" :style="frameBoxStyle">
								<iframe
									id="frame"
									ref="frameEl"
									:src="frameSrc"
									:title="$t('live_preview.iframe_title')"
									@load="onIframeLoad"
								/>
								<slot name="overlay" :frame-el :frame-src :zoom />
								<SiteBlockLayer
									v-if="visualEditingEnabled && !overlayProvided"
									ref="site-block-layer"
									:frame-el="frameEl"
									:frame-src="frameSrc"
									:zoom
									:version="version"
									:show-editable-elements="showEditableElements"
									:can-use-draft="blocksCanUseDraft"
									:before-write="beforeBlockWrite"
									@saved="(data) => emit('saved', data)"
									@switch-version="onSwitchVersion"
									@blocks-saved="emit('blocksSaved')"
								/>
							</div>
						</div>
						<slot name="notifications" />
					</div>
				</template>
				<template #divider>
					<PrivateViewResizeHandle />
				</template>
				<template #end>
					<slot name="sidebar" />
				</template>
			</SplitPanel>
		</div>

		<div v-else class="body">
			<div v-if="builder" ref="builderStartEl" class="builder-panel start" />

			<div ref="containerEl" class="container">
				<div class="iframe-view" :style="iframeViewStyle">
					<div ref="resizeHandle" class="resize-handle" :style="frameBoxStyle">
						<iframe
							id="frame"
							ref="frameEl"
							:src="frameSrc"
							:title="$t('live_preview.iframe_title')"
							@load="onIframeLoad"
						/>
						<slot name="overlay" :frame-el :frame-src :zoom />
						<SiteBlockLayer
							v-if="visualEditingEnabled && !overlayProvided"
							ref="site-block-layer"
							:frame-el="frameEl"
							:frame-src="frameSrc"
							:zoom
							:version="version"
							:show-editable-elements="showEditableElements"
							:can-use-draft="blocksCanUseDraft"
							:before-write="beforeBlockWrite"
							:panels="builderPanels"
							@open-fields="emit('update:sidebarCollapsed', false)"
							@saved="(data) => emit('saved', data)"
							@switch-version="onSwitchVersion"
							@blocks-saved="emit('blocksSaved')"
						/>
					</div>
				</div>
				<slot name="notifications" />
			</div>

			<div v-if="builder" v-show="!sidebarCollapsed" ref="builderEndEl" class="builder-panel end" />
		</div>
	</div>
</template>

<style>
#split-content {
	background-color: var(--theme--background-subdued);
}
</style>

<style scoped lang="scss">
@use '@/styles/mixins';

.live-preview {
	--preview--color: var(--theme--navigation--modules--button--foreground-hover, #fff);
	--preview--color-disabled: color-mix(
		in srgb,
		var(--theme--navigation--modules--background),
		var(--preview--color) 50%
	);
	--preview--header--background-color: var(--theme--navigation--modules--background);
	--preview--header--border-width: var(--theme--navigation--modules--border-width);
	--preview--header--border-color: var(--theme--navigation--modules--border-color);
	--preview--header--height: 2.75rem;

	container-type: inline-size;
	inline-size: 100%;
	block-size: 100%;
	overflow: hidden;

	&.header-expanded {
		--preview--header--height: var(--header-bar-height);

		.header {
			padding-inline: 1rem;
		}
	}

	&.full-width .header {
		@include mixins.breakpoint-up('sm') {
			padding-inline: 1rem;
		}

		@include mixins.breakpoint-up('lg') {
			padding-inline: calc(1rem - var(--theme--border-width));
		}
	}

	.header {
		--focus-ring-color: var(--theme--navigation--modules--button--foreground);

		inline-size: 100%;
		color: var(--preview--color);
		background-color: var(--preview--header--background-color);
		border-block-end: var(--preview--header--border-width) solid var(--preview--header--border-color);
		block-size: var(--preview--header--height);
		display: flex;
		align-items: center;
		z-index: 10;
		gap: 0.375rem;
		padding-inline: 1rem;
		transition: block-size var(--medium) var(--transition);

		@include mixins.breakpoint-up('sm') {
			padding-inline: 0.75rem;
		}

		.group {
			display: contents;
		}

		.url {
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
			color: var(--preview--color);

			&.disabled {
				color: var(--preview--color-disabled);
			}

			&.clickable {
				cursor: pointer;
			}

			.activator {
				display: flex;
				align-items: center;
				min-inline-size: 0;
				padding-inline: 0.25rem;

				.v-icon {
					inset-block-start: 0.0625rem;
				}
			}
		}

		.spacer {
			flex: 1;
		}

		.device-presets {
			display: flex;
			align-items: center;
			gap: 0.25rem;
		}

		.dimensions {
			display: flex;
			align-items: center;

			&.disabled {
				color: var(--preview--color-disabled);

				.zoom-select {
					cursor: not-allowed;
				}
			}

			.zoom-select {
				white-space: nowrap;
			}
		}

		input {
			border: none;
			inline-size: 2.8125rem;
			background-color: transparent;

			&:first-child {
				text-align: end;
			}
		}

		@container (max-width: 27rem) {
			.dimensions.disabled {
				display: none;
			}

			.group:has(~ .dimensions:not(.disabled)) {
				display: none;
			}
		}
	}

	.container {
		position: relative;
		inline-size: 100%;
		block-size: calc(100% - var(--preview--header--height));
		overflow: auto;
	}

	.body {
		display: flex;
		block-size: calc(100% - var(--preview--header--height));

		.container {
			flex: 1;
			min-inline-size: 0;
			block-size: 100%;
		}
	}

	// The visual editor's own panels, put here by the block layer (see SiteBlockLayer)
	.builder-panel {
		display: flex;
		flex-shrink: 0;

		&:not(:has(> *)) {
			display: none;
		}

		&.end {
			inline-size: 333px;

			> * {
				flex: 1;
				min-inline-size: 0;
			}

			background-color: var(--theme--sidebar--background);
			border-inline-start: var(--theme--sidebar--border-width) solid var(--theme--sidebar--border-color);
		}
	}

	&.device-presets .container {
		background-color: var(--theme--background-normal);
	}

	.content-split {
		display: flex;
		block-size: calc(100% - var(--preview--header--height));

		.split {
			flex: 1;
			min-inline-size: 0;
		}

		.container {
			block-size: 100%;
		}

		&:deep(.sp-divider) {
			z-index: 8;
		}
	}

	.iframe-view {
		inline-size: 100%;
		block-size: 100%;
		overflow: auto;
		display: grid;
		padding: 2.6875rem;

		#frame {
			inline-size: 100%;
			block-size: 100%;
			border: 0;
		}

		.resize-handle {
			overflow: hidden;
			box-shadow: 0 4px 12px -4px rgb(0 0 0 / 0.2);
		}
	}

	&.fullscreen .iframe-view {
		padding: 0;
	}
}

.dynamic {
	font-style: italic;
}
</style>
