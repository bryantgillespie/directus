import { resolve } from 'node:path';
import { isPublishedVersionKey } from '@directus/constants';
import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import { isSystemCollection } from '@directus/system-data';
import type { Accountability, Item, PrimaryKey, SchemaOverview } from '@directus/types';
import {
	buildPayload,
	findIdentityConflict,
	findParentRelationPaths,
	findPathInitialValue,
	type ParentHop,
	type ParentRef,
	prefixPathFields,
	resolveWriteTarget,
	toArray,
	WRITE_TARGET_REFUSAL,
} from '@directus/utils';
import { isObject } from 'graphql-compose';
import { z } from 'zod';
import { CollectionsService } from '../../../services/collections.js';
import { ItemsService } from '../../../services/items.js';
import { VersionsService } from '../../../services/versions.js';
import { ensureVersionId, findVersionId } from '../../../utils/ensure-version-id.js';
import { requireText } from '../../../utils/require-text.js';
import type { ChatContext, ContextAttachment } from '../../chat/models/chat-request.js';
import { defineTool } from '../define-tool.js';
import {
	ItemInputSchema,
	ItemValidateSchema,
	PrimaryKeyInputSchema,
	PrimaryKeyValidateSchema,
	QueryInputSchema,
	QueryValidateSchema,
} from '../schema.js';
import { buildSanitizedQueryFromArgs } from '../utils.js';

const ITEM_TOOL_REFUSAL = {
	NO_KEYS: 'NO_KEYS',
	NO_PUBLISHED_SINGLETON: 'NO_PUBLISHED_SINGLETON',
	DRAFT_PAGE_UNKNOWN: 'DRAFT_PAGE_UNKNOWN',
} as const;

const PartialItemInputSchema = z.strictObject({
	collection: z.string(),
});

const ItemsValidateSchema = z.discriminatedUnion('action', [
	PartialItemInputSchema.extend({
		action: z.literal('create'),
		data: z.union([z.array(ItemValidateSchema), ItemValidateSchema]),
		query: QueryValidateSchema.optional(),
	}),
	PartialItemInputSchema.extend({
		action: z.literal('read'),
		keys: z.array(PrimaryKeyValidateSchema).optional(),
		query: QueryValidateSchema.optional(),
	}),
	PartialItemInputSchema.extend({
		action: z.literal('update'),
		data: z.union([z.array(ItemValidateSchema), ItemValidateSchema]),
		keys: z.array(PrimaryKeyValidateSchema).optional(),
		query: QueryValidateSchema.optional(),
	}),
	PartialItemInputSchema.extend({
		action: z.literal('delete'),
		keys: z.array(PrimaryKeyValidateSchema),
	}),
]);

const ItemsInputSchema = z.object({
	action: z.enum(['create', 'read', 'update', 'delete']).describe('The operation to perform'),
	collection: z.string().describe('The name of the collection'),
	query: QueryInputSchema.optional(),
	keys: z.array(PrimaryKeyInputSchema).optional(),
	data: z
		.union([z.array(ItemInputSchema), ItemInputSchema])
		.optional()
		.describe('Object when using keys, array with PKs for batch updates'),
});

type ItemsArgs = z.infer<typeof ItemsInputSchema>;
type VisualElementAttachment = Extract<ContextAttachment, { type: 'visual-element' }>;

