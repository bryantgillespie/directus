<script setup lang="ts">
import { VERSION_KEY_DRAFT } from '@directus/constants';
import type { Field, PrimaryKey } from '@directus/types';
import type { ListData } from '@directus/visual-editing/types';
import { isEqual } from 'lodash-es';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import VButton from '@/components/v-button.vue';
import VCardActions from '@/components/v-card-actions.vue';
import VCardText from '@/components/v-card-text.vue';
import VCardTitle from '@/components/v-card-title.vue';
import VCard from '@/components/v-card.vue';
import VDialog from '@/components/v-dialog.vue';
import VForm from '@/components/v-form/v-form.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VNotice from '@/components/v-notice.vue';
import { useCollab } from '@/composables/use-collab';
import { ECHO_DELAY } from '@/modules/visual/composables/use-block-presence';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import type { ContentVersionMaybeNew } from '@/types/versions';
import { unexpectedError } from '@/utils/unexpected-error';
import ComparisonModal from '@/views/private/components/comparison/comparison-modal.vue';

const {
	collection,
	primaryKey,
	savedItem = null,
	saving,
	scope = null,
	versionKey,
	collab = true,
	hiddenFields = [],
	fieldDefinitions,
	jsonList,
	icon: iconName,
	read,
	save,
} = defineProps<{
	collection: string;
	primaryKey: PrimaryKey;
	title: string;
	parentTitle?: string | null;
	hiddenFields?: string[];
	/** The form's fields when they aren't a collection's, like a block's inside a JSON field */
	fieldDefinitions?: Field[];
	jsonList?: ListData;
	icon?: string;
	saving: boolean;
	/** The last saved item; the form reloads only when it's this one */
	savedItem?: { collection: string; item: PrimaryKey; seq: number } | null;
	/** The page's draft, so typing here shares a room with others on that draft, not the published block */
	scope?: PrimaryKey | null;
	versionKey?: string;
	/** Off while no room matches where saves land, e.g. a draft the first edit has yet to create */
	collab?: boolean;
	read: () => Promise<Record<string, any>>;
	save: (edits: Record<string, any>) => Promise<boolean>;
}>();

const emit = defineEmits<{
	preview: [changes: Record<string, any>];
	back: [];
}>();

const collectionsStore = useCollectionsStore();
const fieldsStore = useFieldsStore();

/** VForm reads every field of `collection` when given one, so a filtered list goes in its place */
const fields = computed(() => {
	if (fieldDefinitions) return fieldDefinitions.filter((field) => !hiddenFields.includes(field.field));

	return hiddenFields.length
		? fieldsStore.getFieldsForCollection(collection).filter((field) => !hiddenFields.includes(field.field))
		: undefined;
});

const item = ref<Record<string, any> | null>(null);
const edits = ref<Record<string, any>>({});
const loading = ref(false);
/** The item couldn't be read, e.g. it was deleted or the user can't access it */
const unavailable = ref(false);

const icon = computed(() => iconName ?? collectionsStore.getCollection(collection)?.meta?.icon ?? 'label');
const hasEdits = computed(() => Object.keys(edits.value).some((key) => !jsonList || localFields.has(key)));
/** Fields this user changed, as opposed to others' typing synced in */
const localFields = new Set<string>();

// Same room as the item form, so this panel and a form open on the item share typing and field focus
const {
	collabContext,
	discard: discardCollab,
	users,
	collabCollision,
	update: updateCollab,
	clearCollidingChanges,
} = useCollab(
	computed(() => jsonList?.collection ?? collection),
	computed(() => jsonList?.item ?? primaryKey),
	computed(() => (jsonList && scope ? ({ id: scope } as ContentVersionMaybeNew) : null)),
	item,
	edits,
	onRemoteSave,
	computed(() => collab),
	{
		focusItem: ref(true),
		quiet: true,
		onDelete: () => (unavailable.value = true),
		scope: computed(() => (!jsonList && scope ? String(scope) : null)),
		entry: computed(() => (jsonList ? `${jsonList.field}.${primaryKey}` : null)),
		localFields,
	},
);

/** Each load's number, so one that resolves after a later one (e.g. the block switched) is dropped. Declared before the immediate watcher below calls load(). */
let loadSeq = 0;

// Your edits left behind when moving to another block are saved to the block they were made on.
// Others' typing stays theirs to save.
watch(
	() => [collection, primaryKey, save] as const,
	(_, previous) => {
		if (previous && previous[0] === collection && String(previous[1]) === String(primaryKey)) return;

		const pending = localEdits();
		if (previous && Object.keys(pending).length > 0) previous[2](pending);
		localFields.clear();
		load();
	},
	{ immediate: true },
);

/** Your unsaved edits on each draft of this block, kept apart so switching drafts doesn't carry them over */
const stashed = new Map<string, Record<string, any>>();

// Runs before the room is switched, so joining the other draft's room doesn't bring this draft's typing along.
// A published view that saves to a draft not created yet has no room; its first save creating it isn't a switch.
watch(
	() => [scope, collab] as const,
	([next], [previous, hadRoom]) => {
		if (next === previous || (previous == null && !hadRoom)) return;

		const stashKey = (draft: PrimaryKey | null) => `${collection}:${primaryKey}:${draft ?? ''}`;
		const local = localEdits();

		if (Object.keys(local).length > 0) stashed.set(stashKey(previous), local);

		const restored = stashed.get(stashKey(next)) ?? {};
		stashed.delete(stashKey(next));

		localFields.clear();
		for (const key of Object.keys(restored)) localFields.add(key);
		edits.value = restored;
		load(true);
	},
);

