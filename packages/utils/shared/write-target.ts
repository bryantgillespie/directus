import { isPublishedVersionKey } from '@directus/constants';
import type { Item, PrimaryKey, Relation, RelationMeta, SchemaOverview } from '@directus/types';
import { isObject } from './is-object.js';

type RelationWithOneField = Relation & { meta: RelationMeta & { one_field: string } };
type ParentJunctionRelation = Relation & {
	meta: RelationMeta & { one_field: string; junction_field: string };
};

export const WRITE_TARGET_REFUSAL = {
	VERSIONING_REQUIRED: 'VERSIONING_REQUIRED',
	NO_PARENT_CONTEXT: 'NO_PARENT_CONTEXT',
	NO_PARENT_PATH: 'NO_PARENT_PATH',
	MULTI_RELATION: 'MULTI_RELATION',
	RELATED_NOT_FOUND: 'RELATED_ITEM_NOT_FOUND',
	STALE_ATTACHMENT: 'STALE_ATTACHMENT',
	VERSION_CONFLICT: 'VERSION_CONFLICT',
	IDENTITY_CONFLICT: 'IDENTITY_CONFLICT',
} as const;

/** How many relations deep a block may sit under its page, e.g. page → section → column → card */
const MAX_PATH_DEPTH = 4;

export type WriteTargetRefusalToken = (typeof WRITE_TARGET_REFUSAL)[keyof typeof WRITE_TARGET_REFUSAL];

export type ParentRef = {
	collection: string;
	key: PrimaryKey;
	versionKey: string;
};

export type VersionHint = {
	explicitVersion?: string | null | undefined;
	page?:
		| {
				collection?: string | undefined;
				item?: PrimaryKey | undefined;
				version?: string | null | undefined;
		  }
		| null
		| undefined;
	attachment?:
		| {
				collection?: string | undefined;
				item?: PrimaryKey | undefined;
				version?: string | null | undefined;
				parent?:
					| {
							collection: string;
							key: PrimaryKey;
							versionKey?: string | null | undefined;
					  }
					| null
					| undefined;
		  }
		| null
		| undefined;
};

export type ParentRelation =
	| { kind: 'o2m'; parentField: string; childPkField: string; foreignKeyField?: string }
	| {
			kind: 'm2m';
			parentField: string;
			junctionCollection: string;
			junctionPkField: string;
			junctionField: string;
			junctionItem: Item;
			childPkField: string;
	  }
	| {
			kind: 'm2a';
			parentField: string;
			junctionCollection: string;
			junctionPkField: string;
			junctionField: string;
			collectionField: string;
			junctionItem: Item;
			childPkField: string;
	  }
	| { kind: 'm2o'; parentField: string; childPkField: string };

export type WriteTarget =
	| { kind: 'published'; collection: string; key: PrimaryKey }
	| { kind: 'item-version'; collection: string; key: PrimaryKey; versionKey: string }
	| {
			kind: 'parent-version';
			parent: ParentRef;
			/** The relations from the parent down to the target, one per level; the last one holds the target */
			path: ParentHop[];
			/** The last relation in `path` */
			relation: ParentRelation;
			parentItem: Item;
	  };

/** One level from an item down to a child: the relation, and the child it reaches */
export type ParentHop = { relation: ParentRelation; collection: string; key: PrimaryKey };

/** A relation candidate on a path, with the collection it leads to */
export type PathCandidate = ParentRelationCandidate & { collection: string };

export type ResolveResult = WriteTarget | { kind: 'refuse'; token: WriteTargetRefusalToken; message: string };

export type ParentRelationCandidate =
	| { kind: 'o2m'; parentField: string; childPkField: string; foreignKeyField?: string }
	| {
			kind: 'm2m';
			parentField: string;
			junctionCollection: string;
			junctionPkField: string;
			junctionField: string;
			childPkField: string;
	  }
	| {
			kind: 'm2a';
			parentField: string;
			junctionCollection: string;
			junctionPkField: string;
			junctionField: string;
			collectionField: string;
			childPkField: string;
	  }
	| { kind: 'm2o'; parentField: string; childPkField: string };

