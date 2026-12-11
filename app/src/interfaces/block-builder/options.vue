<script setup lang="ts">
import type { DeepPartial, Field } from '@directus/types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { fromEditableFields, toEditableFields, useFieldDefinitionFields } from '../list/field-definitions';
import Repeater from '../list/list.vue';
import type { BlockType } from './types';

const props = defineProps<{
	value: { blocks?: BlockType[] } | null;
	collection: string;
}>();

const emit = defineEmits<{
	(e: 'input', value: Record<string, any> | null): void;
}>();

const { t } = useI18n();

const fieldDefinitionFields = useFieldDefinitionFields(props.collection);

// Each block type's fields are edited the way the repeater edits its own, flattened
const blockTypes = computed({
	get() {
		return (props.value?.blocks ?? []).map((type) => ({ ...type, fields: toEditableFields(type.fields) }));
	},
	set(types: Record<string, any>[] | null) {
		emit('input', {
			...(props.value || {}),
			blocks: (types ?? []).map((type) => ({ ...type, fields: fromEditableFields(type['fields'] ?? null) })),
		});
	},
});

const blockTypeFields: DeepPartial<Field>[] = [
	{
		name: t('interfaces.block-builder.type_key'),
		field: 'type',
		type: 'string',
		meta: {
			interface: 'input',
			width: 'half',
			required: true,
			options: { dbSafe: true, font: 'monospace', placeholder: 'hero' },
			note: t('interfaces.block-builder.type_key_note'),
		},
	},
	{
		name: t('name'),
		field: 'name',
		type: 'string',
		meta: { interface: 'input', width: 'half', options: { placeholder: 'Hero' } },
	},
	{
		name: t('icon'),
		field: 'icon',
		type: 'string',
		meta: { interface: 'select-icon', width: 'half' },
	},
	{
		name: t('template'),
		field: 'template',
		type: 'string',
		meta: { interface: 'input', width: 'half', options: { placeholder: '{{ headline }}' } },
	},
	{
		name: t('fields', 2),
		field: 'fields',
		type: 'json',
		meta: {
			interface: 'list',
			width: 'full',
			options: { template: '{{ field }} — {{ interface }}', fields: fieldDefinitionFields },
		},
	},
];
</script>

<template>
	<div class="grid">
		<div class="grid-element full">
			<p class="type-label">{{ $t('interfaces.block-builder.block_types') }}</p>
			<Repeater
				:value="blockTypes"
				template="{{ name }} ({{ type }})"
				:fields="blockTypeFields"
				:add-label="$t('interfaces.block-builder.add_block_type')"
				@input="blockTypes = $event"
			/>
		</div>
	</div>
</template>

<style lang="scss" scoped>
@use '@/styles/mixins';

.grid {
	@include mixins.form-grid;

	&-element.full {
		grid-column: start/full;
	}
}
</style>
