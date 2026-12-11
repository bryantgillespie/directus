import { Action, isPublishedVersionKey, VERSION_KEY_DRAFT } from '@directus/constants';
import {
	ForbiddenError,
	InvalidPayloadError,
	UnprocessableContentError,
	VersionHashMismatchError,
} from '@directus/errors';
import {
	type AbstractServiceOptions,
	type ActionEventParams,
	type ContentVersion,
	type Item,
	type MutationOptions,
	type PrimaryKey,
	type Query,
	type QueryOptions,
	type SchemaOverview,
} from '@directus/types';
import { deepMapWithSchema, getRelationInfo } from '@directus/utils';
import Joi from 'joi';
import type { Knex } from 'knex';
import { assign, get, isEqual, isNil, isPlainObject, pick } from 'lodash-es';
import objectHash from 'object-hash';
import { getCache } from '../cache.js';
import { getHelpers } from '../database/helpers/index.js';
import { getDatabaseClient } from '../database/index.js';
import emitter from '../emitter.js';
import { validateAccess } from '../permissions/modules/validate-access/validate-access.js';
import { getCollectionFromSchema } from '../utils/schema/get-collection-from-schema.js';
import { shouldClearCache } from '../utils/should-clear-cache.js';
import { transaction } from '../utils/transaction.js';
import { applyJsonListChanges, getJsonListChangeFields, mergeDelta } from '../utils/versioning/merge-delta.js';
import { splitRecursive } from '../utils/versioning/split-recursive.js';
import { ActivityService } from './activity.js';
import { ItemsService } from './items.js';
import { PayloadService } from './payload.js';
import { RevisionsService } from './revisions.js';

const ALTERATION_ACTIONS = ['create', 'update', 'delete'] as const;

export class VersionsService extends ItemsService<ContentVersion> {
	constructor(options: AbstractServiceOptions) {
		super('directus_versions', options);
	}

	private async validateCreateData(data: Partial<Item>): Promise<void> {
		const versionCreateSchema = Joi.object({
			key: Joi.string().required(),
			name: Joi.string().allow(null),
			collection: Joi.string().required(),
			item: Joi.string().allow(null),
		});

		const itemLess = isNil(data['item']);

		const { error } = versionCreateSchema.validate(data);
		if (error) throw new InvalidPayloadError({ reason: error.message });

		// Reserves the "published" version key for the version query parameter
		if (isPublishedVersionKey(data['key']))
			throw new InvalidPayloadError({ reason: `"${data['key']}" is a reserved version key` });

		if (itemLess && data['key'] !== VERSION_KEY_DRAFT) {
			throw new InvalidPayloadError({
				reason: `"key" must be "${VERSION_KEY_DRAFT}" for versions not linked to an item`,
			});
		}

		if (this.accountability) {
			try {
				await validateAccess(
					itemLess
						? {
								accountability: this.accountability,
								action: 'read',
								collection: data['collection'],
							}
						: {
								accountability: this.accountability,
								action: 'read',
								collection: data['collection'],
								primaryKeys: [data['item']],
							},
					{
						schema: this.schema,
						knex: this.knex,
					},
				);
			} catch {
				throw new ForbiddenError();
			}
		}

		const { CollectionsService } = await import('./collections.js');

		const collectionsService = new CollectionsService({
			knex: this.knex,
			schema: this.schema,
		});

		const existingCollection = await collectionsService.readOne(data['collection']);

		if (!existingCollection.meta?.versioning) {
			throw new UnprocessableContentError({
				reason: `Content Versioning is not enabled for collection "${data['collection']}"`,
			});
		}

		const isSingleton = !!this.schema.collections[data['collection']]?.singleton;

		// singleton collections should only allow one item-less version,
		// regular collections can have unlimited
		if (itemLess) {
			if (isSingleton) {
				await this.assertSingletonEmpty(data['collection']);
			} else {
				return;
			}
		}

		const sudoService = new VersionsService({
			knex: this.knex,
			schema: this.schema,
		});

		const existingVersions = (await sudoService.readByQuery({
			aggregate: { count: ['*'] },
			filter: {
				key: { _eq: data['key'] },
				collection: { _eq: data['collection'] },
				item: itemLess ? { _null: true } : { _eq: data['item'] },
			},
		})) as any[];

		if (existingVersions[0]['count'] > 0) {
			throw new UnprocessableContentError({
				reason: itemLess
					? `Singleton collection "${data['collection']}" already has an item-less version`
					: `Version "${data['key']}" already exists for item "${data['item']}" in collection "${data['collection']}"`,
			});
		}
	}

