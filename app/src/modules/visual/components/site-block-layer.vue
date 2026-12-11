<script setup lang="ts">
import { VERSION_KEY_DRAFT } from '@directus/constants';
import type { ContentVersion, PrimaryKey } from '@directus/types';
import { computed, provide, ref, toRef, useTemplateRef, watch } from 'vue';
import VDrawer from '@/components/v-drawer.vue';
import BlockFields from '@/modules/visual/components/block-fields.vue';
import BlockRemoveDialog from '@/modules/visual/components/block-remove-dialog.vue';
import EditingLayer from '@/modules/visual/components/editing-layer.vue';
import { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { BLOCK_TYPE_INFO } from '@/modules/visual/composables/use-block-type-info';
import { useSiteBlocks } from '@/modules/visual/composables/use-site-blocks';

/**
 * The live preview's editing layer with the visual editor's block controls: moving, duplicating, removing and
 * editing a page's blocks on the site, saved through the page's draft. A block's fields open in a drawer.
 */
const props = defineProps<{
	frameSrc: string;
	frameEl?: HTMLIFrameElement;
	zoom?: number;
	version: Pick<ContentVersion, 'key' | 'name'> | null;
	showEditableElements?: boolean;
	/** Whether the preview can show the draft, so the first edit on the published page moves to it */
	canUseDraft?: boolean;
	/** Runs before each block save, e.g. so the item form's own unsaved edits reach the draft first */
	beforeWrite?: () => Promise<unknown>;
}>();

const emit = defineEmits<{
	saved: [data: { collection: string; primaryKey: PrimaryKey }];
	switchVersion: [key: ContentVersion['key'], onSwitched: () => void];
	/** A block change was saved into the page's draft */
	blocksSaved: [];
}>();

const editingLayer = useTemplateRef<InstanceType<typeof EditingLayer>>('editing-layer');

const blocks = useBlockLists({
	version: toRef(props, 'version'),
	canUseDraft: computed(() => props.canUseDraft ?? false),
	switchToDraft: () => new Promise<void>((resolve) => emit('switchVersion', VERSION_KEY_DRAFT, resolve)),
	beforeWrite: () => props.beforeWrite?.() ?? Promise.resolve(),
	onSaved: (list) => {
		editingLayer.value?.sendSaved({ key: list.key, collection: list.collection, item: list.item, payload: {} });
		emit('blocksSaved');
	},
});

provide(BLOCK_TYPE_INFO, blocks.getTypeInfo);

const drawerOpen = ref(false);

const site = useSiteBlocks({
	blocks,
	editingLayer,
	version: toRef(props, 'version'),
	pageTitle: ref(null),
	openRow: () => (drawerOpen.value = true),
});

const target = site.blockTarget;

// The drawer follows the selection, and closes with it
watch(target, (value) => {
	if (!value) drawerOpen.value = false;
});
</script>

<template>
	<EditingLayer
		ref="editing-layer"
		:frame-src
		:frame-el
		:zoom
		:show-editable-elements
		:version
		:is-block-collection="blocks.isBlockCollection"
		:edit-in-panel="site.editInPanel"
		:json-field="blocks.getJsonField"
		:save-to-version="(collection, item, edits) => blocks.updateItem({ key: '', collection, item }, edits)"
		@lists="site.onSiteLists"
		@select-row="site.onSiteSelectRow"
		@move-row="site.onSiteMoveRow"
		@remove-row="site.onSiteRemoveRow"
		@duplicate-row="site.onSiteDuplicateRow"
		@row-to-context="site.onSiteRowToContext"
		@inline-edit="site.onSiteInlineEdit"
		@saved="(data) => emit('saved', data)"
		@switch-version="(key, onSwitched) => emit('switchVersion', key, onSwitched)"
	/>

	<VDrawer
		:model-value="drawerOpen && !!target"
		:title="target?.title ?? ''"
		:icon="target?.json?.icon ?? 'crop_square'"
		@cancel="drawerOpen = false"
		@update:model-value="(open: boolean) => (drawerOpen = open)"
	>
		<div class="drawer-content">
			<BlockFields
				v-if="target"
				:collection="target.collection"
				:primary-key="target.primaryKey"
				:title="target.title"
				:parent-title="target.parentTitle"
				:hidden-fields="target.hiddenFields"
				:field-definitions="target.json?.fields"
				:icon="target.json?.icon"
				:saving="blocks.saving.value"
				:saved-item="blocks.savedItem.value"
				:collab="false"
				:read="target.read"
				:save="target.save"
				@preview="(changes) => site.onFieldsPreview(target!, changes)"
				@back="target.back"
			/>
		</div>
	</VDrawer>

	<BlockRemoveDialog
		v-model="site.removeDialogActive.value"
		:label="site.removingLabel.value"
		@confirm="site.confirmRemove"
	/>
</template>

<style scoped>
.drawer-content {
	padding: var(--content-padding);
	padding-block-start: 0;
}
</style>