export async function resolveWriteTarget(input: {
	schema: SchemaOverview;
	target: { collection: string; key: PrimaryKey };
	hint?: VersionHint;
	collectionHasVersioning: (collection: string) => boolean | Promise<boolean>;
	readParent: (ref: ParentRef, fields: string[]) => Promise<Item | null>;
}): Promise<ResolveResult> {
	const hint = input.hint ?? {};
	const binding = getDraftBinding(hint);

	// A collection without versioning has no draft to bind to, whatever the hint says
	const bound =
		binding !== null &&
		isBoundTo(input.schema, binding, input.target) &&
		(await input.collectionHasVersioning(binding.collection));

	// The draft open in the editor decides where its page and blocks are saved; asking for another version
	// (e.g. published) would change content the user is only drafting
	if (bound && hint.explicitVersion && hint.explicitVersion !== binding.versionKey) {
		return refuse(
			WRITE_TARGET_REFUSAL.VERSION_CONFLICT,
			`This item is part of the "${binding.versionKey}" version open in the editor; it can't be saved to "${hint.explicitVersion}".`,
		);
	}

	const versionKey = resolveVersionKey(hint);
	const targetIsVersioned = await input.collectionHasVersioning(input.target.collection);
	const parent = resolveParentRef(hint);

	// A versioned block under an open page draft goes into that draft like any other block, so one publish covers it
	if (targetIsVersioned && !(await nestsUnderParentDraft(input, parent))) {
		if (!versionKey || isPublishedVersionKey(versionKey)) {
			return refuse(
				WRITE_TARGET_REFUSAL.VERSIONING_REQUIRED,
				'Updates to versioned collections require a draft version.',
			);
		}

		return {
			kind: 'item-version',
			collection: input.target.collection,
			key: input.target.key,
			versionKey,
		};
	}

	if (!parent) {
		if (versionKey && !isPublishedVersionKey(versionKey)) {
			return refuse(
				WRITE_TARGET_REFUSAL.NO_PARENT_CONTEXT,
				'A parent item is required to save this child item to a version.',
			);
		}

		return { kind: 'published', collection: input.target.collection, key: input.target.key };
	}

	const parentIsVersioned = await input.collectionHasVersioning(parent.collection);

	if (!parentIsVersioned || isPublishedVersionKey(parent.versionKey)) {
		if (bound) {
			return refuse(
				WRITE_TARGET_REFUSAL.VERSIONING_REQUIRED,
				'This item is part of a draft open in the editor, so it is not saved to the published item.',
			);
		}

		return { kind: 'published', collection: input.target.collection, key: input.target.key };
	}

	const paths = await findContentPaths(input, parent.collection);

	if (paths.length === 0) {
		return refuse(
			WRITE_TARGET_REFUSAL.NO_PARENT_PATH,
			'No relation path exists from the parent item to this target item.',
		);
	}

	const matches: { path: ParentHop[]; parentItem: Item }[] = [];

	for (const candidates of paths) {
		const parentItem = await input.readParent(parent, getPathReadFields(input.schema, candidates));
		if (!parentItem) continue;

		for (const path of findTargetInPath(candidates, parentItem, input.target.collection, input.target.key)) {
			matches.push({ path, parentItem });
		}
	}

	if (matches.length > 1) {
		return refuse(WRITE_TARGET_REFUSAL.MULTI_RELATION, 'Multiple parent relations contain this target item.');
	}

	if (matches.length === 0) {
		const token = hint.attachment ? WRITE_TARGET_REFUSAL.STALE_ATTACHMENT : WRITE_TARGET_REFUSAL.RELATED_NOT_FOUND;

		const message = hint.attachment
			? 'The visual element no longer matches the parent item.'
			: 'The target item was not found in the parent version.';

		return refuse(token, message);
	}

	const winner = matches[0]!;

	return {
		kind: 'parent-version',
		parent,
		path: winner.path,
		relation: winner.path[winner.path.length - 1]!.relation,
		parentItem: winner.parentItem,
	};
}