	async getMainItem(collection: string, item: PrimaryKey, query?: Query): Promise<Item> {
		const itemsService = new ItemsService(collection, {
			knex: this.knex,
			accountability: this.accountability,
			schema: this.schema,
		});

		return await itemsService.readOne(item, query);
	}

	async verifyHash(
		collection: string,
		item: PrimaryKey,
		hash: string,
	): Promise<{ outdated: boolean; mainHash: string }> {
		const mainItem = await this.getMainItem(collection, item);

		const mainHash = objectHash(mainItem);

		return { outdated: hash !== mainHash, mainHash };
	}

	async getVersionSaves(key: string, collection: string, item: PrimaryKey | null, mapDelta = true) {
		let itemFilter = {};

		if (item) {
			itemFilter = { item: { _eq: item } };
		}

		let versions = await this.readByQuery({
			filter: {
				key: { _eq: key },
				collection: { _eq: collection },
				...itemFilter,
			},
			limit: -1,
		});

		if (mapDelta) {
			versions = versions.map((version) => {
				if (version.delta) {
					version.delta = this.mapDelta(version);
				}

				return version;
			});
		}

		return versions;
	}

	override async createOne(data: Partial<Item>, opts?: MutationOptions): Promise<PrimaryKey> {
		await this.validateCreateData(data);

		if (data['item']) {
			const mainItem = await this.getMainItem(data['collection'], data['item']);

			data['hash'] = objectHash(mainItem);
		} else {
			data['hash'] = null;
		}

		return super.createOne(data, opts);
	}

	override async readOne(key: PrimaryKey, query: Query = {}, opts?: QueryOptions): Promise<ContentVersion> {
		const version = await super.readOne(key, query, opts);

		if (version?.delta) version.delta = this.mapDelta(version);

		return version;
	}

	override async createMany(data: Partial<Item>[], opts?: MutationOptions): Promise<PrimaryKey[]> {
		if (!Array.isArray(data)) {
			throw new InvalidPayloadError({ reason: 'Input should be an array of items' });
		}

		const keyCombos = new Set();

		for (const item of data) {
			// Itemless versions are allowed to share a key within a collection
			if (isNil(item['item'])) continue;

			const keyCombo = `${item['key']}-${item['collection']}-${item['item']}`;

			if (keyCombos.has(keyCombo)) {
				throw new UnprocessableContentError({
					reason: `Cannot create multiple versions on "${item['item']}" in collection "${item['collection']}" with the same key "${item['key']}"`,
				});
			}

			keyCombos.add(keyCombo);
		}

		return super.createMany(data, opts);
	}

