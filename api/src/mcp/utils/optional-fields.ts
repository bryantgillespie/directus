// Default system fields configuration (based on app/src/modules/settings/routes/data-model/new-collection.vue)
export const defaultSystemFields = {
	status: {
		name: 'status',
		type: 'string',
		meta: {
			width: 'full',
			options: {
				choices: [
					{ text: '$t:published', value: 'published', color: 'var(--theme--primary)' },
					{ text: '$t:draft', value: 'draft', color: 'var(--theme--foreground)' },
					{ text: '$t:archived', value: 'archived', color: 'var(--theme--warning)' },
				],
			},
			interface: 'select-dropdown',
			display: 'labels',
			display_options: {
				showAsDot: true,
				choices: [
					{
						text: '$t:published',
						value: 'published',
						color: 'var(--theme--primary)',
						foreground: 'var(--theme--primary)',
						background: 'var(--theme--primary-background)',
					},
					{
						text: '$t:draft',
						value: 'draft',
						color: 'var(--theme--foreground)',
						foreground: 'var(--theme--foreground)',
						background: 'var(--theme--background-normal)',
					},
					{
						text: '$t:archived',
						value: 'archived',
						color: 'var(--theme--warning)',
						foreground: 'var(--theme--warning)',
						background: 'var(--theme--warning-background)',
					},
				],
			},
		},
		schema: {
			default_value: 'draft',
			is_nullable: false,
		},
	},
	sort: {
		name: 'sort',
		type: 'integer',
		meta: {
			interface: 'input',
			hidden: true,
		},
		schema: {},
	},
	userCreated: {
		name: 'user_created',
		type: 'uuid',
		meta: {
			special: ['user-created'],
			interface: 'select-dropdown-m2o',
			options: {
				template: '{{avatar}} {{first_name}} {{last_name}}',
			},
			display: 'user',
			readonly: true,
			hidden: true,
			width: 'half',
		},
		schema: {},
	},
	dateCreated: {
		name: 'date_created',
		type: 'timestamp',
		meta: {
			special: ['date-created'],
			interface: 'datetime',
			readonly: true,
			hidden: true,
			width: 'half',
			display: 'datetime',
			display_options: {
				relative: true,
			},
		},
		schema: {},
	},
	userUpdated: {
		name: 'user_updated',
		type: 'uuid',
		meta: {
			special: ['user-updated'],
			interface: 'select-dropdown-m2o',
			options: {
				template: '{{avatar}} {{first_name}} {{last_name}}',
			},
			display: 'user',
			readonly: true,
			hidden: true,
			width: 'half',
		},
		schema: {},
	},
	dateUpdated: {
		name: 'date_updated',
		type: 'timestamp',
		meta: {
			special: ['date-updated'],
			interface: 'datetime',
			readonly: true,
			hidden: true,
			width: 'half',
			display: 'datetime',
			display_options: {
				relative: true,
			},
		},
		schema: {},
	},
};


export function getSystemFields(systemFieldsConfig: any = {}, collectionName: string) {
	const fields: any[] = [];
	const relations: any[] = [];

	// Process each system field type
	Object.entries(systemFieldsConfig).forEach(([key, value]) => {
		if (value && key in defaultSystemFields) {
			const fieldConfig = defaultSystemFields[key as keyof typeof defaultSystemFields];

			// Determine field name: use custom name if string provided, otherwise default
			const fieldName = typeof value === 'string' ? value : fieldConfig.name;

			fields.push({
				field: fieldName,
				type: fieldConfig.type,
				meta: fieldConfig.meta,
				schema: fieldConfig.schema,
			});

			// Add relations for user fields
			if (key === 'userCreated' || key === 'userUpdated') {
				relations.push({
					collection: collectionName,
					field: fieldName,
					related_collection: 'directus_users',
					schema: {},
				});
			}
		}
	});

	return { fields, relations };
}