/**
 * Edits that would change which row they land on: a different primary key, or (for O2M children) a different
 * parent. The payload is built from the verified target, so these are refused instead of silently dropped.
 */
export function findIdentityConflict(
	target: WriteTarget,
	edits: Item,
	childPk: PrimaryKey,
	pkField: string,
): string | null {
	if (pkField in edits && !sameKey(edits[pkField], childPk)) return pkField;

	if (target.kind !== 'parent-version') return null;

	const relation = target.relation;

	if (relation.childPkField in edits && !sameKey(edits[relation.childPkField], childPk)) return relation.childPkField;

	if (relation.kind === 'o2m' && relation.foreignKeyField && relation.foreignKeyField in edits) {
		return relation.foreignKeyField;
	}

	return null;
}

/** Nests the edits under each relation from the parent down, with every identity taken from the verified path */
export function buildPayload(target: WriteTarget, edits: Item, childPk: PrimaryKey): Item {
	if (target.kind !== 'parent-version') return edits;

	const path = target.path;
	let payload: Item = {};

	for (let i = path.length - 1; i >= 0; i--) {
		const hop = path[i]!;

		const item: Item =
			i === path.length - 1
				? { ...edits, [hop.relation.childPkField]: childPk }
				: { ...payload, [hop.relation.childPkField]: hop.key };

		payload = wrapInRelation(hop.relation, item);
	}

	return payload;
}

function wrapInRelation(relation: ParentRelation, item: Item): Item {
	if (relation.kind === 'o2m') {
		return { [relation.parentField]: { create: [], update: [item], delete: [] } };
	}

	if (relation.kind === 'm2m') {
		return {
			[relation.parentField]: {
				create: [],
				update: [
					{
						[relation.junctionPkField]: relation.junctionItem[relation.junctionPkField],
						[relation.junctionField]: item,
					},
				],
				delete: [],
			},
		};
	}

	if (relation.kind === 'm2a') {
		return {
			[relation.parentField]: {
				create: [],
				update: [
					{
						[relation.junctionPkField]: relation.junctionItem[relation.junctionPkField],
						[relation.collectionField]: relation.junctionItem[relation.collectionField],
						[relation.junctionField]: item,
					},
				],
				delete: [],
			},
		};
	}

	return { [relation.parentField]: item };
}

async function nestsUnderParentDraft(
	input: {
		schema: SchemaOverview;
		target: { collection: string; key: PrimaryKey };
		collectionHasVersioning: (collection: string) => boolean | Promise<boolean>;
	},
	parent: ParentRef | null,
) {
	if (!parent || isPublishedVersionKey(parent.versionKey)) return false;
	if (parent.collection === input.target.collection && sameKey(parent.key, input.target.key)) return false;
	if ((await findContentPaths(input, parent.collection)).length === 0) return false;

	return await input.collectionHasVersioning(parent.collection);
}

/**
 * Paths that make the target part of the parent's content. A versioned item the content only links to,
 * like a button's destination page, keeps its own drafts.
 */
async function findContentPaths(
	input: {
		schema: SchemaOverview;
		target: { collection: string };
		collectionHasVersioning: (collection: string) => boolean | Promise<boolean>;
	},
	parentCollection: string,
) {
	const paths = findParentRelationPaths(input.schema, parentCollection, input.target.collection);
	if (!(await input.collectionHasVersioning(input.target.collection))) return paths;

	return paths.filter((path) => path[path.length - 1]!.kind !== 'm2o');
}