export const items = defineTool<z.infer<typeof ItemsValidateSchema>>({
	name: 'items',
	description:
		'Reads and changes items in user collections. Use for content records like articles, products, pages, and other non-system collection data.',
	instructions: requireText(resolve(import.meta.dirname, './prompt.md')),
	keywords: ['content', 'records', 'entries', 'rows', 'publish', 'archive', 'status'],
	annotations: {
		title: 'Directus - Items',
		destructiveHint: true,
	},
	inputSchema: ItemsInputSchema,
	validateSchema: ItemsValidateSchema,
	readOnly: (input) => input.action === 'read',
	endpoint({ input, data }) {
		if (!isObject(data) || !('id' in data)) {
			return;
		}

		return ['content', input.collection, data['id']];
	},
	async handler({ args, schema, accountability, context }) {
		if (isSystemCollection(args.collection)) {
			throw new InvalidPayloadError({ reason: 'Cannot provide a core collection' });
		}

		if (args.collection in schema.collections === false) {
			throw new ForbiddenError();
		}

		const isSingleton = schema.collections[args.collection]?.singleton ?? false;

		const itemsService = new ItemsService(args.collection, {
			schema,
			accountability,
		});

		const collectionHasVersioning = createCollectionVersioningResolver(schema, accountability);
		const versionsService = new VersionsService({ schema, accountability });
		const readParent = createParentReader(versionsService, schema, accountability);

		if (args.action !== 'read' && (await writesUnderUnknownDraftPage(args, context, collectionHasVersioning, schema))) {
			throw new InvalidPayloadError({
				reason: formatVersioningRefusal(
					ITEM_TOOL_REFUSAL.DRAFT_PAGE_UNKNOWN,
					'The visual editor shows a draft but the site has not reported which page it is, so this change could reach the published page. Ask the user to turn on editing in the visual editor, then try again.',
				),
			});
		}

		// A singleton has one row, so creating it is an update; both go through the same draft checks
		if (isSingleton && (args.action === 'create' || args.action === 'update')) {
			if (Array.isArray(args.data)) {
				throw new InvalidPayloadError({ reason: 'Invalid data payload, object expected' });
			}

			const sanitizedQuery = await buildSanitizedQueryFromArgs(args, schema, accountability);
			const collectionIsVersioned = await collectionHasVersioning(args.collection);
			const needsVersionRouting = collectionIsVersioned || hasDraftVersionHint(args, context, schema, true);

			if (!needsVersionRouting) {
				await itemsService.upsertSingleton(args.data);

				return {
					type: 'text',
					data: (await itemsService.readSingleton(sanitizedQuery)) || null,
				};
			}

			const primaryKeyField = getPrimaryKeyField(schema, args.collection);
			const singleton = await itemsService.readSingleton({ fields: [primaryKeyField] });
			const singletonKey = singleton?.[primaryKeyField];

			// Without a row there's nothing to draft against, and writing one would publish it
			if (singletonKey === undefined || singletonKey === null) {
				throw new InvalidPayloadError({
					reason: formatVersioningRefusal(
						ITEM_TOOL_REFUSAL.NO_PUBLISHED_SINGLETON,
						'This singleton has no published row to save a draft of.',
					),
				});
			}

			const result = await updateWithVersionRouting({
				args,
				schema,
				accountability,
				context,
				sanitizedQuery,
				itemsService,
				versionsService,
				readParent,
				collectionHasVersioning,
				updates: [{ key: singletonKey as PrimaryKey, data: args.data }],
				isSingleton,
			});

			return {
				type: 'text',
				data: result[0] ?? null,
			};
		}

		if (args.action === 'create') {
			const data = toArray(args.data);

			if (
				isDraftVersionKey(args.query?.version) ||
				(await createsUnderDraftPage(data, args.collection, context, schema, collectionHasVersioning, readParent))
			) {
				throw new InvalidPayloadError({
					reason: formatVersioningRefusal(
						WRITE_TARGET_REFUSAL.VERSIONING_REQUIRED,
						'Creating items through a content version is not supported.',
					),
				});
			}

			const sanitizedQuery = await buildSanitizedQueryFromArgs(args, schema, accountability);
			const savedKeys = await itemsService.createMany(data);
			const result = await itemsService.readMany(savedKeys, sanitizedQuery);

			return {
				type: 'text',
				data: result || null,
			};
		}

		if (args.action === 'read') {
			const sanitizedQuery = await buildSanitizedQueryFromArgs(args, schema, accountability);
			let result;

			if (isSingleton) {
				result = await itemsService.readSingleton(sanitizedQuery);
			} else if (args.keys) {
				result = await itemsService.readMany(args.keys, sanitizedQuery);
			} else {
				result = await itemsService.readByQuery(sanitizedQuery);
			}

			return {
				type: 'text',
				data: result,
			};
		}

		if (args.action === 'update') {
			const sanitizedQuery = await buildSanitizedQueryFromArgs(args, schema, accountability);
			const collectionIsVersioned = await collectionHasVersioning(args.collection);
			const needsVersionRouting = collectionIsVersioned || hasDraftVersionHint(args, context, schema, false);

			if (needsVersionRouting) {
				const updates = getKeyedUpdates(args, getPrimaryKeyField(schema, args.collection));

				if (updates.length === 0) {
					throw new InvalidPayloadError({
						reason: formatVersioningRefusal(ITEM_TOOL_REFUSAL.NO_KEYS, 'Versioned updates require explicit item keys.'),
					});
				}

				const result = await updateWithVersionRouting({
					args,
					schema,
					accountability,
					context,
					sanitizedQuery,
					itemsService,
					versionsService,
					readParent,
					collectionHasVersioning,
					updates,
					isSingleton,
				});

				return {
					type: 'text',
					data: result,
				};
			}

			let updatedKeys: PrimaryKey[];

			if (Array.isArray(args.data)) {
				updatedKeys = await itemsService.updateBatch(args.data);
			} else if (args.keys) {
				updatedKeys = await itemsService.updateMany(args.keys, args.data);
			} else {
				updatedKeys = await itemsService.updateByQuery(sanitizedQuery, args.data);
			}

			const result = await itemsService.readMany(updatedKeys, sanitizedQuery);

			return {
				type: 'text',
				data: result,
			};
		}

		if (args.action === 'delete') {
			if (await deletesFromDraftPage(args, context, schema, collectionHasVersioning, readParent)) {
				throw new InvalidPayloadError({
					reason: formatVersioningRefusal(
						WRITE_TARGET_REFUSAL.VERSIONING_REQUIRED,
						'Deleting items through a content version is not supported.',
					),
				});
			}

			const deletedKeys = await itemsService.deleteMany(args.keys);

			return {
				type: 'text',
				data: deletedKeys,
			};
		}

		throw new Error('Invalid action.');
	},
});

