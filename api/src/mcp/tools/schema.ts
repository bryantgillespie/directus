import { z } from 'zod';
import type { Field, Relation, Collection } from '@directus/types';

import { CollectionsService, FieldsService, RelationsService } from '../../services/index.js';
import { getSnapshot } from '../../utils/get-snapshot.js';
import { getSchema } from '../../utils/get-schema.js';
import { PrimaryKeySchema, QuerySchema } from '../schema.js';
import { defineTool } from '../tool.js';
import { schemaToolPrompt } from '../tool-prompts/schema.js';
import { getSystemFields } from '../utils/optional-fields.js';
import { toArray } from '@directus/utils';

// Schemas
const CollectionItemSchema = z.custom<Collection>();
const FieldItemSchema = z.custom<Field>();
const RelationItemSchema = z.custom<Relation>();

const CollectionValidateSchema = z.union([
	z.object({
		type: z.literal('collection'),
		action: z.literal('create'),
		data: z.union([z.array(CollectionItemSchema), CollectionItemSchema]),
		query: QuerySchema.optional(),
		options: z
			.object({
				systemFields: z.object({
					status: z.union([z.boolean(), z.string()]).optional(),
					sort: z.union([z.boolean(), z.string()]).optional(),
					userCreated: z.union([z.boolean(), z.string()]).optional(),
					dateCreated: z.union([z.boolean(), z.string()]).optional(),
					userUpdated: z.union([z.boolean(), z.string()]).optional(),
					dateUpdated: z.union([z.boolean(), z.string()]).optional(),
				}),
			})
			.optional(),
	}),
	z.object({
		type: z.literal('collection'),
		action: z.literal('read'),
		keys: z.array(PrimaryKeySchema).optional(),
		query: QuerySchema.optional(),
	}),
	z.object({
		type: z.literal('collection'),
		action: z.literal('update'),
		data: CollectionItemSchema,
		keys: z.array(PrimaryKeySchema).optional(),
		query: QuerySchema.optional(),
	}),
	z.object({
		type: z.literal('collection'),
		action: z.literal('delete'),
		keys: z.array(PrimaryKeySchema),
	}),
]);

const FieldValidateSchema = z.union([
	z.object({
		type: z.literal('field'),
		action: z.literal('create'),
		data: z.union([z.array(FieldItemSchema), FieldItemSchema]),
	}),
	z.object({
		type: z.literal('field'),
		action: z.literal('read'),
		keys: z.array(PrimaryKeySchema).optional(),
		query: QuerySchema.optional(),
	}),
	z.object({
		type: z.literal('field'),
		action: z.literal('update'),
		data: FieldItemSchema,
		keys: z.array(PrimaryKeySchema).optional(),
	}),
	z.object({
		type: z.literal('field'),
		action: z.literal('delete'),
		keys: z.array(PrimaryKeySchema),
	}),
]);

const RelationValidateSchema = z.union([
	z.object({
		type: z.literal('relation'),
		action: z.literal('create'),
		data: z.union([z.array(RelationItemSchema), RelationItemSchema]),
	}),
	z.object({
		type: z.literal('relation'),
		action: z.literal('read'),
		keys: z.array(PrimaryKeySchema).optional(),
		query: QuerySchema.optional(),
	}),
	z.object({
		type: z.literal('relation'),
		action: z.literal('update'),
		data: RelationItemSchema,
		keys: z.array(PrimaryKeySchema).optional(),
	}),
	z.object({
		type: z.literal('relation'),
		action: z.literal('delete'),
		keys: z.array(PrimaryKeySchema),
	}),
]);

const OverviewValidateSchema = z.object({
	type: z.literal('overview'),
});

const ValidateSchema = z.union([
	CollectionValidateSchema,
	FieldValidateSchema,
	RelationValidateSchema,
	OverviewValidateSchema,
]);

const InputSchema = z.object({
	type: z.enum(['collection', 'field', 'relation', 'overview']),
	action: z.enum(['read', 'create', 'update', 'delete']).optional().describe('The operation to perform'),
	query: QuerySchema.optional().describe(''),
	keys: z.array(PrimaryKeySchema).optional().describe(''),
	options: z
		.object({
			systemFields: z.object({
				status: z.union([z.boolean(), z.string()]).optional(),
				sort: z.union([z.boolean(), z.string()]).optional(),
				userCreated: z.union([z.boolean(), z.string()]).optional(),
				dateCreated: z.union([z.boolean(), z.string()]).optional(),
				userUpdated: z.union([z.boolean(), z.string()]).optional(),
				dateUpdated: z.union([z.boolean(), z.string()]).optional(),
			}),
		})
		.optional()
		.describe(
			'When creating a collection, you can specify which system fields to include. Add true to include the field, or provide a custom name for the field.',
		),
	data: z
		.union([
			z.array(CollectionValidateSchema),
			CollectionValidateSchema,
			z.array(FieldItemSchema),
			FieldItemSchema,
			z.array(RelationItemSchema),
			RelationItemSchema,
		])
		.optional()
		.describe('The data to operate on'),
});

interface OverviewOutput {
	[collection: string]: {
		[field: string]: FieldOverview;
	};
}

interface FieldOverview {
	type: string;
	key: 'system' | 'user';
}