/** The draft the editor has open for a page (or an attached element's parent), if any */
function getDraftBinding(hint: VersionHint): (ParentRef & { versionKey: string }) | null {
	const attachmentParent = hint.attachment?.parent;

	if (attachmentParent?.versionKey && !isPublishedVersionKey(attachmentParent.versionKey)) {
		return {
			collection: attachmentParent.collection,
			key: attachmentParent.key,
			versionKey: attachmentParent.versionKey,
		};
	}

	const attachment = hint.attachment;

	if (attachment?.collection && attachment.item !== undefined && attachment.version) {
		if (!isPublishedVersionKey(attachment.version)) {
			return { collection: attachment.collection, key: attachment.item, versionKey: attachment.version };
		}
	}

	const page = hint.page;

	if (page?.collection && page.item !== undefined && page.version && !isPublishedVersionKey(page.version)) {
		return { collection: page.collection, key: page.item, versionKey: page.version };
	}

	return null;
}

/** Whether the target is the bound item itself or a collection that can sit under it */
function isBoundTo(schema: SchemaOverview, binding: ParentRef, target: { collection: string; key: PrimaryKey }) {
	if (binding.collection === target.collection) return sameKey(binding.key, target.key);
	return findParentRelationPaths(schema, binding.collection, target.collection).length > 0;
}

function resolveVersionKey(hint: VersionHint): string | undefined {
	return (
		hint.explicitVersion ||
		hint.attachment?.parent?.versionKey ||
		hint.attachment?.version ||
		hint.page?.version ||
		undefined
	);
}

function resolveParentRef(hint: VersionHint): ParentRef | null {
	const attachmentParent = hint.attachment?.parent;
	const attachmentParentVersion = hint.explicitVersion || attachmentParent?.versionKey || hint.attachment?.version;

	if (attachmentParent && attachmentParentVersion) {
		return {
			collection: attachmentParent.collection,
			key: attachmentParent.key,
			versionKey: attachmentParentVersion,
		};
	}

	const pageVersion = hint.explicitVersion || hint.page?.version;

	if (hint.page?.collection && hint.page.item !== undefined && pageVersion) {
		return {
			collection: hint.page.collection,
			key: hint.page.item,
			versionKey: pageVersion,
		};
	}

	return null;
}

function refuse(token: WriteTargetRefusalToken, message: string): ResolveResult {
	return { kind: 'refuse', token, message };
}

export function findParentRelationCandidates(
	schema: SchemaOverview,
	parentCollection: string,
	targetCollection: string,
): ParentRelationCandidate[] {
	const candidates: ParentRelationCandidate[] = [];

	for (const relation of schema.relations) {
		if (isO2MRelation(relation, parentCollection, targetCollection)) {
			candidates.push({
				kind: 'o2m',
				parentField: relation.meta.one_field,
				childPkField: primaryKeyField(schema, targetCollection),
				foreignKeyField: relation.field,
			});

			continue;
		}

		if (isParentJunctionRelation(relation, parentCollection)) {
			const partner = findJunctionPartner(schema.relations, relation, targetCollection);
			if (!partner) continue;

			const junctionPkField = primaryKeyField(schema, relation.collection);
			const childPkField = primaryKeyField(schema, targetCollection);
			const collectionField = partner.meta?.one_collection_field;

			if (collectionField) {
				candidates.push({
					kind: 'm2a',
					parentField: relation.meta.one_field,
					junctionCollection: relation.collection,
					junctionPkField,
					junctionField: relation.meta.junction_field,
					collectionField,
					childPkField,
				});
			} else {
				candidates.push({
					kind: 'm2m',
					parentField: relation.meta.one_field,
					junctionCollection: relation.collection,
					junctionPkField,
					junctionField: relation.meta.junction_field,
					childPkField,
				});
			}

			continue;
		}

		if (isM2ORelation(relation, parentCollection, targetCollection)) {
			candidates.push({
				kind: 'm2o',
				parentField: relation.field,
				childPkField: primaryKeyField(schema, targetCollection),
			});
		}
	}

	return candidates;
}

/**
 * Every chain of relations from a parent down to a target collection, up to a few levels deep, e.g.
 * pages → blocks (M2A) → block_columns (O2M) → block_cards (O2M). Levels in between go through lists the
 * parent owns (O2M and M2A), or a link to an item holding such a list (a hero's button group); the last
 * level may be any relation, as with a single level.
 */