type ParentReader = (parent: ParentRef, fields: string[]) => Promise<Item | null>;

/**
 * Reads a parent at its version to find where a child sits. A parent without that version yet reads as
 * published, since an unsaved draft equals published; the version is only created when something is saved.
 */
function createParentReader(
	versionsService: VersionsService,
	schema: SchemaOverview,
	accountability: Accountability | undefined,
): ParentReader {
	return async (parent, fields) => {
		const versionId = await findVersionId(versionsService, {
			collection: parent.collection,
			item: parent.key,
			versionKey: parent.versionKey,
		});

		const parentService = new ItemsService(parent.collection, { schema, accountability });

		return parentService.readOne(
			parent.key,
			versionId === null ? { fields } : { fields, version: parent.versionKey, versionRaw: false },
		);
	};
}

async function updateWithVersionRouting({
	args,
	schema,
	accountability,
	context,
	sanitizedQuery,
	itemsService,
	versionsService,
	readParent,
	collectionHasVersioning,
	updates,
	isSingleton,
}: {
	args: ItemsArgs;
	schema: SchemaOverview;
	accountability: Accountability | undefined;
	context: ChatContext | undefined;
	sanitizedQuery: Record<string, any>;
	itemsService: ItemsService;
	versionsService: VersionsService;
	readParent: ParentReader;
	collectionHasVersioning: (collection: string) => Promise<boolean>;
	updates: { key: PrimaryKey; data: Item }[];
	isSingleton: boolean;
}) {
	const results: unknown[] = [];
	const deferredReads: Array<{ index: number; parent: ParentRef; path: ParentHop[] }> = [];
	const pkField = getPrimaryKeyField(schema, args.collection);

	for (const update of updates) {
		const target = await resolveWriteTarget({
			schema,
			target: { collection: args.collection, key: update.key },
			hint: getVersionHint(args, update.key, context),
			collectionHasVersioning,
			readParent,
		});

		if (target.kind === 'refuse') {
			throw new InvalidPayloadError({ reason: formatVersioningRefusal(target.token, target.message) });
		}

		const conflict = findIdentityConflict(target, update.data, update.key, pkField);

		if (conflict) {
			throw new InvalidPayloadError({
				reason: formatVersioningRefusal(
					WRITE_TARGET_REFUSAL.IDENTITY_CONFLICT,
					`"${conflict}" can't be changed here; it decides which item the edit belongs to.`,
				),
			});
		}

		if (target.kind === 'published') {
			if (isSingleton) {
				await itemsService.upsertSingleton(update.data);
				results.push(await itemsService.readSingleton(sanitizedQuery));
			} else {
				await itemsService.updateOne(target.key, update.data);
				results.push(await itemsService.readOne(target.key, sanitizedQuery));
			}

			continue;
		}

		const payload = buildPayload(target, update.data, update.key);

		if (target.kind === 'item-version') {
			await saveToVersion(versionsService, target, payload);

			const readQuery = {
				...sanitizedQuery,
				version: target.versionKey,
				versionRaw: false,
			};

			if (isSingleton) {
				results.push(await itemsService.readSingleton(readQuery));
			} else {
				const readService = new ItemsService(args.collection, { schema, accountability });
				const items = await readService.readMany([target.key], readQuery);
				results.push(items[0] ?? null);
			}

			continue;
		}

		await saveToVersion(
			versionsService,
			{ collection: target.parent.collection, key: target.parent.key, versionKey: target.parent.versionKey },
			payload,
		);

		deferredReads.push({ index: results.length, parent: target.parent, path: target.path });
		results.push(null);
	}

	// Child rows don't get their own directus_versions entries when edits route through
	// a parent — the row exists against the parent collection. Reading the child at the
	// parent's version key would 403 in handleVersion. Read the parent at its version
	// instead and pluck the child out of the draft-merged relation array; this also
	// reflects draft edits accumulated across earlier turns, not just this call.
	for (const deferred of deferredReads) {
		const parentService = new ItemsService(deferred.parent.collection, { schema, accountability });
		const lastHop = deferred.path[deferred.path.length - 1]!;

		const requestedFields =
			Array.isArray(sanitizedQuery['fields']) && sanitizedQuery['fields'].length ? sanitizedQuery['fields'] : ['*'];

		const childFields = requestedFields.includes('*')
			? requestedFields
			: Array.from(new Set([lastHop.relation.childPkField, ...requestedFields]));

		const parentItem = await parentService.readOne(deferred.parent.key, {
			fields: prefixPathFields(deferred.path, childFields),
			version: deferred.parent.versionKey,
			versionRaw: false,
		});

		results[deferred.index] = parentItem ? findPathInitialValue(deferred.path, parentItem) : null;
	}

	return results;
}

