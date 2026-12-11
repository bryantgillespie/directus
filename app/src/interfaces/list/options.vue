<script setup lang="ts">
import { computed } from 'vue';
import { fromEditableFields, toEditableFields, useFieldDefinitionFields } from './field-definitions';
import Repeater from './list.vue';
import VCheckbox from '@/components/v-checkbox.vue';
import VInput from '@/components/v-input.vue';
import VSelect from '@/components/v-select/v-select.vue';
import InterfaceSystemInputTranslatedString from '@/interfaces/_system/system-input-translated-string/input-translated-string.vue';

const props = defineProps<{
	value: Record<string, any> | null;
	collection: string;
}>();

const emit = defineEmits<{
	(e: 'input', value: Record<string, any> | null): void;
}>();

const repeaterValue = computed({
	get() {
		return toEditableFields(props.value?.fields) ?? null;
	},
	set(newVal: Record<string, any>[] | null) {
		emit('input', {
			...(props.value || {}),
			fields: fromEditableFields(newVal),
		});
	},
});

const repeaterFields = useFieldDefinitionFields(props.collection);

const template = computed({
	get() {
		return props.value?.template;
	},
	set(newTemplate: string) {
		emit('input', {
			...(props.value || {}),
			template: newTemplate,
		});
	},
});

const addLabel = computed({
	get() {
		return props.value?.addLabel;
	},
	set(newAddLabel: string) {
		emit('input', {
			...(props.value || {}),
			addLabel: newAddLabel,
		});
	},
});

const sort = computed({
	get() {
		return props.value?.sort;
	},
	set(newSort: string) {
		emit('input', {
			...(props.value || {}),
			sort: newSort,
		});
	},
});

const editMode = computed({
	get() {
		return props.value?.editMode ?? 'drawer';
	},
	set(newEditMode: string) {
		emit('input', {
			...(props.value || {}),
			editMode: newEditMode,
		});
	},
});

const showConfirmDiscard = computed({
	get() {
		return props.value?.showConfirmDiscard ?? true;
	},
	set(newVal: boolean) {
		emit('input', {
			...(props.value || {}),
			showConfirmDiscard: newVal,
		});
	},
});

const sortFields = computed(() => {
	if (!repeaterValue.value) return [];

	return repeaterValue.value.map((val) => {
		return { text: val.field, value: val.field };
	});
});
</script>

<template>
	<div class="grid">
		<div class="grid-element half-left">
			<p class="type-label">{{ $t('interfaces.list.edit_mode') }}</p>
			<VSelect
				v-model="editMode"
				class="input"
				:items="[
					{ text: $t('interfaces.list.edit_mode_drawer'), value: 'drawer' },
					{ text: $t('interfaces.list.edit_mode_inline'), value: 'inline' },
				]"
			/>
		</div>

		<div v-if="editMode === 'inline'" class="grid-element half-right">
			<p class="type-label">&nbsp;</p>
			<VCheckbox v-model="showConfirmDiscard" :label="$t('interfaces.list.confirm_remove')" block />
		</div>

		<div class="grid-element half-left">
			<p class="type-label">{{ $t('template') }}</p>
			<VInput v-model="template" class="input" :placeholder="`{{ field }}`" />
		</div>

		<div class="grid-element half-right">
			<p class="type-label">{{ $t('interfaces.list.add_label') }}</p>
			<InterfaceSystemInputTranslatedString
				:value="addLabel"
				class="input"
				:placeholder="$t('create_new')"
				@input="addLabel = $event"
			/>
		</div>
		<div class="grid-element half-left">
			<p class="type-label">{{ $t('interfaces.list.sort') }}</p>
			<VSelect
				v-model="sort"
				class="input"
				:items="sortFields"
				show-deselect
				:placeholder="$t('interfaces.list.sort_placeholder')"
			/>
		</div>

		<div class="grid-element full">
			<p class="type-label">{{ $t('interfaces.list.edit_fields') }}</p>
			<Repeater
				:value="repeaterValue"
				template="{{ field }} — {{ interface }}"
				:fields="repeaterFields"
				@input="repeaterValue = $event"
			/>
		</div>
	</div>
</template>

<style lang="scss" scoped>
@use '@/styles/mixins';

.grid {
	@include mixins.form-grid;

	&-element {
		&.full {
			grid-column: start/full;
		}
	}
}
</style>
