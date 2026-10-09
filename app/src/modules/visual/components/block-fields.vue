<script setup lang="ts">
import type { PrimaryKey } from '@directus/types';
import { isEqual } from 'lodash-es';
import { computed, ref, watch } from 'vue';
import VButton from '@/components/v-button.vue';
import VForm from '@/components/v-form/v-form.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VNotice from '@/components/v-notice.vue';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { unexpectedError } from '@/utils/unexpected-error';

const {
	collection,
	primaryKey,
	savedItem = null,
	hiddenFields = [],
	read,
	save,
} = defineProps<{
	collection: string;
	primaryKey: PrimaryKey;
	title: string;
	parentTitle?: string | null;
	hiddenFields?: string[];
	saving: boolean;
	/** The last saved item; the form reloads only when it's this one */
	savedItem?: { collection: string; item: PrimaryKey; seq: number } | null;
	read: () => Promise<Record<string, any>>;
	save: (edits: Record<string, any>) => Promise<boolean>;
}>();

const emit = defineEmits<{
	preview: [changes: Record<string, any>];
	back: [];
}>();

const collectionsStore = useCollectionsStore();
const fieldsStore = useFieldsStore();

const fields = computed(() =>
	hiddenFields.length
		? fieldsStore.getFieldsForCollection(collection).filter((field) => !hiddenFields.includes(field.field))
		: undefined,
);

const item = ref<Record<string, any> | null>(null);
const edits = ref<Record<string, any>>({});
const loading = ref(false);
/** The item couldn't be read, e.g. it was deleted or the user can't access it */
const unavailable = ref(false);

const icon = computed(() => collectionsStore.getCollection(collection)?.meta?.icon ?? 'label');
const hasEdits = computed(() => Object.keys(edits.value).length > 0);

// Edits left behind when moving to another block are saved to the block they were made on
watch(
	() => [collection, primaryKey, save] as const,
	(_, previous) => {
		const pending = edits.value;
		if (previous && Object.keys(pending).length > 0) previous[2](pending);
		load();
	},
	{ immediate: true },
);

watch(edits, (changes) => emit('preview', changes), { deep: true });

// Starts over from the saved values, but not for saves elsewhere like a reorder or another block
watch(
	() => savedItem?.seq,
	() => {
		if (savedItem?.collection === collection && String(savedItem.item) === String(primaryKey)) load(true);
	},
);

async function load(keepEdits = false) {
	loading.value = true;
	unavailable.value = false;
	if (!keepEdits) edits.value = {};

	try {
		item.value = await read();
	} catch (error: any) {
		// A missing or forbidden item is a state of the panel, not an error to interrupt with
		const status = error?.response?.status;
		if (status === 403 || status === 404) unavailable.value = true;
		else unexpectedError(error);
	} finally {
		loading.value = false;
	}
}

function discard() {
	edits.value = {};
}

/** Typing during the save carries on: only values that are still what was sent count as saved */
async function onSave() {
	const sent = { ...edits.value };
	if (!(await save(sent))) return;

	edits.value = Object.fromEntries(Object.entries(edits.value).filter(([key, value]) => !isEqual(value, sent[key])));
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
			<VNotice v-if="unavailable" type="warning">{{ $t('visual_editor_item_unavailable') }}</VNotice>

			<VForm
				v-else
				:key="`${collection}:${primaryKey}`"
				v-model="edits"
				:collection
				:fields
				:primary-key
				:initial-values="item"
				:loading
			/>
		</div>

		<div v-if="hasEdits" class="footer">
			<VButton secondary small :disabled="saving" @click="discard">{{ $t('discard_changes') }}</VButton>
			<VButton small :loading="saving" @click="onSave">{{ $t('save') }}</VButton>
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
