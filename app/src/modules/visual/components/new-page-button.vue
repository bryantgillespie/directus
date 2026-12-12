<script setup lang="ts">
import { VERSION_KEY_DRAFT } from '@directus/constants';
import type { Collection } from '@directus/types';
import { getFieldsFromTemplate } from '@directus/utils';
import { set } from 'lodash-es';
import { computed, ref } from 'vue';
import api from '@/api';
import VIcon from '@/components/v-icon/v-icon.vue';
import VListItemContent from '@/components/v-list-item-content.vue';
import VListItemIcon from '@/components/v-list-item-icon.vue';
import VListItem from '@/components/v-list-item.vue';
import VList from '@/components/v-list.vue';
import VMenu from '@/components/v-menu.vue';
import { useCollectionsStore } from '@/stores/collections';
import { usePermissionsStore } from '@/stores/permissions';
import { useSettingsStore } from '@/stores/settings';
import { parseUrl } from '@/utils/parse-url';
import { renderPlainStringTemplate } from '@/utils/render-string-template';
import { unexpectedError } from '@/utils/unexpected-error';
import LivePreviewHeaderButton from '@/views/private/components/live-preview-header-button.vue';
import OverlayItem from '@/views/private/components/overlay-item.vue';

/**
 * Creates a page from the visual editor: the collections whose preview opens on the site being edited, then the
 * new page's form. The editor then opens the new page on its draft, where its blocks can be added.
 */
const props = defineProps<{
	/** The site addresses the visual editor opens */
	siteUrls: string[];
}>();

const emit = defineEmits<{
	created: [url: string];
}>();

const collectionsStore = useCollectionsStore();
const permissionsStore = usePermissionsStore();
const settingsStore = useSettingsStore();

const baseUrl = computed(() => (settingsStore.settings?.preview_base_url ?? '').replace(/\/+$/, ''));

const collections = computed(() => {
	const origins = new Set(props.siteUrls.map((url) => parseUrl(url)?.origin).filter(Boolean));

	return collectionsStore.collections.filter((collection) => {
		const template = collection.meta?.preview_url;
		if (collection.meta?.singleton || !template || !permissionsStore.hasPermission(collection.collection, 'create'))
			return false;

		const blank = {};
		for (const field of getFieldsFromTemplate(template)) set(blank, field, '');
		const url = renderPreviewUrl(template, blank);
		return !!url && origins.has(parseUrl(url)?.origin);
	});
});

const retryEdits = ref<Record<string, any>>();
const creating = ref<Collection | null>(null);
const saving = ref(false);

const creatingActive = computed({
	get: () => creating.value !== null,
	set: (active) => {
		if (!active) creating.value = null;
	},
});

async function onCreate(edits: Record<string, any>) {
	const collection = creating.value;
	const template = collection?.meta?.preview_url;
	if (!collection || !template) return;

	creating.value = null;
	saving.value = true;

	try {
		// Just the fields the page's address is built from
		const fields = getFieldsFromTemplate(template).filter((field) => !field.startsWith('$'));

		const response = await api.post(`/items/${collection.collection}`, edits, {
			params: { fields: fields.length ? fields : undefined },
		});

		const url = renderPreviewUrl(template, response.data?.data ?? {});
		if (url) emit('created', url);
	} catch (error) {
		retryEdits.value = edits;
		creating.value = collection;
		unexpectedError(error);
	} finally {
		saving.value = false;
	}
}

/** A new page is a draft until published, so the editor opens it on its draft version */
function renderPreviewUrl(template: string, item: Record<string, any>) {
	const url = renderPlainStringTemplate(template, {
		...item,
		$version: VERSION_KEY_DRAFT,
		$preview_base_url: baseUrl.value,
	});

	return url ? (parseUrl(url.trim())?.href ?? null) : null;
}
</script>

<template>
	<VMenu v-if="collections.length" show-arrow placement="bottom-start">
		<template #activator="{ toggle }">
			<LivePreviewHeaderButton v-tooltip.bottom.end="$t('visual_editor_new_page')" :disabled="saving" @click="toggle">
				<VIcon name="note_add" outline />
			</LivePreviewHeaderButton>
		</template>

		<VList>
			<VListItem
				v-for="collection in collections"
				:key="collection.collection"
				clickable
				@click="
					retryEdits = undefined;
					creating = collection;
				"
			>
				<VListItemIcon><VIcon :name="collection.icon" /></VListItemIcon>
				<VListItemContent>{{ collection.name }}</VListItemContent>
			</VListItem>
		</VList>
	</VMenu>

	<OverlayItem
		v-if="creating"
		v-model:active="creatingActive"
		overlay="drawer"
		:collection="creating.collection"
		:edits="retryEdits"
		primary-key="+"
		@input="onCreate"
	/>
</template>
