<script setup lang="ts">
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed } from 'vue';
import type { ListSchema, RowInfo } from '../composables/use-block-lists';
import BlockOutlineList from './block-outline-list.vue';
import VNotice from '@/components/v-notice.vue';

const { lists } = defineProps<{
	lists: ListData[];
	rowInfo: Record<string, RowInfo>;
	selected: SelectRowData;
	saving: boolean;
	getSchema: (list: ListData) => ListSchema | null;
	getListLabel: (list: ListData) => string;
}>();

const emit = defineEmits<{
	select: [list: ListData, row: string];
	reorder: [list: ListData, rows: string[]];
	remove: [list: ListData, row: string];
	hover: [list: ListData | null, row: string | null];
	add: [list: ListData, collection: string];
}>();

const rootLists = computed(() =>
	lists.filter((list) => list.parent === null || !lists.some((l) => l.key === list.parent!.key)),
);
</script>

<template>
	<div class="block-outline">
		<VNotice v-if="rootLists.length === 0">{{ $t('visual_editor_no_block_lists') }}</VNotice>

		<BlockOutlineList
			v-for="list in rootLists"
			:key="list.key"
			:list
			:lists
			:row-info
			:selected
			:disabled="saving"
			:get-schema
			:get-list-label
			@select="(...args) => emit('select', ...args)"
			@reorder="(...args) => emit('reorder', ...args)"
			@remove="(...args) => emit('remove', ...args)"
			@hover="(...args) => emit('hover', ...args)"
			@add="(...args) => emit('add', ...args)"
		/>
	</div>
</template>

<style scoped lang="scss">
.block-outline {
	display: flex;
	flex-direction: column;
	gap: 12px;
}
</style>