function getKeyedUpdates(args: ItemsArgs, primaryKeyField: string): { key: PrimaryKey; data: Item }[] {
	if (Array.isArray(args.data)) {
		return args.data.map((item) => {
			const key = item[primaryKeyField];

			if (key === undefined || key === null) {
				throw new InvalidPayloadError({
					reason: formatVersioningRefusal(
						ITEM_TOOL_REFUSAL.NO_KEYS,
						`Batch updates against versions require "${primaryKeyField}".`,
					),
				});
			}

			return { key: key as PrimaryKey, data: item };
		});
	}

	if (args.keys) {
		return args.keys.map((key) => ({ key, data: { ...args.data } }));
	}

	return [];
}

function createCollectionVersioningResolver(schema: SchemaOverview, accountability: Accountability | undefined) {
	const cache = new Map<string, boolean>();
	let collectionsService: CollectionsService | null = null;

	return async function collectionHasVersioning(collection: string) {
		const cached = cache.get(collection);
		if (cached !== undefined) return cached;

		collectionsService ??= new CollectionsService({ schema, accountability });

		const collectionInfo = await collectionsService.readOne(collection);
		const hasVersioning = Boolean(collectionInfo.meta?.versioning);

		cache.set(collection, hasVersioning);

		return hasVersioning;
	};
}

