<script setup lang="ts">
import type { ListData } from '@directus/visual-editing/types';
import { computed, onBeforeUnmount, ref } from 'vue';
import BuilderConversation from './builder-conversation.vue';
import AiMagicButton from '@/ai/components/ai-magic-button.vue';
import { useAiStore } from '@/ai/stores/use-ai';
import VIcon from '@/components/v-icon/v-icon.vue';
import BlockOutline from '@/modules/visual/components/block-outline.vue';
import BlockPalette from '@/modules/visual/components/block-palette.vue';
import type { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import {
	BUILDER_PANEL_DEFAULT_WIDTH,
	type BuilderTab,
	type useBuilderTabs,
} from '@/modules/visual/composables/use-builder-tabs';

/**
 * The page builder's left side: a rail of tabs, and a resizable panel with the block palette, the page's outline,
 * or the AI assistant (given by the `ai` slot). Shared by the visual editor and the full-width live preview.
 */
const props = defineProps<{
	tabs: ReturnType<typeof useBuilderTabs>;
	blocks: ReturnType<typeof useBlockLists>;
	/** A block type being dragged from the palette, shown under the pointer */
	paletteDrag: { label: string; x: number; y: number } | null;
}>();

const emit = defineEmits<{
	add: [list: ListData, collection: string];
	paletteDragStart: [collection: string, event: PointerEvent];
	select: [list: ListData, row: string];
	reorder: [list: ListData, rows: string[]];
	remove: [list: ListData, row: string];
	duplicate: [list: ListData, row: string];
	hover: [list: ListData | null, row: string | null];
}>();

const hoveredTab = ref<BuilderTab | null>(null);

const aiAvailable = computed(() => props.tabs.tabs.value.some((tab) => tab.value === 'ai'));

const focusListener = useAiStore().onFocusInput(() => {
	if (aiAvailable.value) props.tabs.open('ai');
});

onBeforeUnmount(focusListener.off);

/** Captures the pointer so the drag keeps going over the site's frame */
function onResizeStart(event: PointerEvent) {
	if (event.button !== 0) return;

	const handle = event.currentTarget as HTMLElement;
	const startX = event.clientX;
	const startWidth = props.tabs.width.value;
	handle.setPointerCapture(event.pointerId);

	const onMove = (moveEvent: PointerEvent) => {
		props.tabs.setWidth(startWidth + moveEvent.clientX - startX);
	};

	const onEnd = () => {
		handle.removeEventListener('pointermove', onMove);
		handle.removeEventListener('lostpointercapture', onEnd);
	};

	handle.addEventListener('pointermove', onMove);
	handle.addEventListener('lostpointercapture', onEnd);
}
</script>

<template>
	<nav class="rail">
		<button
			v-for="tab in tabs.tabs.value"
			:key="tab.value"
			v-tooltip.right="tab.label"
			type="button"
			class="rail-button"
			:class="{ active: tabs.isOpen(tab.value) }"
			:aria-label="tab.label"
			:aria-pressed="tabs.isOpen(tab.value)"
			@click="tabs.toggle(tab.value)"
			@mouseenter="hoveredTab = tab.value"
			@mouseleave="hoveredTab = null"
		>
			<AiMagicButton v-if="tab.value === 'ai'" class="ai-magic-button" :animate="hoveredTab === 'ai'" />
			<VIcon v-else :name="tab.icon" outline />
		</button>
	</nav>

	<div v-show="!tabs.collapsed.value" class="left-panel" :style="{ inlineSize: `${tabs.width.value}px` }">
		<template v-if="tabs.active.value === 'blocks' || tabs.active.value === 'outline'">
			<div class="panel-title">{{ tabs.tabs.value.find((tab) => tab.value === tabs.active.value)?.label }}</div>

			<div class="panel-content">
				<BlockPalette
					v-if="tabs.active.value === 'blocks'"
					:lists="blocks.lists.value"
					:selected="blocks.selected.value"
					:row-info="blocks.rowInfo.value"
					:saving="blocks.saving.value"
					:get-creatable-collections="blocks.getCreatableCollections"
					:get-list-label="blocks.getListLabel"
					@add="(list, collection) => emit('add', list, collection)"
					@drag-start="(collection, event) => emit('paletteDragStart', collection, event)"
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
					@select="(list, row) => emit('select', list, row)"
					@reorder="(list, rows) => emit('reorder', list, rows)"
					@remove="(list, row) => emit('remove', list, row)"
					@duplicate="(list, row) => emit('duplicate', list, row)"
					@hover="(list, row) => emit('hover', list, row)"
					@add="(list, collection) => emit('add', list, collection)"
				/>
			</div>
		</template>

		<div v-show="tabs.active.value === 'ai'" class="ai-outlet">
			<slot v-if="aiAvailable" name="ai"><BuilderConversation /></slot>
		</div>

		<div
			class="left-resize"
			role="separator"
			aria-orientation="vertical"
			@pointerdown="onResizeStart"
			@dblclick="tabs.setWidth(BUILDER_PANEL_DEFAULT_WIDTH)"
		/>
	</div>

	<Teleport to="body">
		<div
			v-if="paletteDrag"
			class="palette-ghost"
			:style="{ transform: `translate(${paletteDrag.x + 12}px, ${paletteDrag.y + 12}px)` }"
		>
			{{ paletteDrag.label }}
		</div>
	</Teleport>
</template>

<style scoped lang="scss">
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

.ai-outlet {
	block-size: 100%;
	inline-size: 100%;
}

.ai-magic-button {
	block-size: 1.25rem;
	inline-size: 1.25rem;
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
</style>
