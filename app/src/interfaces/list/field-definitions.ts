import type { DeepPartial, Field } from '@directus/types';
import { useI18n } from 'vue-i18n';
import { FIELD_TYPES_SELECT } from '@/constants';
import { useUserStore } from '@/stores/user';
import { translate } from '@/utils/translate-object-values';

/** Field definitions as the repeater edits them: the field's meta, flattened, with its key and type */
export function toEditableFields(fields: DeepPartial<Field>[] | undefined): Record<string, any>[] | undefined {
	return fields?.map((field) => ({
		field: field.field,
		type: field.type,
		...field.meta,
	}));
}

export function fromEditableFields(values: Record<string, any>[] | null): DeepPartial<Field>[] {
	return (values || []).map((meta) => ({
		field: meta.field,
		name: meta.name || meta.field,
		type: meta.type,
		meta,
	}));
}

/** The form for defining one field of a repeater or a block type: key, type, interface, display and so on */
export function useFieldDefinitionFields(collection: string): DeepPartial<Field>[] {
	const { t } = useI18n();
	const userStore = useUserStore();

	const fields: DeepPartial<Field>[] = [
		{
			name: t('field', 1),
			field: 'field',
			type: 'string',
			meta: {
				interface: 'input',
				width: 'half',
				sort: 2,
				required: true,
				options: {
					dbSafe: true,
					font: 'monospace',
					placeholder: t('field_name_placeholder'),
				},
			},
		},
		{
			name: t('field_width'),
			field: 'width',
			type: 'string',
			meta: {
				interface: 'select-dropdown',
				width: 'half',
				sort: 3,
				options: {
					choices: [
						{
							value: 'half',
							text: t('half_width'),
						},
						{
							value: 'full',
							text: t('full_width'),
						},
					],
				},
			},
		},
		{
			name: t('type'),
			field: 'type',
			type: 'string',
			meta: {
				interface: 'select-dropdown',
				width: 'half',
				sort: 4,
				options: {
					choices: translate(FIELD_TYPES_SELECT),
				},
			},
		},
		{
			name: t('required'),
			field: 'required',
			type: 'boolean',
			meta: {
				interface: 'boolean',
				sort: 5,
				options: {
					label: t('requires_value'),
				},
				width: 'half',
			},
		},
		{
			name: t('note'),
			field: 'note',
			type: 'string',
			meta: {
				interface: 'system-input-translated-string',
				width: 'full',
				sort: 6,
				options: {
					placeholder: t('interfaces.list.field_note_placeholder'),
				},
			},
		},
		{
			name: t('field_name_translations'),
			field: 'translations',
			type: 'json',
			meta: {
				interface: 'list',
				width: 'full',
				sort: 7,
				options: {
					template: '[{{ language }}] {{ translation }}',
					fields: [
						{
							field: 'language',
							type: 'string',
							name: t('language'),
							meta: {
								interface: 'system-language',
								width: 'full',
								required: true,
								display: 'formatted-value',
								display_options: {
									font: 'monospace',
									color: 'var(--theme--foreground-subdued)',
								},
							},
							schema: {
								default_value: userStore.language,
							},
						},
						{
							field: 'translation',
							type: 'string',
							name: t('translation'),
							meta: {
								interface: 'input-multiline',
								width: 'full',
								required: true,
								options: {
									placeholder: t('translation_placeholder'),
								},
							},
						},
					],
				},
			},
		},
		{
			name: t('interfaces.list.interface_group'),
			field: 'group-interface',
			type: 'alias',
			meta: {
				interface: 'group-detail',
				field: 'group-interface',
				width: 'full',
				sort: 8,
				options: {
					start: 'open',
				},
				collection: collection,
				special: ['group', 'no-data', 'alias'],
			},
		},
		{
			name: t('interface_label'),
			field: 'interface',
			type: 'string',
			meta: {
				interface: 'system-interface',
				width: 'half',
				sort: 9,
				group: 'group-interface',
				options: {
					typeField: 'type',
				},
			},
		},
		{
			name: t('interface_options'),
			field: 'options',
			type: 'string',
			meta: {
				interface: 'system-interface-options',
				width: 'full',
				sort: 10,
				group: 'group-interface',
				options: {
					interfaceField: 'interface',
				},
			},
		},
		{
			name: t('interfaces.list.display_group'),
			field: 'group-display',
			type: 'alias',
			meta: {
				interface: 'group-detail',
				field: 'group-display',
				width: 'full',
				sort: 11,
				options: {
					start: 'closed',
				},
				collection: collection,
				special: ['group', 'no-data', 'alias'],
			},
		},
		{
			name: t('display_label'),
			field: 'display',
			type: 'string',
			meta: {
				interface: 'system-display',
				width: 'half',
				group: 'group-display',
				sort: 12,
				options: {
					typeField: 'type',
				},
			},
		},
		{
			name: t('display_options'),
			field: 'display_options',
			type: 'string',
			meta: {
				interface: 'system-display-options',
				width: 'full',
				group: 'group-display',
				sort: 13,
				options: {
					displayField: 'display',
				},
			},
		},
	];

	return fields;
}
