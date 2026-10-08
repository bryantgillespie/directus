<script setup lang="ts">
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed } from 'vue';
import Draggable from 'vuedraggable';
import type { ListSchema, RowInfo } from '../composables/use-block-lists';
import BlockOutlineList from './block-outline-list.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VListItemContent from '@/components/v-list-item-content.vue';
import VListItemIcon from '@/components/v-list-item-icon.vue';
import VListItem from '@/components/v-list-item.vue';
import VList from '@/components/v-list.vue';
import VMenu from '@/components/v-menu.vue';
import { useCollectionsStore } from '@/stores/collections';
import { hideDragImage } from '@/utils/hide-drag-image';

const { list, lists, rowInfo, selected, disabled, getSchema, getListLabel } = defineProps<{
	list: ListData;
	lists: ListData[];
	rowInfo: Record<string, RowInfo>;
	selected: SelectRowData;
	disabled: boolean;
	getSchema: (list: ListData) => ListSchema | null;
	getListLabel: (list: ListData) => string;
}>();

const emit = defineEmits<{
	select: [list: ListData, row: string];
	reorder: [list: ListData, rows: string[]];
	remove: [list: ListData, row: string];
	add: [list: ListData, collection: string];
	hover: [list: ListData | null, row: string | null];
}>();

const collectionsStore = useCollectionsStore();

const schema = computed(() => getSchema(list)!);

const allowedCollections = computed(() =>
	schema.value.allowedCollections.map((collection) => collectionsStore.getCollection(collection)).filter((c) => !!c),
);

function getRow(row: string) {
	return rowInfo[`${list.key}:${row}`];
}

function getRowIcon(row: string) {
	const info = getRow(row);
	return (info && collectionsStore.getCollection(info.collection)?.meta?.icon) || 'label';
}

function getChildLists(row: string) {
	return lists.filter((child) => child.parent?.key === list.key && child.parent.row === row);
}

function isSelected(row: string) {
	return selected?.key === list.key && selected.row === row;
}
</script>

<template>
	<div class="block-outline-list">
		<div class="list-header">
			<span class="list-label">{{ getListLabel(list) }}</span>

			<VMenu v-if="allowedCollections.length" show-arrow placement="bottom-end">
				<template #activator="{ toggle }">
					<button v-tooltip="$t('create_new')" class="add-button" :disabled type="button" @click="toggle">
						<VIcon name="add" small />
					</button>
				</template>

				<VList>
					<VListItem
						v-for="collection in allowedCollections"
						:key="collection.collection"
						clickable
						@click="emit('add', list, collection.collection)"
					>
						<VListItemIcon><VIcon :name="collection.icon" /></VListItemIcon>
						<VListItemContent>{{ collection.name }}</VListItemContent>
					</VListItem>
				</VList>
			</VMenu>
		</div>

		<Draggable
			:model-value="list.rows"
			:item-key="(row: string) => row"
			:set-data="hideDragImage"
			:disabled
			v-bind="{ 'force-fallback': true }"
			handle=".drag-handle"
			class="rows"
			@update:model-value="emit('reorder', list, $event)"
		>
			<template #item="{ element: row }">
				<div class="row-wrapper">
					<div
						class="row"
						:class="{ selected: isSelected(row) }"
						@click="emit('select', list, row)"
						@mouseenter="emit('hover', list, row)"
						@mouseleave="emit('hover', null, null)"
					>
						<VIcon class="drag-handle" name="drag_indicator" small @click.stop />
						<VIcon :name="getRowIcon(row)" small />
						<span class="row-label">{{ getRow(row)?.label ?? `#${row}` }}</span>
						<button
							v-tooltip="$t('delete_label')"
							class="row-action"
							:disabled
							type="button"
							@click.stop="emit('remove', list, row)"
						>
							<VIcon name="delete" small />
						</button>
					</div>

					<div v-if="getChildLists(row).length" class="children">
						<BlockOutlineList
							v-for="child in getChildLists(row)"
							:key="child.key"
							:list="child"
							:lists
							:row-info
							:selected
							:disabled
							:get-schema
							:get-list-label
							@select="(...args) => emit('select', ...args)"
							@reorder="(...args) => emit('reorder', ...args)"
							@remove="(...args) => emit('remove', ...args)"
							@add="(...args) => emit('add', ...args)"
							@hover="(...args) => emit('hover', ...args)"
						/>
					</div>
				</div>
			</template>
		</Draggable>
	</div>
</template>

<style scoped lang="scss">
.list-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding-block: 4px;
	color: var(--theme--foreground-subdued);
	font-size: 12px;
	font-weight: 600;
	text-transform: uppercase;
	letter-spacing: 0.05em;
}

.add-button,
.row-action {
	display: inline-flex;
	padding: 2px;
	border-radius: var(--theme--border-radius);
	color: var(--theme--foreground-subdued);
	cursor: pointer;

	&:hover {
		color: var(--theme--foreground);
		background-color: var(--theme--background-accent);
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
}

.row {
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 4px 6px;
	border-radius: var(--theme--border-radius);
	cursor: pointer;

	&:hover {
		background-color: var(--theme--background-normal);
	}

	&.selected {
		background-color: var(--theme--primary-background);
		color: var(--theme--primary);
	}

	.row-action {
		margin-inline-start: auto;
		opacity: 0;
	}

	&:hover .row-action,
	&.selected .row-action {
		opacity: 1;
	}
}

.row-label {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.drag-handle {
	cursor: grab;
	color: var(--theme--foreground-subdued);
}

.children {
	margin-inline-start: 12px;
	padding-inline-start: 8px;
	border-inline-start: var(--theme--border-width) solid var(--theme--border-color-subdued);
}
</style>
