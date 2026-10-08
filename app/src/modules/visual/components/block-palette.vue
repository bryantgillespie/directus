<script setup lang="ts">
import type { ListData } from '@directus/visual-editing/types';
import { computed } from 'vue';
import type { ListSchema, RowInfo } from '../composables/use-block-lists';
import VIcon from '@/components/v-icon/v-icon.vue';
import VNotice from '@/components/v-notice.vue';
import { useCollectionsStore } from '@/stores/collections';

const { list, selectedRow, rowInfo, getSchema } = defineProps<{
	/** The list new blocks go into: the selected block's list, or the first one on the page */
	list: ListData | null;
	selectedRow: string | null;
	rowInfo: Record<string, RowInfo>;
	saving: boolean;
	getSchema: (list: ListData) => ListSchema | null;
	getListLabel: (list: ListData) => string;
}>();

const emit = defineEmits<{
	add: [list: ListData, collection: string];
}>();

const collectionsStore = useCollectionsStore();

const collections = computed(() => {
	if (!list) return [];

	return getSchema(list)!
		.allowedCollections.map((collection) => collectionsStore.getCollection(collection))
		.filter((collection) => !!collection);
});

const afterLabel = computed(() => (list && selectedRow ? rowInfo[`${list.key}:${selectedRow}`]?.label : null));
</script>

<template>
	<div class="block-palette">
		<VNotice v-if="!list">{{ $t('visual_editor_no_block_lists') }}</VNotice>

		<template v-else>
			<p class="target">
				{{
					afterLabel
						? $t('visual_editor_insert_after', { list: getListLabel(list), block: afterLabel })
						: $t('visual_editor_insert_into', { list: getListLabel(list) })
				}}
			</p>

			<div class="grid">
				<button
					v-for="collection in collections"
					:key="collection.collection"
					type="button"
					class="block"
					:disabled="saving"
					@click="emit('add', list, collection.collection)"
				>
					<VIcon :name="collection.icon" small />
					<span class="name">{{ collection.name }}</span>
					<VIcon class="add" name="add" x-small />
				</button>
			</div>
		</template>
	</div>
</template>

<style scoped lang="scss">
.target {
	margin-block-end: 12px;
	color: var(--theme--foreground-subdued);
	font-size: 13px;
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
	cursor: pointer;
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