	override async updateMany(keys: PrimaryKey[], data: Partial<Item>, opts?: MutationOptions): Promise<PrimaryKey[]> {
		// Only allow updates on "key", "item" and "name" fields
		const versionUpdateSchema = Joi.object({
			key: Joi.string(),
			name: Joi.string().allow(null),
			item: Joi.string().allow(null),
		});

		const { error } = versionUpdateSchema.validate(data);
		if (error) throw new InvalidPayloadError({ reason: error.message });

		// Reserves the "published" version key for the version query parameter
		if (isPublishedVersionKey(data['key']))
			throw new InvalidPayloadError({ reason: `"${data['key']}" is a reserved version key` });

		const keyCombos = new Set();

		for (const pk of keys) {
			const existingVersion = await this.readOne(pk, { fields: ['collection', 'item', 'key'] });

			const collection = existingVersion.collection;
			const item = 'item' in data ? data['item'] : existingVersion.item;
			const key = 'key' in data ? data['key'] : existingVersion.key;

			if (key !== VERSION_KEY_DRAFT && item === null) {
				throw new InvalidPayloadError({
					reason: `"key" must be "${VERSION_KEY_DRAFT}" for versions not linked to an item`,
				});
			}

			if (item === null) {
				if (this.schema.collections[collection]?.singleton) {
					await this.assertSingletonEmpty(collection);

					const existingItemless = (await super.readByQuery({
						aggregate: { count: ['*'] },
						filter: {
							id: { _neq: pk },
							collection: { _eq: collection },
							item: { _null: true },
						},
					})) as any[];

					if (existingItemless[0]['count'] > 0) {
						throw new UnprocessableContentError({
							reason: `Singleton collection "${collection}" already has an item-less version`,
						});
					}
				}

				continue;
			}

			const keyCombo = `${key}-${collection}-${item}`;

			if (keyCombos.has(keyCombo)) {
				throw new UnprocessableContentError({
					reason: `Cannot update multiple versions on "${item}" in collection "${collection}" to the same key "${key}"`,
				});
			}

			keyCombos.add(keyCombo);

			const existingVersions = await super.readByQuery({
				aggregate: { count: ['*'] },
				filter: {
					id: { _neq: pk },
					key: { _eq: key },
					collection: { _eq: collection },
					item: { _eq: item },
				},
			});

			if ((existingVersions as any)[0]['count'] > 0) {
				throw new UnprocessableContentError({
					reason: `Version "${key}" already exists for item "${item}" in collection "${collection}"`,
				});
			}
		}

		return super.updateMany(keys, data, opts);
	}