watch(
	() => versionKey,
	(next, previous) => {
		if (!previous && next === VERSION_KEY_DRAFT) load(true);
	},
);

function localEdits() {
	return Object.fromEntries(Object.entries(edits.value).filter(([key]) => localFields.has(key)));
}

watch(edits, (changes) => emit('preview', jsonList ? localEdits() : changes), { deep: true });

// Starts over from the saved values, but not for saves elsewhere like a reorder or another block
watch(
	() => savedItem?.seq,
	() => {
		if (savedItem?.collection === collection && String(savedItem.item) === String(primaryKey)) load(true);
	},
);

let ownSaveEnd = 0;
let echoTimer: ReturnType<typeof setTimeout> | undefined;

watch(
	() => saving,
	(now, was) => {
		if (was && !now) ownSaveEnd = Date.now();
	},
);

onBeforeUnmount(() => clearTimeout(echoTimer));

/** Someone saved. Our own save already reloaded the form, so its echo waits a moment in case others follow. */
function onRemoteSave() {
	// Every scoped room hears the same draft save. The builder reloads this panel once its draft cache is fresh.
	if (scope && versionKey) return Promise.resolve();

	clearTimeout(echoTimer);

	const wait = ownSaveEnd + ECHO_DELAY - Date.now();
	if (wait <= 0) return load(true);

	echoTimer = setTimeout(() => load(true), wait);
	return Promise.resolve();
}

async function load(keepEdits = false) {
	const seq = ++loadSeq;
	loading.value = !keepEdits || item.value === null;
	unavailable.value = false;
	if (!keepEdits) edits.value = {};

	try {
		const loaded = await read();
		if (seq !== loadSeq) return;
		item.value = loaded;

		// Edits that are now the saved value, e.g. someone else's typing they saved, aren't edits anymore
		if (keepEdits) {
			edits.value = Object.fromEntries(
				Object.entries(edits.value).filter(([key, value]) => !isEqual(value, item.value?.[key])),
			);

			for (const key of localFields) if (!(key in edits.value)) localFields.delete(key);
		}
	} catch (error: any) {
		if (seq !== loadSeq) return;

		// A missing or forbidden item is a state of the panel, not an error to interrupt with
		const status = error?.response?.status;
		if (status === 403 || status === 404) unavailable.value = true;
		else unexpectedError(error);
	} finally {
		if (seq === loadSeq) loading.value = false;
	}
}

function onEdit(next: Record<string, any>) {
	for (const key of new Set([...Object.keys(next), ...Object.keys(edits.value)])) {
		if (!isEqual(next[key], edits.value[key])) localFields.add(key);
	}

	edits.value = next;
}

const confirmDiscard = ref(false);

/** Discarding clears everyone's unsaved edits on the item, so check first when others are on it */
function discard() {
	if (!jsonList && users.value.length > 1) confirmDiscard.value = true;
	else discardConfirmed();
}

function discardConfirmed() {
	confirmDiscard.value = false;
	discardCollab();
	localFields.clear();
	if (!jsonList) edits.value = {};
}

/** Edits kept from the collision dialog are this user's to save */
function keepCollidingEdits(changes: Record<string, any>) {
	for (const key of Object.keys(changes)) localFields.add(key);
	updateCollab(changes);
}

/** Typing during the save carries on: only values that are still what was sent count as saved */
async function onSave() {
	const sent = jsonList ? localEdits() : { ...edits.value };

	if (!(await save(sent))) return;

	edits.value = Object.fromEntries(Object.entries(edits.value).filter(([key, value]) => !isEqual(value, sent[key])));

	// Saved fields are no longer this user's edits, so others' typing in them later stays theirs
	for (const key of Object.keys(sent)) if (!(key in edits.value)) localFields.delete(key);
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
				:model-value="edits"
				:collection="fields ? undefined : collection"
				:fields
				:primary-key
				:initial-values="item"
				:loading
				:collab-context="collabContext"
				@update:model-value="onEdit"
			/>
		</div>

		<div v-if="hasEdits" class="footer">
			<VButton secondary small :disabled="saving" @click="discard">{{ $t('discard_changes') }}</VButton>
			<VButton small :loading="saving" @click="onSave">{{ $t('save') }}</VButton>
		</div>

		<ComparisonModal
			:model-value="collabCollision !== undefined"
			:collection
			:primary-key
			:current-collab="collabCollision"
			:collab-context="collabContext"
			mode="collab"
			@confirm="keepCollidingEdits"
			@cancel="clearCollidingChanges"
		/>

		<VDialog v-model="confirmDiscard" @esc="confirmDiscard = false">
			<VCard>
				<VCardTitle>{{ $t('discard_all_changes') }}</VCardTitle>
				<VCardText>{{ $t('discard_changes_copy_collab') }}</VCardText>
				<VCardActions>
					<VButton secondary @click="discardConfirmed">{{ $t('discard_changes') }}</VButton>
					<VButton @click="confirmDiscard = false">{{ $t('keep_editing') }}</VButton>
				</VCardActions>
			</VCard>
		</VDialog>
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
	padding: 0.75rem var(--sidebar-section-content-padding, 1rem);
	border-block-end: var(--theme--border-width) solid var(--theme--border-color-subdued);
}

.breadcrumb {
	display: flex;
	align-items: center;
	gap: 0.375rem;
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
	padding: 1rem var(--sidebar-section-content-padding, 1rem) 2rem;
}

.footer {
	display: flex;
	justify-content: flex-end;
	gap: 0.5rem;
	padding: 0.75rem var(--sidebar-section-content-padding, 1rem);
	border-block-start: var(--theme--border-width) solid var(--theme--border-color-subdued);
}
</style>
