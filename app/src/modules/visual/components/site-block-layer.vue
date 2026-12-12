<script setup lang="ts">
import { VERSION_KEY_DRAFT } from '@directus/constants';
import type { ContentVersion, PrimaryKey } from '@directus/types';
import { computed, provide, ref, toRef, useTemplateRef, watch } from 'vue';
import VDrawer from '@/components/v-drawer.vue';
import BlockFields from '@/modules/visual/components/block-fields.vue';
import BlockRemoveDialog from '@/modules/visual/components/block-remove-dialog.vue';
import BuilderCollabRooms from '@/modules/visual/components/builder-collab-rooms.vue';
import BuilderLeftPanel from '@/modules/visual/components/builder-left-panel.vue';
import EditingLayer from '@/modules/visual/components/editing-layer.vue';
import { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { BLOCK_TYPE_INFO } from '@/modules/visual/composables/use-block-type-info';
import { useBuilderCollab } from '@/modules/visual/composables/use-builder-collab';
import { useBuilderTabs } from '@/modules/visual/composables/use-builder-tabs';
import { usePaletteDrag } from '@/modules/visual/composables/use-palette-drag';
import { useSiteBlocks } from '@/modules/visual/composables/use-site-blocks';
import { useServerStore } from '@/stores/server';
import OverlayItem from '@/views/private/components/overlay-item.vue';

/**
 * The live preview's editing layer with the visual editor's block controls: moving, duplicating, removing and
 * editing a page's blocks on the site, saved through the page's draft. A block's fields open in a drawer, or with
 * `panels` (the full-width preview) the visual editor's own panels sit beside the site: block palette, outline and
 * AI on the left, the selected block's or the page's fields on the right.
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
	/** Where the outline and the block fields go when the preview is wide enough to show them beside the site */
	panels?: { start: HTMLElement; end: HTMLElement } | null;
}>();

const emit = defineEmits<{
	saved: [data: { collection: string; primaryKey: PrimaryKey }];
	switchVersion: [key: ContentVersion['key'], onSwitched: () => void];
	/** A block change was saved into the page's draft */
	blocksSaved: [];
	openFields: [];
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
	openRow: () => {
		if (props.panels) emit('openFields');
		drawerOpen.value = true;
	},
});

const target = site.blockTarget;

// The drawer follows the selection, and closes with it
watch(target, (value) => {
	if (!value) drawerOpen.value = false;
});

const { creating, creatingActive, fieldsTarget } = site;

// The same rooms as the visual editor, so people here and there see each other's typing and saves
const collab = useBuilderCollab({
	blocks,
	rootList: site.rootList,
	version: toRef(props, 'version'),
	// The fields being edited here: the side panel's, or the drawer's while it's open
	fieldsTarget: computed(() => {
		if (props.panels) return fieldsTarget.value;
		return drawerOpen.value ? target.value : null;
	}),
	editingLayer,
	sendPreview: site.sendPreview,
});

const { presence, blockScope, blockRoomsOff } = collab;

/** A reloaded site shows saved values, so unsaved typing, others' and our own, goes to it again */
function onSiteLoad() {
	presence.resendPreviews();
	site.onSiteLoad();
}

const serverStore = useServerStore();
const hasBlocks = computed(() => blocks.lists.value.length > 0);

const builderTabs = useBuilderTabs({ hasBlocks, aiEnabled: computed(() => !!serverStore.info.ai_enabled) });

const { paletteDrag, onPaletteTarget, onPaletteDrop, onPaletteDragStart, cancelPaletteDrag } = usePaletteDrag({
	blocks,
	editingLayer,
	dropNewBlock: site.dropNewBlock,
});

watch(
	() => props.panels,
	(panels) => {
		if (!panels) cancelPaletteDrag();
	},
);

defineExpose({ hasBlocks, refreshSite: collab.refreshSite });
</script>

<template>
	<EditingLayer
		ref="editing-layer"
		:frame-src
		:refresh-site="collab.refreshSite"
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
		@site-load="onSiteLoad"
		@palette-target="onPaletteTarget"
		@palette-drop="onPaletteDrop"
		@inline-edit="(data) => presence.trackCommit(data, site.onSiteInlineEdit(data))"
		@inline-input="presence.onInlineInput"
		@saved="(data) => emit('saved', data)"
		@switch-version="(key, onSwitched) => emit('switchVersion', key, onSwitched)"
	/>

	<template v-if="panels">
		<Teleport v-if="builderTabs.tabs.value.length" :to="panels.start">
			<BuilderLeftPanel
				:tabs="builderTabs"
				:blocks
				:palette-drag="paletteDrag"
				@add="site.onAdd"
				@palette-drag-start="onPaletteDragStart"
				@select="site.onSelectRow"
				@reorder="site.onOutlineReorder"
				@remove="site.onRemoveRequest"
				@duplicate="blocks.duplicate"
				@hover="site.onOutlineHover"
			/>
		</Teleport>

		<Teleport v-if="hasBlocks" :to="panels.end">
			<BlockFields
				v-if="fieldsTarget"
				:key="blocks.draftGone.value"
				:collection="fieldsTarget.collection"
				:primary-key="fieldsTarget.primaryKey"
				:title="fieldsTarget.title"
				:parent-title="fieldsTarget.parentTitle"
				:hidden-fields="fieldsTarget.hiddenFields"
				:field-definitions="fieldsTarget.json?.fields"
				:icon="fieldsTarget.json?.icon"
				:saving="blocks.saving.value"
				:saved-item="blocks.savedItem.value"
				:version-key="version?.key"
				:scope="blockScope"
				:json-list="fieldsTarget.json?.list"
				:collab="!blockRoomsOff"
				:read="fieldsTarget.read"
				:save="fieldsTarget.save"
				@preview="(changes) => site.onFieldsPreview(fieldsTarget!, changes)"
				@focusin="site.onFieldsFocus"
				@back="fieldsTarget.back"
			/>
		</Teleport>
	</template>

	<VDrawer
		v-else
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
				:version-key="version?.key"
				:scope="blockScope"
				:json-list="target.json?.list"
				:collab="!blockRoomsOff"
				:read="target.read"
				:save="target.save"
				@preview="(changes) => site.onFieldsPreview(target!, changes)"
				@focusin="site.onFieldsFocus"
				@back="target.back"
			/>
		</div>
	</VDrawer>

	<BuilderCollabRooms :collab :root="site.rootList.value" :blocks />

	<BlockRemoveDialog
		v-model="site.removeDialogActive.value"
		:label="site.removingLabel.value"
		@confirm="site.confirmRemove"
	/>

	<OverlayItem
		v-if="creating"
		v-model:active="creatingActive"
		overlay="drawer"
		:collection="creating.collection"
		primary-key="+"
		@input="site.onCreated"
	/>
</template>

<style scoped>
.drawer-content {
	padding: var(--content-padding);
	padding-block-start: 0;
}
</style>