	/**
	 * With `mergeChanges`, relational changes are merged into the stored ones instead of replacing them, so
	 * editors saving different rows of the same field at once all keep their edits. The read and write then
	 * run in one transaction with the version row locked.
	 */
	async save(
		key: PrimaryKey,
		delta: Partial<Item>,
		opts?: {
			patchRevision?: boolean;
			mergeChanges?: boolean;
			bypassEmitAction?: MutationOptions['bypassEmitAction'];
			/** Internal: the caller already ran `authorizeSave` for this save */
			authorized?: boolean;
		},
	): Promise<Partial<Item>> {
		if (opts?.mergeChanges && !this.knex.isTransaction) {
			// Checks access (and a valid key) outside the transaction. A read inside it before the lock would fix
			// MySQL's snapshot early, and the merge would then miss a save committed while this one waited.
			const version = await super.readOne(key, { fields: ['id', 'collection', 'item', 'delta'] });
			const { collection, item } = version;
			await this.authorizeSave(collection, item, delta, version['delta']);

			// Events and the cache clear wait for the commit, so listeners never read the version before it changed
			let events: ActionEventParams[] = [];

			const result = await transaction(this.knex, (trx) => {
				// A retried attempt starts over, so a rolled back attempt's events are never sent
				const attempt: ActionEventParams[] = [];
				events = attempt;

				return new VersionsService({ schema: this.schema, accountability: this.accountability, knex: trx }).save(
					key,
					delta,
					{ ...opts, authorized: true, bypassEmitAction: (event) => attempt.push(event) },
				);
			});

			const { cache } = getCache();
			if (shouldClearCache(cache, undefined, collection)) await cache.clear();

			for (const event of events) emitter.emitAction(event.event, event.meta, event.context);

			return result;
		}

		// Passed only when deferring, so plain saves call the services exactly as before
		const deferred: [] | [MutationOptions] = opts?.bypassEmitAction
			? [{ bypassEmitAction: opts.bypassEmitAction, autoPurgeCache: false }]
			: [];

		if (opts?.mergeChanges) {
			// Locks before any read, so the version is read after the lock is held. SQLite has no row locks, and its transactions already run one at a time. No limit on the select,
			// since Oracle rejects FOR UPDATE on the subquery Knex builds for one.
			if (getDatabaseClient(this.knex) !== 'sqlite') {
				await this.knex.select('id').from('directus_versions').where('id', key).forUpdate();
			}
		}

		const version = await super.readOne(key);

		const payloadService = new PayloadService(this.collection, {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
		});

		const { item, collection, delta: existingDelta } = version;

		if (!opts?.authorized) await this.authorizeSave(collection, item, delta, existingDelta);

		const collectionInfo = getCollectionFromSchema(this.schema, collection);

		let revisionDelta = await payloadService.prepareDelta(delta);

		// Only store activity and revisions for versions associated with an item,
		// and only when the underlying collection's tracking is enabled.
		if (item) {
			const trackingAccountability = collectionInfo.accountability;

			if (trackingAccountability !== null) {
				const revisionsService = new RevisionsService({
					knex: this.knex,
					schema: this.schema,
				});

				// In patch mode, try to coalesce into the most recent revision for this version
				// instead of appending a new activity + revision pair.
				let patchedExistingRevision = false;

				if (opts?.patchRevision && trackingAccountability === 'all') {
					const [latestRevision] = await revisionsService.readByQuery({
						filter: { version: { _eq: key } },
						sort: ['-activity.timestamp'],
						limit: 1,
						fields: ['id', 'data', 'delta', 'activity.user'],
					});

					// Only coalesce when the latest revision was authored by the current user.
					// Otherwise we'd silently rewrite another user's revision with our content while
					// leaving the linked activity attributed to the original author — breaking the audit trail.
					const currentUser = this.accountability?.user ?? null;
					const latestRevisionUser = (latestRevision?.['activity'] as { user?: string | null })?.user ?? null;

					if (latestRevision && latestRevisionUser === currentUser) {
						const mergedRevisionData = assign({}, latestRevision['data'], revisionDelta);
						const mergedRevisionDelta = assign({}, latestRevision['delta'], revisionDelta);

						await revisionsService.updateOne(
							latestRevision['id'],
							{
								data: mergedRevisionData,
								delta: mergedRevisionDelta,
							},
							...deferred,
						);

						patchedExistingRevision = true;
					}
				}

				// Fall through to create-new path when not patching, or when patching had nothing to coalesce.
				if (!patchedExistingRevision) {
					const activityService = new ActivityService({
						knex: this.knex,
						schema: this.schema,
					});

					const activity = await activityService.createOne(
						{
							action: Action.VERSION_SAVE,
							user: this.accountability?.user ?? null,
							collection,
							ip: this.accountability?.ip ?? null,
							user_agent: this.accountability?.userAgent ?? null,
							origin: this.accountability?.origin ?? null,
							item,
						},
						...deferred,
					);

					if (trackingAccountability === 'all') {
						await revisionsService.createOne(
							{
								activity,
								version: key,
								collection,
								item,
								data: revisionDelta,
								delta: revisionDelta,
							},
							...deferred,
						);
					}
				}
			}
		}

		revisionDelta = revisionDelta ? revisionDelta : null;

		const helpers = getHelpers(this.knex);
		const date = new Date(helpers.date.writeTimestamp(new Date().toISOString()));

		this.trackChanges(revisionDelta, collection, existingDelta, date);

		const sudoService = new ItemsService(this.collection, {
			knex: this.knex,
			schema: this.schema,
			accountability: {
				...this.accountability!,
				admin: true,
			},
		});

		// A change to part of a list in a JSON field applies to the draft's list, or the published one if the draft has none
		const jsonFields = getJsonListChangeFields(this.schema, collection, existingDelta ?? {}, revisionDelta ?? {});
		let published: Record<string, any> = {};

		if (jsonFields.length && item != null) {
			const itemsService = new ItemsService(collection, { knex: this.knex, schema: this.schema });
			published = (await itemsService.readOne(item, { fields: jsonFields })) ?? {};
		}

		const finalVersionDelta = opts?.mergeChanges
			? mergeDelta(this.schema, collection, existingDelta ?? {}, revisionDelta ?? {}, published)
			: assign(
					{},
					existingDelta,
					applyJsonListChanges(this.schema, collection, existingDelta ?? {}, revisionDelta ?? {}, published),
				);

		await sudoService.updateOne(key, { delta: finalVersionDelta }, ...deferred);

		const { cache } = getCache();

		if (shouldClearCache(cache, deferred[0], collection)) {
			cache.clear();
		}

		return finalVersionDelta;
	}

