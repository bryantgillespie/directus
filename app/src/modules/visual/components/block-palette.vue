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

type PaletteItem = { collection: string; name: string; icon: string; owner: string | null; list: ListData };

/** The page's own lists, like Puck's component list; each shows the block types it takes */
const pageGroups = computed(() =>
	lists
		.filter((list) => !list.parent)
		.map((list) => ({
			list,
			label: getListLabel(list),
			afterLabel: selected?.key === list.key ? rowInfo[`${list.key}:${selected.row}`]?.label : null,
			items: toItems(list, null),
		})),
);

/**
 * Types that go inside blocks (cards, logos), each listed once however many blocks on the page take it.
 * A click adds to the selected block, or the one the selection sits in, else the first block that takes it.
 */
const childItems = computed(() => {
	const byCollection = new Map<string, PaletteItem>();

	for (const list of rankChildLists()) {
		const owner = rowInfo[`${list.parent!.key}:${list.parent!.row}`];
		const ownerName = owner ? (collectionsStore.getCollection(owner.collection)?.name ?? null) : null;

		for (const item of toItems(list, ownerName)) {
			if (!byCollection.has(item.collection)) byCollection.set(item.collection, item);
		}
	}

	return [...byCollection.values()];
});

/** The block a click on a child type adds to, when the selection picks one */
const childTarget = computed(() => {
	const near = lists.find((list) => list.parent && isNear(list));
	return near ? (rowInfo[`${near.parent!.key}:${near.parent!.row}`]?.label ?? null) : null;
});

/** Child lists, the ones at or under the selected block first */
function rankChildLists() {
	const children = lists.filter((list) => list.parent);
	return [...children.filter(isNear), ...children.filter((list) => !isNear(list))];
}

function isNear(list: ListData) {
	if (!selected) return false;
	if (list.key === selected.key) return true;
	return list.parent?.key === selected.key && list.parent.row === selected.row;
}

function toItems(list: ListData, owner: string | null): PaletteItem[] {
	return getCreatableCollections(list).flatMap((collection) => {
		const info = collectionsStore.getCollection(collection);
		return info ? [{ collection, name: info.name, icon: info.icon, owner, list }] : [];
	});
}
</script>

<template>
	<div class="block-palette">
		<VNotice v-if="lists.length === 0">{{ $t('visual_editor_no_block_lists') }}</VNotice>

		<template v-else>
			<p class="hint">{{ $t('visual_editor_palette_hint') }}</p>

			<section v-for="group in pageGroups" :key="group.list.key" class="group">
				<div class="group-header">
					<span class="group-label">{{ group.label }}</span>
					<span v-if="group.afterLabel" class="group-after">
						{{ $t('visual_editor_insert_after', { block: group.afterLabel }) }}
					</span>
				</div>

				<div class="grid">
					<button
						v-for="item in group.items"
						:key="item.collection"
						type="button"
						class="block"
						:disabled="saving"
						@pointerdown="onPointerDown($event, item.collection)"
						@click="onClick(item.list, item.collection)"
					>
						<VIcon :name="item.icon" small />
						<span class="name">{{ item.name }}</span>
						<VIcon class="add" name="add" x-small />
					</button>
				</div>
			</section>

			<section v-if="childItems.length > 0" class="group">
				<div class="group-header">
					<span class="group-label">{{ $t('visual_editor_palette_inside_blocks') }}</span>
					<span v-if="childTarget" class="group-after">
						{{ $t('visual_editor_insert_into', { block: childTarget }) }}
					</span>
				</div>

				<div class="grid">
					<button
						v-for="item in childItems"
						:key="item.collection"
						type="button"
						class="block"
						:disabled="saving"
						@pointerdown="onPointerDown($event, item.collection)"
						@click="onClick(item.list, item.collection)"
					>
						<VIcon :name="item.icon" small />
						<span class="name">{{ item.name }}</span>
						<span v-if="item.owner" class="owner">{{ item.owner }}</span>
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
