<script setup lang="ts">
import type { Item, PrimaryKey } from '@directus/types';
import { getEndpoint, getFieldsFromTemplate } from '@directus/utils';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { LinkCollection, LinkSelection, LinkUrlError } from '../composables/use-link';
import VButton from '@/components/v-button.vue';
import VCheckbox from '@/components/v-checkbox.vue';
import VDrawer from '@/components/v-drawer.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VInput from '@/components/v-input.vue';
import VNotice from '@/components/v-notice.vue';
import VSelect from '@/components/v-select/v-select.vue';
import CollectionItemDropdown from '@/interfaces/collection-item-dropdown/collection-item-dropdown.vue';
import sdk, { requestEndpoint } from '@/sdk';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { renderPlainStringTemplate } from '@/utils/render-string-template';
import { unexpectedError } from '@/utils/unexpected-error';
import { PrivateViewHeaderBarActionButton } from '@/views/private';

const props = defineProps<{
	editing: boolean;
	saveable: boolean;
	/** The link targets a selected image, which has no display text to edit. */
	targetsImage?: boolean;
	urlError?: LinkUrlError | null;
	/** Collections whose items the link can point to, picked instead of typing an address */
	linkCollections?: LinkCollection[] | null;
}>();

const emit = defineEmits<{ save: []; cancel: []; unlink: [] }>();

const open = defineModel<boolean>({ required: true });
const selection = defineModel<LinkSelection>('linkSelection', { required: true });

const { t } = useI18n();
const collectionsStore = useCollectionsStore();
const fieldsStore = useFieldsStore();

// a linked image renders data-* attributes on its <img>, so it can only hold a typed address
const targets = computed(() =>
	props.targetsImage
		? []
		: (props.linkCollections ?? []).filter(
				({ collection, url }) => collection && url && collectionsStore.getCollection(collection),
			),
);

/** The collection the link points into, or '' for a typed address */
const linkTo = ref('');

const linkToChoices = computed(() => [
	{ text: t('url'), value: '' },
	...targets.value.map(({ collection }) => ({
		text: collectionsStore.getCollection(collection)?.name ?? collection,
		value: collection,
	})),
]);

watch(
	open,
	(isOpen) => {
		if (isOpen) linkTo.value = selection.value.item?.collection ?? '';
	},
	{ immediate: true },
);

function setLinkTo(collection: string) {
	linkTo.value = collection;
	if (selection.value.item)
		selection.value = { ...selection.value, item: null, url: collection ? null : selection.value.url };
}

async function pickItem(value: { collection: string; key: PrimaryKey | null } | null) {
	const target = targets.value.find(({ collection }) => collection === linkTo.value);

	if (!value?.key || !target) {
		selection.value = { ...selection.value, item: null, url: null };
		return;
	}

	const { collection } = target;
	const primaryKey = fieldsStore.getPrimaryKeyFieldForCollection(collection)?.field;
	if (!primaryKey) return;

	const displayTemplate = collectionsStore.getCollection(collection)?.meta?.display_template ?? null;
	const fields = new Set([primaryKey, ...getFieldsFromTemplate(target.url), ...getFieldsFromTemplate(displayTemplate)]);

	try {
		const [item] = await sdk.request<Item[]>(
			requestEndpoint(getEndpoint(collection), {
				params: { fields: [...fields], filter: { [primaryKey]: { _eq: value.key } } },
			}),
		);

		if (!item) return;

		selection.value = {
			...selection.value,
			url: renderPlainStringTemplate(target.url, item),
			item: { collection, key: String(value.key) },
			// a page on the same site opens in place
			newTab: false,
			displayText:
				selection.value.displayText ?? (displayTemplate ? renderPlainStringTemplate(displayTemplate, item) : null),
		};
	} catch (error) {
		unexpectedError(error);
	}
}
</script>

<template>
	<VDrawer
		v-model="open"
		:title="$t('wysiwyg_options.link')"
		icon="link"
		@cancel="emit('cancel')"
		@apply="emit('save')"
	>
		<div class="content">
			<div class="grid">
				<div v-if="targets.length > 0" class="field half">
					<div class="type-label">{{ $t('interfaces.input-rich-text-html.link_to') }}</div>
					<VSelect :model-value="linkTo" :items="linkToChoices" @update:model-value="setLinkTo" />
				</div>
				<div v-if="linkTo" class="field half-right">
					<div class="type-label">{{ $t('interfaces.input-rich-text-html.linked_item') }}</div>
					<CollectionItemDropdown :value="selection.item" :selected-collection="linkTo" @input="pickItem" />
				</div>
				<div class="field full">
					<div class="type-label">{{ $t('url') }}</div>
					<VInput
						:model-value="selection.url ?? undefined"
						:placeholder="linkTo ? $t('interfaces.input-rich-text-html.linked_item_url') : $t('url_placeholder')"
						:disabled="!!linkTo"
						:autofocus="!linkTo"
						@update:model-value="selection.url = $event || null"
					/>
					<VNotice v-if="urlError === 'blocked'" type="danger">
						{{ $t('interfaces.input-rich-text-html.link_protocol_blocked') }}
					</VNotice>
					<VNotice v-else-if="urlError === 'not_allowed'" type="danger">
						{{ $t('interfaces.input-rich-text-html.link_protocol_not_allowed') }}
					</VNotice>
				</div>
				<div v-if="!targetsImage" class="field full">
					<div class="type-label">{{ $t('display_text') }}</div>
					<VInput
						:model-value="selection.displayText ?? undefined"
						:placeholder="$t('display_text_placeholder')"
						@update:model-value="selection.displayText = $event || null"
					/>
				</div>
				<div class="field half">
					<div class="type-label">{{ $t('tooltip') }}</div>
					<VInput
						:model-value="selection.title ?? undefined"
						:placeholder="$t('tooltip_placeholder')"
						@update:model-value="selection.title = $event || null"
					/>
				</div>
				<div class="field half-right">
					<div class="type-label">{{ $t('open_link_in') }}</div>
					<VCheckbox v-model="selection.newTab" block :label="$t('new_tab')" />
				</div>
			</div>
		</div>

		<template v-if="editing" #actions>
			<VButton v-tooltip.bottom="$t('wysiwyg_options.unlink')" secondary icon rounded @click="emit('unlink')">
				<VIcon name="link_off" />
			</VButton>
		</template>

		<template #actions:primary>
			<PrivateViewHeaderBarActionButton
				:label="$t('save_link')"
				:disabled="!saveable"
				icon="check"
				@click="emit('save')"
			/>
		</template>
	</VDrawer>
</template>

<style lang="scss" scoped>
@use '@/styles/mixins';

.grid {
	@include mixins.form-grid;
}

.content {
	padding: var(--content-padding);
	padding-block-end: var(--content-padding);
}

.v-notice {
	margin-block-start: 0.5rem;
}
</style>
