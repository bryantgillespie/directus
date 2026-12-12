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

const {
	list,
	childLists,
	rowInfo,
	selected,
	disabled,
	expanded,
	depth = 0,
	getCreatableCollections,
	getListLabel,
	getRows,
} = defineProps<{
	list: ListData;
	/** How deep this list sits: the page's own blocks are 0, a block's buttons 1 */
	depth?: number;
	/** Rows whose nested lists are open, by "listKey:row" */
	expanded: Set<string>;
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
	toggle: [rowKey: string];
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

function hasChildren(row: string) {
	return childLists.has(`${list.key}:${row}`);
}

function isExpanded(row: string) {
	return expanded.has(`${list.key}:${row}`);
}

/** Rows line up whether or not they have a toggle, as long as one in the list does */
const showToggleColumn = computed(() => getRows(list).some(hasChildren));

function isSelected(row: string) {
	return selected?.key === list.key && selected.row === row;
}
</script>

<template>
	<div class="block-outline-list" :class="{ nested: depth > 0 }">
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
						:class="{ selected: isSelected(row), parent: depth === 0 }"
						@click="emit('select', list, row)"
						@mouseenter="emit('hover', list, row)"
						@mouseleave="emit('hover', null, null)"
					>
						<VIcon class="drag-handle" name="drag_indicator" small @click.stop />
						<button
							v-if="hasChildren(row)"
							class="toggle"
							:class="{ open: isExpanded(row) }"
							type="button"
							:aria-expanded="isExpanded(row)"
							:aria-label="isExpanded(row) ? $t('collapse') : $t('expand')"
							@click.stop="emit('toggle', `${list.key}:${row}`)"
						>
							<VIcon name="chevron_right" small />
						</button>
						<span v-else-if="showToggleColumn" class="toggle-space" />
						<VIcon class="row-icon" :name="getRowIcon(row)" small />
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

					<div v-if="hasChildren(row) && isExpanded(row)" class="children">
						<BlockOutlineList
							v-for="child in getChildLists(row)"
							:key="child.key"
							:list="child"
							:depth="depth + 1"
							:expanded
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
							@toggle="(rowKey) => emit('toggle', rowKey)"
						/>
					</div>
				</div>
			</template>
		</Draggable>
	</div>
</template>

<style scoped lang="scss">
/*
 * The page's own blocks lead: full-strength labels a reader scans as the page's sections. What sits inside a
 * block (its buttons, logos, cards) is quieter and hangs from it on a guide, under a small label of its own.
 */
.rows {
	display: flex;
	flex-direction: column;
	gap: 1px;
}

.list-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding-block: 0.25rem;
	padding-inline-start: 0.375rem;
	color: var(--theme--foreground-subdued);
	font-size: 0.75rem;
	font-weight: 600;
	text-transform: uppercase;
	letter-spacing: 0.05em;
}

.nested > .list-header {
	padding-block: 0.375rem 0.125rem;
	font-size: 0.6875rem;
	letter-spacing: 0.04em;
}

.add-button,
.row-action,
.toggle {
	display: inline-flex;
	padding: 0.125rem;
	border-radius: var(--theme--border-radius);
	color: var(--theme--foreground-subdued);
	cursor: pointer;

	&:hover {
		color: var(--theme--foreground);
		background-color: var(--theme--background-accent);
	}

	&:focus-visible {
		outline: var(--theme--border-width) solid var(--theme--primary);
		outline-offset: -1px;
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
}

.toggle {
	padding: 0;

	.v-icon {
		transition: transform var(--fast) var(--transition);
	}

	&.open .v-icon {
		transform: rotate(90deg);
	}
}

.toggle-space {
	flex-shrink: 0;
	inline-size: 18px;
}

.row {
	display: flex;
	align-items: center;
	gap: 0.25rem;
	min-block-size: 1.75rem;
	padding: 0.125rem 0.25rem;
	border-radius: var(--theme--border-radius);
	color: var(--theme--foreground);
	font-size: 0.8125rem;
	cursor: pointer;

	&.parent {
		min-block-size: 2rem;
		color: var(--theme--foreground-accent);
		font-size: 0.875rem;
		font-weight: 600;
	}

	.row-icon {
		margin-inline-end: 0.125rem;
		color: var(--theme--foreground-subdued);
	}

	&:hover {
		background-color: var(--theme--background-normal);
	}

	&.selected {
		background-color: var(--theme--primary-background);
		color: var(--theme--primary);

		.row-icon {
			color: var(--theme--primary);
		}
	}

	/* Handles and actions appear on the row being pointed at, so the list reads as full labels at rest */
	.row-actions {
		display: none;
		margin-inline-start: auto;
	}

	.drag-handle {
		opacity: 0;
	}

	&:hover,
	&:focus-within,
	&.selected {
		.row-actions {
			display: flex;
		}

		.drag-handle {
			opacity: 1;
		}
	}
}

.row-label {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.drag-handle {
	flex-shrink: 0;
	cursor: grab;
	color: var(--theme--foreground-subdued);
}

/* The guide drops from the parent's toggle, so each group reads as belonging to the row above it */
.children {
	margin-block-end: 0.5rem;
	margin-inline-start: 1.875rem;
	padding-inline-start: 0.375rem;
	border-inline-start: var(--theme--border-width) solid var(--theme--border-color-subdued);
}
</style>
