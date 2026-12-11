<script setup lang="ts">
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed } from 'vue';
import Draggable from 'vuedraggable';
import type { RowInfo } from '../composables/use-block-lists';
import { useBlockTypeInfo } from '../composables/use-block-type-info';
import BlockOutlineList from './block-outline-list.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VListItemContent from '@/components/v-list-item-content.vue';
import VListItemIcon from '@/components/v-list-item-icon.vue';
import VListItem from '@/components/v-list-item.vue';
import VList from '@/components/v-list.vue';
import VMenu from '@/components/v-menu.vue';
import { hideDragImage } from '@/utils/hide-drag-image';

const { list, childLists, rowInfo, selected, disabled, getCreatableCollections, getListLabel, getRows } = defineProps<{
	list: ListData;
	childLists: Map<string, ListData[]>;
	rowInfo: Record<string, RowInfo>;
	selected: SelectRowData;
	disabled: boolean;
	getCreatableCollections: (list: ListData) => string[];
	getRows: (list: ListData) => string[];
	getListLabel: (list: ListData) => string;
}>();

const emit = defineEmits<{
	select: [list: ListData, row: string];
	reorder: [list: ListData, rows: string[]];
	remove: [list: ListData, row: string];
	duplicate: [list: ListData, row: string];
	add: [list: ListData, collection: string];
	hover: [list: ListData | null, row: string | null];
}>();

const getTypeInfo = useBlockTypeInfo();

const allowedCollections = computed(() =>
	getCreatableCollections(list).flatMap((collection) => {
		const info = getTypeInfo(collection);
		return info ? [{ collection, ...info }] : [];
	}),
);

function getRow(row: string) {
	return rowInfo[`${list.key}:${row}`];
}

function getRowIcon(row: string) {
	const info = getRow(row);
	return (info && getTypeInfo(info.collection)?.icon) || 'label';
}

function getChildLists(row: string) {
	return childLists.get(`${list.key}:${row}`) ?? [];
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
			:model-value="getRows(list)"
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
						<span class="row-actions">
							<button
								v-tooltip="$t('duplicate')"
								class="row-action"
								:disabled
								type="button"
								@click.stop="emit('duplicate', list, row)"
							>
								<VIcon name="content_copy" small />
							</button>
							<button
								v-tooltip="$t('delete_label')"
								class="row-action"
								:disabled
								type="button"
								@click.stop="emit('remove', list, row)"
							>
								<VIcon name="delete" small />
							</button>
						</span>
					</div>

					<div v-if="childLists.has(`${list.key}:${row}`)" class="children">
						<BlockOutlineList
							v-for="child in getChildLists(row)"
							:key="child.key"
							:list="child"
							:child-lists
							:row-info
							:selected
							:disabled
							:get-creatable-collections
							:get-rows
							:get-list-label
							@select="(...args) => emit('select', ...args)"
							@reorder="(...args) => emit('reorder', ...args)"
							@remove="(...args) => emit('remove', ...args)"
							@duplicate="(...args) => emit('duplicate', ...args)"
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
	padding-block: 0.25rem;
	color: var(--theme--foreground-subdued);
	font-size: 0.75rem;
	font-weight: 600;
	text-transform: uppercase;
	letter-spacing: 0.05em;
}

.add-button,
.row-action {
	display: inline-flex;
	padding: 0.125rem;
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
	gap: 0.375rem;
	padding: 0.25rem 0.375rem;
	border-radius: var(--theme--border-radius);
	cursor: pointer;

	&:hover {
		background-color: var(--theme--background-normal);
	}

	&.selected {
		background-color: var(--theme--primary-background);
		color: var(--theme--primary);
	}

	.row-actions {
		display: flex;
		margin-inline-start: auto;
		opacity: 0;
	}

	&:hover .row-actions,
	&.selected .row-actions {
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
	margin-inline-start: 0.75rem;
	padding-inline-start: 0.5rem;
	border-inline-start: var(--theme--border-width) solid var(--theme--border-color-subdued);
}
</style>