	/**
	 * A save may only touch what the caller could read and edit directly: the version's item and the fields the
	 * change sets on it, and the collections of related rows it creates, updates, or deletes. Promoting checks the
	 * final write again with the promoter's permissions.
	 */
	private async authorizeSave(
		collection: string,
		item: PrimaryKey | null,
		delta: Partial<Item>,
		storedDelta: Partial<Item> | null,
	) {
		if (!this.accountability || this.accountability.admin) return;

		const context = { schema: this.schema, knex: this.knex };
		const accountability = this.accountability;
		const collectionInfo = this.schema.collections[collection];

		const fields = Object.keys(delta ?? {}).filter(
			(field) => field in (collectionInfo?.fields ?? {}) && field !== collectionInfo?.primary,
		);

		const primaryKeys = item ? [item] : undefined;

		await validateAccess({ accountability, action: 'read', collection, ...(primaryKeys && { primaryKeys }) }, context);

		await validateAccess(
			{ accountability, action: item ? 'update' : 'create', collection, fields, ...(primaryKeys && { primaryKeys }) },
			context,
		);

		const stored = new Map<string, Record<string, unknown>>();
		indexRows(this.schema, collection, storedDelta, stored);

		const nested = new Set<string>();
		await collectRelatedActions({ schema: this.schema, knex: this.knex, stored }, collection, delta, nested);

		for (const entry of nested) {
			const [action, related] = entry.split(':') as ['create' | 'update' | 'delete', string];
			await validateAccess({ accountability, action, collection: related }, context);
		}
	}

	async promote(version: PrimaryKey, opts?: { mainHash: string; fields?: string[] }) {
		const { collection, item, delta } = (await super.readOne(version)) as ContentVersion;

		if (item && typeof opts?.mainHash !== 'string') {
			throw new InvalidPayloadError({ reason: `"mainHash" field is required` });
		}

		// will throw an error if the accountability does not have permission to create/update the item
		if (this.accountability) {
			await validateAccess(
				item
					? {
							accountability: this.accountability,
							action: 'update',
							collection,
							primaryKeys: [item],
						}
					: {
							accountability: this.accountability,
							action: 'create',
							collection,
						},
				{
					schema: this.schema,
					knex: this.knex,
				},
			);
		}

		if (!delta) {
			throw new UnprocessableContentError({
				reason: `No changes to promote`,
			});
		}

		if (item) {
			const { outdated, mainHash } = await this.verifyHash(collection, item, opts?.mainHash as string);

			if (outdated) {
				throw new VersionHashMismatchError({ mainHash });
			}
		}

		const { rawDelta, defaultOverwrites } = splitRecursive(delta);

		const payloadToUpdate = opts?.fields ? pick(rawDelta, opts.fields) : rawDelta;

		const itemsService = new ItemsService(collection, {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
		});

		const payloadAfterHooks = await emitter.emitFilter(
			['items.promote', `${collection}.items.promote`],
			payloadToUpdate,
			{
				collection,
				item,
				version,
			},
			{
				database: this.knex,
				schema: this.schema,
				accountability: this.accountability,
			},
		);

		let updatedItemKey;

		if (item) {
			updatedItemKey = await itemsService.updateOne(item, payloadAfterHooks, {
				overwriteDefaults: defaultOverwrites as any,
			});
		} else {
			await this.assertSingletonEmpty(collection);

			updatedItemKey = await itemsService.createOne(payloadAfterHooks, {
				overwriteDefaults: defaultOverwrites as any,
			});

			await this.updateOne(version, { item: String(updatedItemKey) });
		}

		emitter.emitAction(
			['items.promote', `${collection}.items.promote`],
			{
				payload: payloadAfterHooks,
				collection,
				item: updatedItemKey,
				version,
			},
			{
				database: this.knex,
				schema: this.schema,
				accountability: this.accountability,
			},
		);

		return updatedItemKey;
	}

	/** Only items are stamped, never the contents of a field's own value (e.g. the blocks of a json field) */
	private trackChanges(
		delta: Partial<Item> | null,
		collection: string,
		existingDelta: Partial<Item> | null,
		date: Date,
	) {
		const walk = (value: unknown, collection: string, path: string[]) => {
			if (Array.isArray(value)) {
				value.forEach((entry, index) => walk(entry, collection, [...path, String(index)]));
				return;
			}

			if (!isPlainObject(value)) return;

			const object = value as Record<string, any>;
			const existing = get(existingDelta, path);

			if (!existing || !isEqual(existing, object)) {
				object['_user'] = this.accountability?.user;
				object['_date'] = date;
			}

			// Each list is optional, so a payload may carry only the ones it needs
			if (ALTERATION_ACTIONS.some((action) => Array.isArray(object[action]))) {
				for (const action of ALTERATION_ACTIONS) {
					walk(object[action], collection, [...path, action]);
				}

				return;
			}

			for (const [field, child] of Object.entries(object)) {
				if (!isPlainObject(child) && !Array.isArray(child)) continue;

				const relatedCollection = this.getRelatedCollection(collection, field, object);

				if (relatedCollection) walk(child, relatedCollection, [...path, field]);
			}
		};

		walk(delta, collection, []);
	}