/** The visual editor sends the page and version it shows. Elsewhere, the open route is the page. */
function getContextPage(context: ChatContext | undefined) {
	return context?.visualEditor?.page ?? context?.page;
}

/**
 * The editor shows a draft but doesn't know the page yet (e.g. the site's script isn't running). A collection
 * that can sit under a versioned one can't be routed to that draft, so writing it would go live (or, for a
 * versioned block, into its own draft that publishing the page wouldn't cover). Creating or deleting a
 * versioned item, such as the page itself, has no draft to go to either.
 */
async function writesUnderUnknownDraftPage(
	{ action, collection }: ItemsArgs,
	context: ChatContext | undefined,
	collectionHasVersioning: (collection: string) => Promise<boolean>,
	schema: SchemaOverview,
) {
	const editor = context?.visualEditor;
	if (!editor || editor.page || !isDraftVersionKey(editor.version)) return false;
	if (action !== 'update' && (await collectionHasVersioning(collection))) return true;

	for (const parent of Object.keys(schema.collections)) {
		if (parent === collection || isSystemCollection(parent)) continue;
		if (findParentRelationPaths(schema, parent, collection).length === 0) continue;
		if (await collectionHasVersioning(parent)) return true;
	}

	return false;
}

/**
 * Sends only this change; the server merges it into the stored draft while holding the version locked, so
 * edits others saved in the meantime are kept. The version is created here, on the first save.
 */
async function saveToVersion(versionsService: VersionsService, target: ParentRef, payload: Item) {
	const versionId = await ensureVersionId(versionsService, {
		collection: target.collection,
		item: target.key,
		versionKey: target.versionKey,
	});

	await versionsService.save(versionId, payload, { mergeChanges: true });
}

function getVersionHint(args: ItemsArgs, key: PrimaryKey, context: ChatContext | undefined) {
	const visualElement = context?.attachments?.find((attachment): attachment is VisualElementAttachment => {
		if (attachment.type !== 'visual-element') return false;
		if (attachment.data.collection !== args.collection) return false;

		return String(attachment.data.item) === String(key);
	});

	const visualElementParent = visualElement?.data.parent;
	const page = getContextPage(context);

	return {
		explicitVersion: args.query?.version,
		page: page?.collection === args.collection && String(page.item) !== String(key) ? undefined : page,
		attachment: visualElement
			? {
					collection: visualElement.data.collection,
					item: visualElement.data.item,
					version: visualElement.data.version,
					parent: visualElementParent
						? {
								collection: visualElementParent.collection,
								key: visualElementParent.item,
								versionKey: visualElementParent.version,
							}
						: null,
				}
			: null,
	};
}

/** Whether an update may belong to a draft: then it's routed, and refused rather than written live if it can't be placed */
function hasDraftVersionHint(
	args: ItemsArgs,
	context: ChatContext | undefined,
	schema: SchemaOverview,
	isSingleton: boolean,
) {
	if (isDraftVersionKey(args.query?.version)) return true;

	const page = getContextPage(context);

	if (page?.collection === args.collection && isDraftVersionKey(page.version)) {
		if (isSingleton) return true;

		const pkField = getPrimaryKeyField(schema, args.collection);
		const pageItemStr = String(page.item);

		const hasMatchingKey =
			args.keys?.some((k) => String(k) === pageItemStr) ||
			(Array.isArray(args.data) && args.data.some((d) => String(d[pkField]) === pageItemStr));

		if (hasMatchingKey) return true;
	}

	if (
		page?.collection &&
		isDraftVersionKey(page.version) &&
		findParentRelationPaths(schema, page.collection, args.collection).length > 0
	) {
		return true;
	}

	return (
		context?.attachments?.some((attachment) => {
			if (attachment.type !== 'visual-element') return false;
			if (attachment.data.collection !== args.collection) return false;
			if (isDraftVersionKey(attachment.data.version)) return true;

			return isDraftVersionKey(attachment.data.parent?.version);
		}) ?? false
	);
}