export const schema = defineTool<z.infer<typeof ValidateSchema>>({
	name: 'schema',
	admin: true,
	description: schemaToolPrompt,
	inputSchema: InputSchema,
	validateSchema: ValidateSchema,
	async handler({ args, schema, accountability, sanitizedQuery }) {
		switch (args.type) {
			case 'overview':
				return await handleOverview();
			case 'collection':
				return await handleCollectionOperation(args, schema, accountability, sanitizedQuery);
			case 'field':
				return await handleFieldOperation(args, schema, accountability, sanitizedQuery);
			case 'relation':
				return await handleRelationOperation(args, schema, accountability, sanitizedQuery);
			default:
				throw new Error(`Invalid type: ${args.type}`);
		}

		// Handler functions
		async function handleOverview() {
			const snapshot = await getSnapshot();
			const overview: OverviewOutput = {};

			snapshot.fields.forEach((field) => {
				if (field.type === 'alias' && field.meta?.special?.includes('no-data')) return;

				if (!overview[field.collection]) {
					overview[field.collection] = {};
				}

				const fieldOverview: FieldOverview = {
					type: field.type,
					key:
						field.meta?.special?.includes('user-created') || field.meta?.special?.includes('date-created')
							? 'system'
							: 'user',
				};

				overview[field.collection]![field.field] = fieldOverview;
			});

			return {
				type: 'text',
				data: overview,
			};
		}

		async function handleCollectionOperation(args: any, schema: any, accountability: any, sanitizedQuery: any) {
			const service = new CollectionsService({ schema, accountability });

			switch (args.action) {
				case 'create':
					return await createCollections(args, service, schema, accountability);
				case 'read':
					return args.keys
						? { type: 'text', data: await service.readMany(args.keys) }
						: { type: 'text', data: await service.readByQuery(sanitizedQuery || {}) };
				case 'update':
					const keys = args.keys || [args.data.collection];
					return { type: 'text', data: await service.updateMany(keys, args.data) };
				case 'delete':
					await service.deleteMany(args.keys);
					return { type: 'text', data: args.keys };
				default:
					throw new Error(`Invalid action: ${args.action}`);
			}
		}

		async function handleFieldOperation(args: any, schema: any, accountability: any, sanitizedQuery: any) {
			const service = new FieldsService({ schema, accountability });

			switch (args.action) {
				case 'create':
					const data = toArray(args.data);
					const results = [];

					for (const item of data) {
						await service.createField(item.collection, item);
						results.push(item);
					}

					return { type: 'text', data: results };
				case 'read':
					return args.keys
						? { type: 'text', data: await service.readAll(args.keys) }
						: { type: 'text', data: await service.readAll() };
				case 'update':
					return { type: 'text', data: await service.updateField(args.data.collection, args.data) };
				case 'delete':
					for (const key of args.keys) {
						await service.deleteField(key.collection, key.field);
					}

					return { type: 'text', data: args.keys };
				default:
					throw new Error(`Invalid action: ${args.action}`);
			}
		}

		async function handleRelationOperation(args: any, schema: any, accountability: any, sanitizedQuery: any) {
			const service = new RelationsService({ schema, accountability });

			switch (args.action) {
				case 'create':
					const data = toArray(args.data);
					const results = [];

					for (const item of data) {
						await service.createOne(item);
						results.push(item);
					}

					return { type: 'text', data: results };
				case 'read':
					return args.keys
						? { type: 'text', data: await service.readMany(args.keys) }
						: { type: 'text', data: await service.readByQuery(sanitizedQuery || {}) };
				case 'update':
					const keys = args.keys || [args.data.id];
					return { type: 'text', data: await service.updateMany(keys, args.data) };
				case 'delete':
					await service.deleteMany(args.keys);
					return { type: 'text', data: args.keys };
				default:
					throw new Error(`Invalid action: ${args.action}`);
			}
		}

		async function createCollections(args: any, service: any, schema: any, accountability: any) {
			const data = toArray(args.data);
			const results = [];
			const allRelations: any[] = [];

			for (const item of data) {
				const collectionData = item as any;
				const { fields: userFields = [], ...collectionInfo } = collectionData;

				// Get system fields config from args
				const systemFieldsConfig = (args as any).options?.systemFields || {};

				// Generate system fields and relations
				const { fields: systemFields, relations: systemRelations } = getSystemFields(
					systemFieldsConfig,
					collectionData.collection,
				);

				// Combine user fields with system fields
				const allFields = [...userFields, ...systemFields];

				// Create collection with all fields
				const collectionWithFields = {
					...collectionInfo,
					fields: allFields,
					meta: {
						...collectionInfo.meta,
						// Set archive settings if status field is enabled
						...(systemFields.find((f) => f.meta?.interface === 'select-dropdown' && f.meta?.options?.choices) && {
							archive_field: systemFields.find((f) => f.meta?.interface === 'select-dropdown')?.field,
							archive_value: 'archived',
							unarchive_value: 'draft',
						}),
						// Set sort field if sort field is enabled
						...(systemFields.find((f) => f.type === 'integer' && f.meta?.hidden) && {
							sort_field: systemFields.find((f) => f.type === 'integer' && f.meta?.hidden)?.field,
						}),
					},
				};

				const savedKey = await service.createOne(collectionWithFields);
				const result = await service.readMany([savedKey]);
				results.push(...(result || []));

				// Collect relations to create after collections
				allRelations.push(...systemRelations);
			}

			// Create relations for user tracking fields
			if (allRelations.length > 0) {
				// Get fresh schema after collections have been created - this bypasses cache
				const freshSchema = await getSchema({ bypassCache: true });
				const relationsService = new RelationsService({ schema: freshSchema, accountability });

				for (const relation of allRelations) {
					await relationsService.createOne(relation);
				}
			}

			return {
				type: 'text',
				data: results,
			};
		}
	},
});
