<script setup lang="ts">
import type { PrimaryKey } from '@directus/types';
import { getEndpoint } from '@directus/utils';
import { computed, ref, watch } from 'vue';
import api from '@/api';
import VButton from '@/components/v-button.vue';
import VForm from '@/components/v-form/v-form.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import { useCollectionsStore } from '@/stores/collections';
import { unexpectedError } from '@/utils/unexpected-error';

const { collection, primaryKey, saving } = defineProps<{
	collection: string;
	primaryKey: PrimaryKey;
	title: string;
	parentTitle?: string | null;
	saving: boolean;
}>();

const emit = defineEmits<{
	preview: [changes: Record<string, any>];
	save: [edits: Record<string, any>];
	back: [];
}>();

const collectionsStore = useCollectionsStore();

const item = ref<Record<string, any> | null>(null);
const edits = ref<Record<string, any>>({});
const loading = ref(false);

const icon = computed(() => collectionsStore.getCollection(collection)?.meta?.icon ?? 'label');
const hasEdits = computed(() => Object.keys(edits.value).length > 0);

watch(() => [collection, primaryKey], load, { immediate: true });

watch(edits, (changes) => emit('preview', changes), { deep: true });

// The site re-renders with the saved values, so the form starts over from them
watch(
	() => saving,
	(isSaving, wasSaving) => {
		if (wasSaving && !isSaving) load();
	},
);

async function load() {
	loading.value = true;
	edits.value = {};

	try {
		const response = await api.get(`${getEndpoint(collection)}/${encodeURIComponent(primaryKey)}`);
		item.value = response.data.data;
	} catch (error) {
		unexpectedError(error);
	} finally {
		loading.value = false;
	}
}

function discard() {
	edits.value = {};
}
</script>

<template>
	<div class="block-fields">
		<div class="panel-header">
			<div class="breadcrumb">
				<button v-if="parentTitle" type="button" class="parent" @click="emit('back')">{{ parentTitle }}</button>
				<VIcon v-if="parentTitle" name="chevron_right" x-small />
				<VIcon :name="icon" small />
				<span class="title">{{ title }}</span>
			</div>
		</div>

		<div class="form">
			<VForm
				:key="`${collection}:${primaryKey}`"
				v-model="edits"
				:collection
				:primary-key
				:initial-values="item"
				:loading
				:disabled="saving"
			/>
		</div>

		<div v-if="hasEdits" class="footer">
			<VButton secondary small :disabled="saving" @click="discard">{{ $t('discard_changes') }}</VButton>
			<VButton small :loading="saving" @click="emit('save', edits)">{{ $t('save') }}</VButton>
		</div>
	</div>
</template>

<style scoped lang="scss">
.block-fields {
	display: flex;
	flex-direction: column;
	block-size: 100%;
	background-color: var(--theme--sidebar--background);
	font-family: var(--theme--sidebar--font-family);
}

.panel-header {
	padding: 12px var(--sidebar-section-content-padding, 16px);
	border-block-end: var(--theme--border-width) solid var(--theme--border-color-subdued);
}

.breadcrumb {
	display: flex;
	align-items: center;
	gap: 6px;
	min-inline-size: 0;
	color: var(--theme--foreground-subdued);

	.parent {
		flex-shrink: 1;
		min-inline-size: 0;
		max-inline-size: 50%;
		overflow: hidden;
		color: var(--theme--foreground-subdued);
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;

		&:hover {
			color: var(--theme--foreground);
		}
	}

	.title {
		overflow: hidden;
		color: var(--theme--foreground);
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
}

.form {
	flex: 1;
	overflow-y: auto;
	padding: 16px var(--sidebar-section-content-padding, 16px) 32px;
}

.footer {
	display: flex;
	justify-content: flex-end;
	gap: 8px;
	padding: 12px var(--sidebar-section-content-padding, 16px);
	border-block-start: var(--theme--border-width) solid var(--theme--border-color-subdued);
}
</style>