/** The draft page open in the editor, when its collection is versioned */
async function getDraftPage(
	context: ChatContext | undefined,
	collectionHasVersioning: (collection: string) => Promise<boolean>,
) {
	const page = getContextPage(context);
	if (!page?.collection || page.item === undefined || !isDraftVersionKey(page.version)) return null;
	if (!(await collectionHasVersioning(page.collection))) return null;

	return { collection: page.collection, item: page.item as PrimaryKey, version: page.version! };
}

/** Whether an item sits on the draft page (the page itself, or anywhere below it) */
async function isOnDraftPage(
	target: { collection: string; key: PrimaryKey },
	page: { collection: string; item: PrimaryKey; version: string },
	schema: SchemaOverview,
	collectionHasVersioning: (collection: string) => Promise<boolean>,
	readParent: ParentReader,
) {
	if (target.collection === page.collection) return String(target.key) === String(page.item);
	if (findParentRelationPaths(schema, page.collection, target.collection).length === 0) return false;

	const resolved = await resolveWriteTarget({
		schema,
		target,
		hint: { page: { collection: page.collection, item: page.item, version: page.version } },
		collectionHasVersioning: async (collection) =>
			collection === target.collection ? false : collectionHasVersioning(collection),
		readParent,
	});

	return resolved.kind === 'parent-version';
}

/** Deletes are refused only for items of the draft page: the page, its blocks, or a draft element */
async function deletesFromDraftPage(
	args: ItemsArgs,
	context: ChatContext | undefined,
	schema: SchemaOverview,
	collectionHasVersioning: (collection: string) => Promise<boolean>,
	readParent: ParentReader,
) {
	const keys = args.keys ?? [];

	const attachedDraft = context?.attachments?.some(
		(attachment) =>
			attachment.type === 'visual-element' &&
			attachment.data.collection === args.collection &&
			keys.some((key) => String(key) === String(attachment.data.item)) &&
			(isDraftVersionKey(attachment.data.version) || isDraftVersionKey(attachment.data.parent?.version)),
	);

	if (attachedDraft) return true;

	const page = await getDraftPage(context, collectionHasVersioning);
	if (!page) return false;

	for (const key of keys) {
		const target = { collection: args.collection, key };
		if (await isOnDraftPage(target, page, schema, collectionHasVersioning, readParent)) return true;
	}

	return false;
}

/** Creates are refused only when they'd attach to the draft page or one of its blocks through a foreign key */
async function createsUnderDraftPage(
	data: Item[],
	collection: string,
	context: ChatContext | undefined,
	schema: SchemaOverview,
	collectionHasVersioning: (collection: string) => Promise<boolean>,
	readParent: ParentReader,
) {
	const page = await getDraftPage(context, collectionHasVersioning);
	if (!page) return false;

	const foreignKeys = schema.relations.filter(
		(relation) => relation.collection === collection && relation.related_collection,
	);

	for (const row of data) {
		for (const relation of foreignKeys) {
			const value = row[relation.field];
			const relatedPk = getPrimaryKeyField(schema, relation.related_collection!);
			const key = isObject(value) ? (value as Item)[relatedPk] : value;
			if (key === undefined || key === null || isObject(key)) continue;

			const target = { collection: relation.related_collection!, key: key as PrimaryKey };
			if (await isOnDraftPage(target, page, schema, collectionHasVersioning, readParent)) return true;
		}
	}

	return false;
}

function isDraftVersionKey(versionKey: string | null | undefined) {
	return Boolean(versionKey && !isPublishedVersionKey(versionKey));
}

function formatVersioningRefusal(token: string, message: string) {
	if (token === WRITE_TARGET_REFUSAL.VERSIONING_REQUIRED) return `[VERSIONING_REQUIRED] ${message}`;
	return `[VERSIONING_REQUIRED:${token}] ${message}`;
}

function getPrimaryKeyField(schema: SchemaOverview, collection: string) {
	return schema.collections[collection]?.primary ?? 'id';
}
