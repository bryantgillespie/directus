<script setup lang="ts">
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed, ref, watch } from 'vue';
import type { RowInfo } from '../composables/use-block-lists';
import BlockOutlineList from './block-outline-list.vue';
import VNotice from '@/components/v-notice.vue';

const { lists, selected } = defineProps<{
	lists: ListData[];
	rowInfo: Record<string, RowInfo>;
	selected: SelectRowData;
	saving: boolean;
	getCreatableCollections: (list: ListData) => string[];
	getRows: (list: ListData) => string[];
	getListLabel: (list: ListData) => string;
}>();

const emit = defineEmits<{
	select: [list: ListData, row: string];
	reorder: [list: ListData, rows: string[]];
	remove: [list: ListData, row: string];
	duplicate: [list: ListData, row: string];
	hover: [list: ListData | null, row: string | null];
	add: [list: ListData, collection: string];
}>();

const rootLists = computed(() =>
	lists.filter((list) => list.parent === null || !lists.some((l) => l.key === list.parent!.key)),
);

/** Lists nested under each row, keyed by "parentListKey:row", built once per change rather than per row */
const childLists = computed(() => {
	const map = new Map<string, ListData[]>();

	for (const list of lists) {
		if (!list.parent) continue;
		const key = `${list.parent.key}:${list.parent.row}`;
		map.set(key, [...(map.get(key) ?? []), list]);
	}

	return map;
});

/** Rows whose nested lists are open, by "listKey:row". Blocks start closed so the page's sections scan as one list. */
const expanded = ref(new Set<string>());

function toggle(rowKey: string) {
	const next = new Set(expanded.value);
	if (!next.delete(rowKey)) next.add(rowKey);
	expanded.value = next;
}

// The selection's branch opens wherever it was made (here or on the site), including the selected block itself
watch(
	() => [selected?.key, selected?.row, lists] as const,
	([key, row]) => {
		if (!key || row == null) return;

		const next = new Set(expanded.value);
		let rowKey: string | null = `${key}:${row}`;

		while (rowKey) {
			next.add(rowKey);
			const listKey: string = rowKey.slice(0, rowKey.lastIndexOf(':'));
			const parent: ListData["parent"] | undefined = lists.find((list) => list.key === listKey)?.parent;
			rowKey = parent ? `${parent.key}:${parent.row}` : null;
		}

		if (next.size !== expanded.value.size) expanded.value = next;
	},
	{ immediate: true },
);
</script>

<template>
	<div class="block-outline">
		<VNotice v-if="rootLists.length === 0">{{ $t('visual_editor_no_block_lists') }}</VNotice>

		<BlockOutlineList
			v-for="list in rootLists"
			:key="list.key"
			:list
			:child-lists
			:row-info
			:selected
			:disabled="saving"
			:get-creatable-collections
			:get-rows
			:get-list-label
			:expanded
			@toggle="toggle"
			@select="(...args) => emit('select', ...args)"
			@reorder="(...args) => emit('reorder', ...args)"
			@remove="(...args) => emit('remove', ...args)"
			@duplicate="(...args) => emit('duplicate', ...args)"
			@hover="(...args) => emit('hover', ...args)"
			@add="(...args) => emit('add', ...args)"
		/>
	</div>
</template>

<style scoped lang="scss">
.block-outline {
	display: flex;
	flex-direction: column;
	gap: 0.75rem;
}
</style>