	private getRelatedCollection(collection: string, field: string, object: Record<string, any>): string | null {
		const { relation, relationType } = getRelationInfo(this.schema.relations, collection, field);

		if (!relation) return null;

		let related: unknown = relation.collection;

		if (relationType === 'm2o') related = relation.related_collection;
		// The related collection of an m2a is stored on the item itself, which may not be part of the delta
		if (relationType === 'a2o') related = object[relation.meta!.one_collection_field!];

		if (typeof related !== 'string' || !(related in this.schema.collections)) return null;

		return related;
	}

	private async assertSingletonEmpty(collection: string): Promise<void> {
		const collectionMeta = this.schema.collections[collection];

		if (!collectionMeta?.singleton) return;

		const existingRow = await this.knex(collection).first(collectionMeta.primary);

		if (existingRow) {
			throw new UnprocessableContentError({
				reason: `Singleton collection "${collection}" already contains an item`,
			});
		}
	}

	private mapDelta(version: ContentVersion) {
		const delta = version.delta ?? {};
		const collectionInfo = getCollectionFromSchema(this.schema, version.collection);
		delta[collectionInfo.primary] = version.item;

		return deepMapWithSchema(
			delta,
			([key, value], context) => {
				if (key === '_user' || key === '_date') return;

				if (context.collection.primary in context.object) {
					if (context.field.special.includes('user-updated')) {
						return [key, context.object['_user']];
					}

					if (context.field.special.includes('date-updated')) {
						return [key, context.object['_date']];
					}
				} else {
					if (context.field.special.includes('user-created')) {
						return [key, context.object['_user']];
					}

					if (context.field.special.includes('date-created')) {
						return [key, context.object['_date']];
					}
				}

				if (key in context.object) return [key, value];

				return undefined;
			},
			{ collection: version.collection, schema: this.schema },
			{ mapNonExistentFields: true, detailedUpdateSyntax: true },
		);
	}
}

/** How deep relational changes may nest; deeper saves are refused rather than left unchecked */
const MAX_DEPTH = 10;

type RelatedContext = {
	schema: SchemaOverview;
	knex: Knex;
	/** The stored delta's rows by "collection:key", for what a save leaves out */
	stored: Map<string, Record<string, unknown>>;
};

/**
 * The related collections a delta writes to and how, as "action:collection" (e.g. "create:blocks"), following
 * relational changes and nested related items down through the schema.
 */
async function collectRelatedActions(
	context: RelatedContext,
	collection: string,
	value: unknown,
	found: Set<string>,
	depth = 0,
) {
	if (!isPlainObject(value)) return;

	if (depth > MAX_DEPTH) {
		throw new InvalidPayloadError({ reason: `Relational changes can't be nested more than ${MAX_DEPTH} levels deep` });
	}

	const { schema } = context;
	const row = value as Record<string, unknown>;

	for (const [field, nested] of Object.entries(row)) {
		const { relation, relationType } = getRelationInfo(schema.relations, collection, field);
		if (!relation || !relationType) continue;

		let related: unknown = getRelatedCollection(relation, relationType, row);

		// The merge takes a many-to-any row's collection from the draft or the database when the save leaves it out
		if (relationType === 'a2o' && related == null && isPlainObject(nested)) {
			related = await findStoredCollection(context, collection, row, relation.meta!.one_collection_field!);

			if (related == null) {
				throw new InvalidPayloadError({
					reason: `"${relation.meta!.one_collection_field}" is required to change "${field}" in "${collection}"`,
				});
			}
		}

		// Anything but an allowed collection name would skip the check below and break the stored draft
		if (relationType === 'a2o' && related != null) {
			const allowed = relation.meta?.one_allowed_collections ?? [];

			if (typeof related !== 'string' || !allowed.includes(related)) {
				throw new InvalidPayloadError({
					reason: `"${relation.meta!.one_collection_field}" in "${collection}" must be one of the allowed collections`,
				});
			}
		}

		if (typeof related !== 'string' || !(related in schema.collections)) continue;

		// Removing a row from a one-to-many only unlinks it unless the relation deletes deselected rows
		const removes = relationType === 'o2m' && relation.meta?.one_deselect_action === 'delete' ? 'delete' : 'update';

		for (const [listed, entry] of listEntries(schema, related, nested)) {
			let action = listed === 'delete' ? removes : listed;

			// Publishing creates a to-one row whose key doesn't exist yet, so it takes create, not update
			if (listed === 'update' && relationType !== 'o2m' && !(await rowExists(context, related, entry))) {
				action = 'create';
			}

			found.add(`${action}:${related}`);
			await collectRelatedActions(context, related, entry, found, depth + 1);
		}
	}
}

