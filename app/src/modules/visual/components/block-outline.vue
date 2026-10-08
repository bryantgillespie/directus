<script setup lang="ts">
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed, ref } from 'vue';
import type { ListSchema, RowInfo } from '../composables/use-block-lists';
import BlockOutlineList from './block-outline-list.vue';
import VNotice from '@/components/v-notice.vue';
import OverlayItem from '@/views/private/components/overlay-item.vue';

const { lists, selected } = defineProps<{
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
	insert: [list: ListData, collection: string, edits: Record<string, any>, index: number];
}>();

const rootLists = computed(() =>
	lists.filter((list) => list.parent === null || !lists.some((l) => l.key === list.parent!.key)),
);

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
	const selectedIndex = selected?.key === list.key ? list.rows.indexOf(selected.row) : -1;
	const index = selectedIndex === -1 ? list.rows.length : selectedIndex + 1;

	emit('insert', list, collection, edits, index);
	creating.value = null;
}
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
			@add="onAdd"
		/>

		<OverlayItem
			v-if="creating"
			v-model:active="creatingActive"
			overlay="drawer"
			:collection="creating.collection"
			primary-key="+"
			@input="onCreated"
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
