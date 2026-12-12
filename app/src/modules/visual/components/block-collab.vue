<script setup lang="ts">
import type { PrimaryKey } from '@directus/types';
import { computed, ref, toRef, watch } from 'vue';
import { useCollab } from '@/composables/use-collab';
import type { BlockRoomState } from '@/modules/visual/composables/use-block-presence';
import type { ContentVersionMaybeNew } from '@/types/versions';

/**
 * Joins a block's collab room, so the editor knows who else is on the block and sees their unsaved
 * changes as they type. Renders nothing.
 */
const props = defineProps<{
	collection: string;
	item: PrimaryKey;
	selected: boolean;
	page?: boolean;
	/** The page's draft, whose room hears every save to it, block changes included */
	version?: PrimaryKey | null;
	/** The page's draft a block is edited in, so its typing stays apart from the published block's room */
	scope?: PrimaryKey | null;
}>();

const emit = defineEmits<{
	state: [state: BlockRoomState];
	saved: [];
	deleted: [];
}>();

const initialValues = ref<Record<string, any> | null>(null);
const edits = ref<Record<string, any>>({});

const { users, focused, connectionId, collabContext } = useCollab(
	toRef(props, 'collection'),
	toRef(props, 'item'),
	computed(() => (props.version ? ({ id: props.version } as ContentVersionMaybeNew) : null)),
	initialValues,
	edits,
	async () => {
		// A draft's block rooms are told which fields its saves cleared, so others' unsaved typing stays
		if (!props.scope && !props.page && Object.keys(edits.value).length) edits.value = {};

		emit('saved');
	},
	undefined,
	{
		focusItem: toRef(props, 'selected'),
		// A block deleted elsewhere just drops out of the page on the next refresh
		onDelete: () => {
			emit('deleted');
			emit('saved');
		},
		quiet: true,
		observePaths: props.page,
		scope: computed(() => (props.scope ? String(props.scope) : null)),
	},
);

watch(
	[users, focused, connectionId, edits],
	() =>
		emit('state', {
			users: users.value,
			focused: { ...focused.value },
			connectionId: connectionId.value,
			edits: { ...edits.value },
			context: collabContext,
		}),
	{ deep: true, immediate: true },
);
</script>

<template>
	<template v-if="false" />
</template>