/** Every row of a stored delta by collection and key */
function indexRows(
	schema: SchemaOverview,
	collection: string,
	value: unknown,
	rows: Map<string, Record<string, unknown>>,
	depth = 0,
) {
	if (!isPlainObject(value) || depth > MAX_DEPTH) return;

	const row = value as Record<string, unknown>;
	const key = row[schema.collections[collection]?.primary ?? 'id'];
	if (key != null) rows.set(`${collection}:${String(key)}`, row);

	for (const [field, nested] of Object.entries(row)) {
		const { relation, relationType } = getRelationInfo(schema.relations, collection, field);
		if (!relation || !relationType) continue;

		const related = getRelatedCollection(relation, relationType, row);
		if (typeof related !== 'string' || !(related in schema.collections)) continue;

		for (const [, entry] of listEntries(schema, related, nested)) indexRows(schema, related, entry, rows, depth + 1);
	}
}

async function findStoredCollection(
	{ schema, knex, stored }: RelatedContext,
	collection: string,
	row: Record<string, unknown>,
	collectionField: string,
) {
	const primaryKey = schema.collections[collection]?.primary ?? 'id';
	const key = row[primaryKey];
	if (key == null) return null;

	const fromDraft = stored.get(`${collection}:${String(key)}`)?.[collectionField];
	if (fromDraft != null) return fromDraft;

	const fromDatabase = await knex.select(collectionField).from(collection).where(primaryKey, key).first();
	return fromDatabase?.[collectionField] ?? null;
}

async function rowExists({ schema, knex, stored }: RelatedContext, collection: string, row: unknown) {
	const primaryKey = schema.collections[collection]!.primary;
	const key = (row as Record<string, unknown>)[primaryKey];
	if (stored.has(`${collection}:${String(key)}`)) return true;

	return !!(await knex.select(primaryKey).from(collection).where(primaryKey, key).first());
}

function getRelatedCollection(
	relation: NonNullable<ReturnType<typeof getRelationInfo>['relation']>,
	relationType: NonNullable<ReturnType<typeof getRelationInfo>['relationType']>,
	row: Record<string, unknown>,
): unknown {
	if (relationType === 'o2m') return relation.collection;
	if (relationType === 'm2o') return relation.related_collection;
	if (relationType === 'a2o') return row[relation.meta!.one_collection_field!];
	return null;
}

/** The rows a relational value lists, with the action each takes */
function listEntries(schema: SchemaOverview, related: string, nested: unknown): [string, unknown][] {
	const entries: [string, unknown][] = [];

	if (isPlainObject(nested) && ALTERATION_ACTIONS.some((action) => Array.isArray((nested as any)[action]))) {
		for (const action of ALTERATION_ACTIONS) {
			for (const entry of ((nested as any)[action] ?? []) as unknown[]) entries.push([action, entry]);
		}
	} else if (Array.isArray(nested)) {
		for (const entry of nested) entries.push(['update', entry]);
	} else if (isPlainObject(nested)) {
		const primaryKey = schema.collections[related]!.primary;
		entries.push([(nested as Record<string, unknown>)[primaryKey] != null ? 'update' : 'create', nested]);
	}

	return entries;
}
