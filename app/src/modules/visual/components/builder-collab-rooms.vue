<script setup lang="ts">
import type { ListData } from '@directus/visual-editing/types';
import BlockCollab from '@/modules/visual/components/block-collab.vue';
import type { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import type { useBuilderCollab } from '@/modules/visual/composables/use-builder-collab';

/** The page's rooms and a room per block on screen, for the live collaboration in `useBuilderCollab` */
defineProps<{
	collab: ReturnType<typeof useBuilderCollab>;
	root: ListData | null;
	blocks: ReturnType<typeof useBlockLists>;
}>();
</script>

<template>
	<BlockCollab
		v-if="root"
		:key="`${root.collection}:${root.item}:${collab.pageVersionId.value}`"
		:collection="root.collection"
		:item="root.item"
		:version="collab.pageVersionId.value"
		page
		:selected="false"
		@state="collab.setPageState"
		@saved="collab.presence.onSaved"
		@deleted="blocks.forgetVersions(root.collection, root.item)"
		@vue:unmounted="collab.setPageState(null)"
	/>

	<BlockCollab
		v-if="collab.otherPageRoom.value"
		:key="`${collab.otherPageRoom.value.collection}:${collab.otherPageRoom.value.item}:${collab.otherPageRoom.value.version}`"
		:collection="collab.otherPageRoom.value.collection"
		:item="collab.otherPageRoom.value.item"
		:version="collab.otherPageRoom.value.version"
		page
		:selected="false"
		@state="collab.setOtherPageState"
		@saved="collab.onOtherPageSaved"
		@vue:unmounted="collab.setOtherPageState(null)"
	/>

	<template v-if="!collab.blockRoomsOff.value">
		<BlockCollab
			v-for="room in collab.presence.rooms.value"
			:key="room.key"
			:collection="room.collection"
			:item="room.item"
			:scope="collab.blockScope.value"
			:selected="room.selected"
			@state="collab.presence.onState(room.key, $event)"
			@saved="collab.presence.onSaved"
			@vue:unmounted="collab.presence.onRemove(room.key)"
		/>
	</template>
</template>