export function findParentRelationPaths(
	schema: SchemaOverview,
	parentCollection: string,
	targetCollection: string,
	maxDepth: number = MAX_PATH_DEPTH,
): PathCandidate[][] {
	const paths: PathCandidate[][] = [];

	const walk = (collection: string, trail: PathCandidate[], seen: Set<string>) => {
		for (const candidate of findParentRelationCandidates(schema, collection, targetCollection)) {
			paths.push([...trail, { ...candidate, collection: targetCollection }]);
		}

		if (trail.length + 1 >= maxDepth) return;

		for (const child of getOwnedChildCollections(schema, collection)) {
			if (seen.has(child) || child === targetCollection) continue;

			for (const candidate of findParentRelationCandidates(schema, collection, child)) {
				if (candidate.kind === 'm2m') continue;
				walk(child, [...trail, { ...candidate, collection: child }], new Set([...seen, child]));
			}
		}
	};

	walk(parentCollection, [], new Set([parentCollection]));

	return paths;
}

/**
 * Collections whose rows sit in a list the parent owns (O2M children and M2A blocks), plus items the
 * parent links to that hold a sorted list of their own, like a hero's button group. Other links, such as
 * a block's author (whose articles aren't the page's) or image, aren't the page's content.
 */
function getOwnedChildCollections(
	schema: SchemaOverview,
	parentCollection: string,
	linked = true,
	sortedOnly = false,
): string[] {
	const children = new Set<string>();

	if (linked) {
		for (const relation of schema.relations) {
			const related = relation.related_collection;

			if (
				relation.collection === parentCollection &&
				related &&
				!related.startsWith('directus_') &&
				!schema.collections[related]?.singleton &&
				!relation.meta?.one_field &&
				getOwnedChildCollections(schema, related, false, true).length > 0
			) {
				children.add(related);
			}
		}
	}

	for (const relation of schema.relations) {
		if (
			relation.related_collection === parentCollection &&
			relation.meta?.one_field &&
			!relation.meta.junction_field &&
			(!sortedOnly || relation.meta.sort_field)
		) {
			children.add(relation.collection);
		}

		if (isParentJunctionRelation(relation, parentCollection) && (!sortedOnly || relation.meta.sort_field)) {
			const partner = schema.relations.find(
				(candidate) => candidate.collection === relation.collection && candidate.field === relation.meta.junction_field,
			);

			for (const allowed of partner?.meta?.one_allowed_collections ?? []) children.add(allowed);
		}
	}

	return [...children];
}

/** Fields to read on the parent to find the target through a path: each level's identity, then the target's */
function getPathReadFields(schema: SchemaOverview, path: PathCandidate[]) {
	const fields: string[] = [];
	let prefix = '';

	for (let i = 0; i < path.length - 1; i++) {
		const hop = path[i]!;
		const childPk = primaryKeyField(schema, hop.collection);

		if (hop.kind === 'm2a') {
			fields.push(
				`${prefix}${hop.parentField}.${hop.junctionPkField}`,
				`${prefix}${hop.parentField}.${hop.collectionField}`,
				`${prefix}${hop.parentField}.${hop.junctionField}:${hop.collection}.${childPk}`,
			);

			prefix += `${hop.parentField}.${hop.junctionField}:${hop.collection}.`;
		} else {
			fields.push(`${prefix}${hop.parentField}.${childPk}`);
			prefix += `${hop.parentField}.`;
		}
	}

	return [...fields, ...getParentReadFields(path[path.length - 1]!).map((field) => `${prefix}${field}`)];
}

