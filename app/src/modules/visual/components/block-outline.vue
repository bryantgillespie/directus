<script setup lang="ts">
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed, ref } from 'vue';
import type { ListSchema, RowInfo } from '../composables/use-block-lists';
import BlockOutlineList from './block-outline-list.vue';
import VButton from '@/components/v-button.vue';
import VCardActions from '@/components/v-card-actions.vue';
import VCardText from '@/components/v-card-text.vue';
import VCardTitle from '@/components/v-card-title.vue';
import VCard from '@/components/v-card.vue';
import VDialog from '@/components/v-dialog.vue';
import VNotice from '@/components/v-notice.vue';
import OverlayItem from '@/views/private/components/overlay-item.vue';

const { lists, rowInfo, selected } = defineProps<{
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
	insert: [list: ListData, collection: string, edits: Record<string, any>, index: number];
}>();

const rootLists = computed(() =>
	lists.filter((list) => list.parent === null || !lists.some((l) => l.key === list.parent!.key)),
);

const removing = ref<{ list: ListData; row: string } | null>(null);

const removingLabel = computed(() => {
	if (!removing.value) return null;
	return rowInfo[`${removing.value.list.key}:${removing.value.row}`]?.label ?? null;
});

const removeDialogActive = computed({
	get: () => removing.value !== null,
	set: (active) => {
		if (!active) removing.value = null;
	},
});

function confirmRemove() {
	if (!removing.value) return;
	emit('remove', removing.value.list, removing.value.row);
	removing.value = null;
}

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
			@remove="(list, row) => (removing = { list, row })"
			@add="onAdd"
		/>

		<VDialog v-model="removeDialogActive" @esc="removing = null" @apply="confirmRemove">
			<VCard>
				<VCardTitle>{{ $t('visual_editor_delete_block') }}</VCardTitle>
				<VCardText>{{ $t('visual_editor_delete_block_copy', { block: removingLabel ?? $t('item') }) }}</VCardText>
				<VCardActions>
					<VButton secondary @click="removing = null">{{ $t('cancel') }}</VButton>
					<VButton kind="danger" @click="confirmRemove">{{ $t('delete_label') }}</VButton>
				</VCardActions>
			</VCard>
		</VDialog>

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
