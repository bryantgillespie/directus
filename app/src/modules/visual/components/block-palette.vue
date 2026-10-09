<script setup lang="ts">
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed } from 'vue';
import type { RowInfo } from '../composables/use-block-lists';
import VIcon from '@/components/v-icon/v-icon.vue';
import VNotice from '@/components/v-notice.vue';
import { useCollectionsStore } from '@/stores/collections';

const { lists, selected, rowInfo, saving, getCreatableCollections, getListLabel } = defineProps<{
	lists: ListData[];
	selected: SelectRowData;
	rowInfo: Record<string, RowInfo>;
	saving: boolean;
	getCreatableCollections: (list: ListData) => string[];
	getListLabel: (list: ListData) => string;
}>();

const emit = defineEmits<{
	add: [list: ListData, collection: string];
	dragStart: [collection: string, event: PointerEvent];
}>();

const DRAG_THRESHOLD = 4;

let dragged = false;

/** Past a few pixels a press becomes a drag onto the canvas, otherwise it's a click that adds the block */
function onPointerDown(event: PointerEvent, collection: string) {
	if (event.button !== 0 || saving) return;

	const button = event.currentTarget as HTMLElement;
	const start = { x: event.clientX, y: event.clientY };
	dragged = false;

	// Keeps pointer events coming here while the pointer is over the site's frame
	button.setPointerCapture(event.pointerId);

	const onMove = (moveEvent: PointerEvent) => {
		if (Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) < DRAG_THRESHOLD) return;

		dragged = true;
		cleanup();
		emit('dragStart', collection, moveEvent);
	};

	const cleanup = () => {
		button.removeEventListener('pointermove', onMove);
		button.removeEventListener('pointerup', cleanup);
		button.removeEventListener('pointercancel', cleanup);
	};

	button.addEventListener('pointermove', onMove);
	button.addEventListener('pointerup', cleanup);
	button.addEventListener('pointercancel', cleanup);
}

function onClick(list: ListData, collection: string) {
	if (dragged) {
		dragged = false;
		return;
	}

	emit('add', list, collection);
}

const collectionsStore = useCollectionsStore();

/** Every list on the page with the block types it takes, like Puck's component list */
const groups = computed(() =>
	lists.map((list) => {
		const parentLabel = list.parent ? rowInfo[`${list.parent.key}:${list.parent.row}`]?.label : null;
		const afterLabel = selected?.key === list.key ? rowInfo[`${list.key}:${selected.row}`]?.label : null;

		return {
			list,
			label: parentLabel ? `${getListLabel(list)} · ${parentLabel}` : getListLabel(list),
			afterLabel,
			collections: getCreatableCollections(list)
				.map((collection) => collectionsStore.getCollection(collection))
				.filter((collection) => !!collection),
		};
	}),
);
</script>

<template>
	<div class="block-palette">
		<VNotice v-if="groups.length === 0">{{ $t('visual_editor_no_block_lists') }}</VNotice>

		<template v-else>
			<p class="hint">{{ $t('visual_editor_palette_hint') }}</p>

			<section v-for="group in groups" :key="group.list.key" class="group">
				<div class="group-header">
					<span class="group-label">{{ group.label }}</span>
					<span v-if="group.afterLabel" class="group-after">
						{{ $t('visual_editor_insert_after', { block: group.afterLabel }) }}
					</span>
				</div>

				<div class="grid">
					<button
						v-for="collection in group.collections"
						:key="collection.collection"
						type="button"
						class="block"
						:disabled="saving"
						@pointerdown="onPointerDown($event, collection.collection)"
						@click="onClick(group.list, collection.collection)"
					>
						<VIcon :name="collection.icon" small />
						<span class="name">{{ collection.name }}</span>
						<VIcon class="add" name="add" x-small />
					</button>
				</div>
			</section>
		</template>
	</div>
</template>

<style scoped lang="scss">
.hint {
	margin-block-end: 16px;
	color: var(--theme--foreground-subdued);
	font-size: 13px;
}

.group + .group {
	margin-block-start: 20px;
}

.group-header {
	display: flex;
	flex-direction: column;
	gap: 2px;
	margin-block-end: 8px;
}

.group-label {
	color: var(--theme--foreground-subdued);
	font-size: 12px;
	font-weight: 600;
	letter-spacing: 0.05em;
	text-transform: uppercase;
}

.group-after {
	color: var(--theme--foreground-subdued);
	font-size: 12px;
}

.grid {
	display: grid;
	gap: 6px;
}

.block {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 8px 10px;
	border: var(--theme--border-width) solid var(--theme--border-color-subdued);
	border-radius: var(--theme--border-radius);
	background-color: var(--theme--background);
	color: var(--theme--foreground);
	text-align: start;
	cursor: grab;
	touch-action: none;
	transition:
		border-color var(--fast) var(--transition),
		background-color var(--fast) var(--transition);

	.name {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.add {
		color: var(--theme--foreground-subdued);
		opacity: 0;
	}

	&:hover:not(:disabled) {
		border-color: var(--theme--primary);
		background-color: var(--theme--primary-background);

		.add {
			opacity: 1;
		}
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
}
</style>