/** Every place the target sits along a path in the read parent, each as the hops that reach it */
function findTargetInPath(
	path: PathCandidate[],
	node: Item,
	targetCollection: string,
	targetKey: PrimaryKey,
): ParentHop[][] {
	const [hop, ...rest] = path;
	if (!hop) return [];

	const { collection, ...candidate } = hop;

	if (rest.length === 0) {
		const relation = findTargetInParentItem(candidate, node, targetCollection, targetKey);
		return relation ? [[{ relation, collection: targetCollection, key: targetKey }]] : [];
	}

	// A link to a single item, like a hero's button group
	if (candidate.kind === 'm2o') {
		const child = node[candidate.parentField];
		if (!isObject(child)) return [];

		const key = child[candidate.childPkField];
		if (key === null || key === undefined) return [];

		return findTargetInPath(rest, child, targetCollection, targetKey).map((below) => [
			{ relation: candidate, collection, key: key as PrimaryKey },
			...below,
		]);
	}

	const rows = node[candidate.parentField];
	if (!Array.isArray(rows)) return [];

	const found: ParentHop[][] = [];

	for (const row of rows) {
		if (!isObject(row)) continue;

		let child: unknown = row;
		let relation: ParentRelation;

		if (candidate.kind === 'm2a') {
			if (row[candidate.collectionField] !== collection) continue;
			child = row[candidate.junctionField];
			relation = { ...candidate, junctionItem: row };
		} else if (candidate.kind === 'o2m') {
			relation = candidate;
		} else {
			continue;
		}

		if (!isObject(child)) continue;

		const key = child[relation.childPkField];
		if (key === null || key === undefined) continue;

		for (const below of findTargetInPath(rest, child, targetCollection, targetKey)) {
			found.push([{ relation, collection, key: key as PrimaryKey }, ...below]);
		}
	}

	return found;
}

/** Child fields to read back through a resolved path, with each level's identity so the child can be found */
export function prefixPathFields(path: ParentHop[], childFields: string[]): string[] {
	const fields: string[] = [];
	let prefix = '';

	for (let i = 0; i < path.length - 1; i++) {
		const { relation, collection } = path[i]!;

		if (relation.kind === 'm2a') {
			fields.push(
				`${prefix}${relation.parentField}.${relation.collectionField}`,
				`${prefix}${relation.parentField}.${relation.junctionField}:${collection}.${relation.childPkField}`,
			);

			prefix += `${relation.parentField}.${relation.junctionField}:${collection}.`;
		} else {
			fields.push(`${prefix}${relation.parentField}.${relation.childPkField}`);
			prefix += `${relation.parentField}.`;
		}
	}

	const last = path[path.length - 1]!;
	return [...fields, ...prefixChildFields(last.relation, childFields).map((field) => `${prefix}${field}`)];
}

/** The target as read back through a resolved path, or null when it's no longer there */
export function findPathInitialValue(path: ParentHop[], parentItem: Item): Item | null {
	let node: Item | null = parentItem;

	for (const hop of path) {
		if (!node) return null;
		node = findParentInitialValue(hop.relation, node, hop.collection, hop.key);
	}

	return node;
}

function isO2MRelation(
	relation: Relation,
	parentCollection: string,
	targetCollection: string,
): relation is RelationWithOneField {
	return (
		relation.collection === targetCollection &&
		relation.related_collection === parentCollection &&
		typeof relation.meta?.one_field === 'string' &&
		relation.meta.one_field.length > 0 &&
		!relation.meta.junction_field
	);
}

function isParentJunctionRelation(relation: Relation, parentCollection: string): relation is ParentJunctionRelation {
	return (
		relation.related_collection === parentCollection &&
		typeof relation.meta?.one_field === 'string' &&
		relation.meta.one_field.length > 0 &&
		typeof relation.meta?.junction_field === 'string' &&
		relation.meta.junction_field.length > 0
	);
}

function isM2ORelation(relation: Relation, parentCollection: string, targetCollection: string) {
	return (
		relation.collection === parentCollection &&
		relation.related_collection === targetCollection &&
		!relation.meta?.junction_field
	);
}

function findJunctionPartner(relations: Relation[], relation: Relation, targetCollection: string) {
	const junctionField = relation.meta?.junction_field;
	if (!junctionField) return null;

	return (
		relations.find((candidate) => {
			if (candidate.collection !== relation.collection) return false;
			if (candidate.field !== junctionField) return false;

			const allowedCollections = candidate.meta?.one_allowed_collections;

			if (candidate.meta?.one_collection_field && allowedCollections) {
				return allowedCollections.includes(targetCollection);
			}

			return candidate.related_collection === targetCollection;
		}) ?? null
	);
}

function primaryKeyField(schema: SchemaOverview, collection: string) {
	return schema.collections[collection]?.primary ?? 'id';
}

function getParentReadFields(candidate: ParentRelationCandidate): string[] {
	if (candidate.kind === 'm2o') return [`${candidate.parentField}.*`];

	if (candidate.kind === 'o2m') {
		return [`${candidate.parentField}.${candidate.childPkField}`];
	}

	if (candidate.kind === 'm2m') {
		return [
			`${candidate.parentField}.${candidate.junctionPkField}`,
			`${candidate.parentField}.${candidate.junctionField}.${candidate.childPkField}`,
		];
	}

	return [
		`${candidate.parentField}.${candidate.junctionPkField}`,
		`${candidate.parentField}.${candidate.collectionField}`,
		`${candidate.parentField}.${candidate.junctionField}.*`,
	];
}

function findTargetInParentItem(
	candidate: ParentRelationCandidate,
	parentItem: Item,
	targetCollection: string,
	targetKey: PrimaryKey,
): ParentRelation | null {
	if (candidate.kind === 'm2o') {
		const child = parentItem[candidate.parentField];
		if (!isObject(child)) return null;
		if (!sameKey(child[candidate.childPkField], targetKey)) return null;

		return candidate;
	}

	const relatedValue = parentItem[candidate.parentField];
	if (!Array.isArray(relatedValue)) return null;

	if (candidate.kind === 'o2m') {
		const child = relatedValue.find((item) => isObject(item) && sameKey(item[candidate.childPkField], targetKey));
		if (!child) return null;
		return candidate;
	}

	for (const junctionItem of relatedValue) {
		if (!isObject(junctionItem)) continue;

		const child = junctionItem[candidate.junctionField];
		if (!isObject(child)) continue;
		if (!sameKey(child[candidate.childPkField], targetKey)) continue;

		if (candidate.kind === 'm2a' && junctionItem[candidate.collectionField] !== targetCollection) {
			continue;
		}

		return { ...candidate, junctionItem };
	}

	return null;
}

export function prefixChildFields(relation: ParentRelation, childFields: string[]): string[] {
	if (relation.kind === 'm2o' || relation.kind === 'o2m') {
		return childFields.map((field) => `${relation.parentField}.${field}`);
	}

	const path = `${relation.parentField}.${relation.junctionField}`;
	const prefixed = childFields.map((field) => `${path}.${field}`);

	// M2A junctions are polymorphic; include the collection discriminator so post-save
	// readback can reject entries that point at another collection sharing the child PK.
	if (relation.kind === 'm2a') {
		return [`${relation.parentField}.${relation.collectionField}`, ...prefixed];
	}

	return prefixed;
}

export function findParentInitialValue(
	relation: ParentRelation,
	parentItem: Item,
	targetCollection: string,
	targetKey: PrimaryKey,
): Item | null {
	if (relation.kind === 'm2o') {
		const child = parentItem[relation.parentField];
		if (!isObject(child)) return null;
		return sameKey(child[relation.childPkField], targetKey) ? child : null;
	}

	const relatedValue = parentItem[relation.parentField];
	if (!Array.isArray(relatedValue)) return null;

	if (relation.kind === 'o2m') {
		const child = relatedValue.find((item) => isObject(item) && sameKey(item[relation.childPkField], targetKey));
		return isObject(child) ? child : null;
	}

	for (const junctionItem of relatedValue) {
		if (!isObject(junctionItem)) continue;

		const child = junctionItem[relation.junctionField];
		if (!isObject(child)) continue;
		if (!sameKey(child[relation.childPkField], targetKey)) continue;

		if (relation.kind === 'm2a' && junctionItem[relation.collectionField] !== targetCollection) {
			continue;
		}

		return child;
	}

	return null;
}

function sameKey(left: unknown, right: PrimaryKey): boolean {
	return String(left) === String(right);
}
