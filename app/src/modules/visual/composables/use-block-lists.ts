import { VERSION_KEY_DRAFT } from '@directus/constants';
import formatTitle from '@directus/format-title';
import type { ContentVersion, Field, PrimaryKey } from '@directus/types';
import { applyJsonListChange, getEndpoint, getFieldsFromTemplate, type JsonListChange } from '@directus/utils';
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { cloneDeep, isPlainObject } from 'lodash-es';
import { v4 as uuid } from 'uuid';
import { computed, type Ref, ref, watch } from 'vue';
import api from '@/api';
import { copyBlock } from '@/interfaces/block-builder/copy-block';
import { assignSorts, insertPosition } from '@/modules/visual/utils/assign-sorts';
import {
	getJsonListDefinition,
	getJsonListValue,
	isJsonTypeKey,
	type JsonEntryType,
	nestJsonChange,
	parseJsonFieldPath,
	parseJsonListPath,
} from '@/modules/visual/utils/json-lists';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { usePermissionsStore } from '@/stores/permissions';
import { useRelationsStore } from '@/stores/relations';
import { useUserStore } from '@/stores/user';
import { renderPlainStringTemplate } from '@/utils/render-string-template';
import { unexpectedError } from '@/utils/unexpected-error';

export type ListSchema = {
	/** `json` is a list inside a JSON field, like a block builder's blocks; its rows are entry ids */
	type: 'm2a' | 'o2m' | 'json';
	/** Collection the rows live in: the junction for M2A, the related collection for O2M */
	rowCollection: string;
	rowPrimaryKey: string;
	sortField: string;
	/** M2A only */
	collectionField?: string;
	junctionField?: string;
	allowedCollections: string[];
};

export type RowInfo = { collection: string; item: PrimaryKey; label: string };

const LABEL_FIELDS = ['title', 'name', 'headline', 'label'];

const AUTO_FIELD_SPECIALS = ['date-created', 'user-created', 'date-updated', 'user-updated'];

/** Field keys that hold settings, not copy, e.g. button_url, buttonUrl, icon, slug */
const NOT_COPY_FIELD =
	/(?:^|_)(?:url|href|link|slug|email|icon|colou?r|anchor)$|[a-z](?:Url|Href|Link|Slug|Email|Icon|Colou?r|Anchor)$/;

/** How many levels of child rows a duplicate copies, e.g. a pricing block (1) and its cards (2) */
const DUPLICATE_DEPTH = 2;

/** How many times a draft save is built again after conflicting with another save to the same list */
const SAVE_RETRIES = 2;

/** What a save reports back to the site: a list, or a single editable element */
type SaveTarget = Pick<ListData, 'key' | 'collection' | 'item'>;

type RelationalChange = { create: Record<string, any>[]; update: Record<string, any>[]; delete: PrimaryKey[] };

/** Where a save goes, fixed when it's queued: the lists from the top-level item down, and the version */
type WriteContext = {
	chain: ListData[];
	key: string | null;
	/** Rows the site couldn't show, having no id, were given one just before this change was built */
	named?: boolean;
};

/** A row in a list's full order: its id, or the fixed sort of a draft-created row without one (integer keys) */
type Slot = string | { sort: number | null };

/** The open draft was published or discarded elsewhere, so edits made against it aren't saved to a new one */
class DraftGoneError extends Error {
	/** The save that found the draft gone; the editor already tells the user through `draftGone` */
	constructor(readonly found = false) {
		super();
	}
}

/**
 * A list behind a to-one link whose item the draft created without an id (integer keys), so a save
 * can't name it again until it's published
 */
class LinkWithoutIdError extends Error {}

/** Per list: its full row order on the draft, and which rows the draft created (with the block behind each) */
export type DraftRows = Record<
	string,
	{ order: string[]; created: Record<string, { collection: string; item: string }> }
>;

export function useBlockLists({
	version,
	canUseDraft,
	switchToDraft,
	onSaved,
	beforeWrite,
}: {
	version: Ref<Pick<ContentVersion, 'key'> | null>;
	/** Whether the page URL can show a draft; without it edits go live, as in the classic editor */
	canUseDraft: Ref<boolean>;
	switchToDraft: () => Promise<void>;
	onSaved: (target: SaveTarget) => void;
	/** Runs before each save, e.g. so a form's unsaved edits reach the draft first and aren't saved over */
	beforeWrite?: () => Promise<unknown>;
}) {
	const relationsStore = useRelationsStore();
	const collectionsStore = useCollectionsStore();
	const fieldsStore = useFieldsStore();
	const permissionsStore = usePermissionsStore();
	const userStore = useUserStore();

	const lists = ref<ListData[]>([]);
	const selected = ref<SelectRowData>(null);
	const rowInfo = ref<Record<string, RowInfo>>({});
	const pendingSaves = ref(0);
	const saving = computed(() => pendingSaves.value > 0);
	/** Saves run one at a time, so each one builds on the last instead of racing it */
	let queue: Promise<unknown> = Promise.resolve();
	/** Version ids by item and key; null when the item has no such version yet */
	const versionIds = new Map<string, PrimaryKey | null>();
	/** Version lookups in flight, shared by everyone asking at once */
	const versionLookups = new Map<string, Promise<PrimaryKey | null>>();
	/** Rows with a duplicate in flight, so a double click makes one copy */
	const duplicating = new Set<string>();
	/** The last item whose fields were saved, so a fields panel showing it knows to reload */
	const savedItem = ref<{ collection: string; item: PrimaryKey; seq: number } | null>(null);
	/** Rows whose labels may have changed with an edit */
	const staleRows = new Set<string>();
	/** A just-inserted row to select once the site re-renders with it */
	const pendingSelect = ref<{ key: string; index: number; count: number } | null>(null);
	/**
	 * Rows the draft created. Draft reads hide their ids, so the site renders them with a blank marker
	 * and gets their ids from here; the outline lists them even when the site can't place them.
	 */
	const draftRows = ref<DraftRows>({});
	/** Drafts read since the last save or site update, shared by the lists reading them */
	const drafts = new Map<string, Promise<Record<string, any> | null>>();
	/** Open drafts that went away elsewhere; they're only created again once the user picks a version again */
	const goneDrafts = new Set<string>();
	/** Items a draft links to that aren't published, so each refresh doesn't ask for them again */
	const unpublished = new Set<string>();
	/** Counts the open drafts that went away, so the editor can tell the user and drop edits made against them */
	const draftGone = ref(0);
	/** Counts later saves refused because their draft is gone, so each one tells the user it wasn't saved */
	const refusedSaves = ref(0);
	/** Counts saves refused because their list's linked item has no id until the page is published */
	const linkWithoutId = ref(0);
	/** The latest draft rows refresh, so one that resolves after a later one is dropped */
	let draftRowsSeq = 0;
	/** The latest label fetch of each row, so an older one resolving late can't overwrite a newer label */
	let rowInfoSeq = 0;
	const rowInfoRequests = new Map<string, number>();
	/** The values of JSON fields that hold lists, by `collection:item:field`, as the open version shows them */
	let jsonValuesSeq = 0;
	let jsonVersion: string | undefined;
	const jsonValues = ref<Record<string, unknown>>({});

	const supportedLists = computed(() => lists.value.filter((list) => getSchema(list)));

	// A re-render of the same page keeps the drafts read for it; saves and remote saves clear them
	watch(lists, (next, previous) => refreshDraft(rootKey(next) !== rootKey(previous)));

	watch(
		() => version.value?.key,
		() => {
			goneDrafts.clear();
			unpublished.clear();
		},
	);

	let startingDraft: Promise<void> | null = null;

	return {
		startDraft,
		siteLists: lists,
		lists: supportedLists,
		selected,
		rowInfo,
		saving,
		pendingSelect,
		savedItem,
		draftRows,
		draftGone,
		refusedSaves,
		linkWithoutId,
		getRows,
		getSchema,
		placeOf,
		getListLabel,
		isBlockCollection,
		savesToDraft,
		getCreatableCollections,
		readRow,
		readItem,
		reorder,
		remove,
		insert,
		duplicate,
		getStarterValues,
		getInsertFields,
		getListFields,
		updateRow,
		updateItem,
		getVersionId,
		forgetVersions,
		refreshAll,
		isOnPage,
		isPageItem,
		getTypeInfo,
		getJsonType,
		getJsonField,
		isJsonList,
	};

	/** Whether a list sits in a JSON field (`blocks`, or a list inside one of its entries like `blocks.<id>.buttons`) */
	function isJsonList(list: Pick<ListData, 'collection' | 'field'>) {
		return fieldsStore.getField(list.collection, parseJsonListPath(list.field).root)?.type === 'json';
	}

	function jsonValueKey(collection: string, item: PrimaryKey, field: string) {
		return `${collection}:${item}:${field}`;
	}

	function getJsonDefinition(list: Pick<ListData, 'collection' | 'item' | 'field'>) {
		const { root } = parseJsonListPath(list.field);

		return getJsonListDefinition(
			list.collection,
			list.field,
			fieldsStore.getField(list.collection, root),
			jsonValues.value[jsonValueKey(list.collection, list.item, root)],
		);
	}

	/** The entries of a JSON list as last read */
	function getJsonEntries(list: Pick<ListData, 'collection' | 'item' | 'field'>) {
		const { root } = parseJsonListPath(list.field);
		return getJsonListValue(jsonValues.value[jsonValueKey(list.collection, list.item, root)], list.field) ?? [];
	}

	/** A field of a JSON entry, by its path from the item like `blocks.<id>.headline`, once the value is read */
	function getJsonField(collection: string, item: PrimaryKey | null, path: string): Field | null {
		const parsed = parseJsonFieldPath(path);
		if (item == null || !parsed || !isJsonList({ collection, field: parsed.list })) return null;

		const list = { collection, item, field: parsed.list };
		const entry = getJsonEntries(list).find((candidate) => String(candidate['id']) === parsed.row);
		if (!entry) return null;

		const type = getJsonDefinition(list)?.types.find(
			(candidate) => candidate.type === null || candidate.type === entry['type'],
		);

		return type?.fields.find((field) => field.field === parsed.field) ?? null;
	}

	/** A JSON entry type by the key that stands in for its collection */
	function getJsonType(key: string): JsonEntryType | null {
		if (!isJsonTypeKey(key)) return null;

		for (const list of lists.value) {
			if (!isJsonList(list)) continue;
			const type = getJsonDefinition(list)?.types.find((candidate) => candidate.key === key);
			if (type) return type;
		}

		return null;
	}

	/** Name and icon of a block type, a collection or a JSON entry type */
	function getTypeInfo(collection: string): { name: string; icon: string } | null {
		const json = getJsonType(collection);
		if (json) return { name: json.name, icon: json.icon };

		const info = collectionsStore.getCollection(collection);
		return info ? { name: info.name, icon: info.icon } : null;
	}

	/** Reads the JSON fields the site's lists are in, from the open version when there is one */
	async function loadJsonValues() {
		const seq = ++jsonValuesSeq;
		const key = version.value?.key;
		const targets = new Map<string, { collection: string; item: PrimaryKey; fields: Set<string> }>();

		for (const list of lists.value) {
			if (!isJsonList(list)) continue;
			const target = `${list.collection}:${list.item}`;
			if (!targets.has(target))
				targets.set(target, { collection: list.collection, item: list.item, fields: new Set() });
			targets.get(target)!.fields.add(parseJsonListPath(list.field).root);
		}

		const next: Record<string, unknown> = {};

		await Promise.all(
			[...targets.values()].map(async ({ collection, item, fields }) => {
				try {
					const response = await api.get(`${getEndpoint(collection)}/${encodeURIComponent(item)}`, {
						params: { ...(await getReadVersion({ key: '', collection, item })), fields: [...fields] },
					});

					for (const field of fields) next[jsonValueKey(collection, item, field)] = response.data.data?.[field];
				} catch {
					// The lists stay unsupported until a read works
				}
			}),
		);

		if (seq !== jsonValuesSeq || key !== version.value?.key) return;
		jsonVersion = key;
		if (JSON.stringify(next) === JSON.stringify(jsonValues.value)) return;
		jsonValues.value = next;

		// The room's save notice arrives before this cache refresh. Reload the open entry from the new list.
		const row = selected.value;
		const info = row && rowInfo.value[`${row.key}:${row.row}`];
		if (info && isJsonTypeKey(info.collection)) markSaved(info.collection, info.item);
	}

	/** Labels for JSON entries come from the value already read, so they need no request of their own */
	function getJsonRowInfo() {
		const result: Record<string, RowInfo> = {};

		for (const list of supportedLists.value) {
			if (!isJsonList(list)) continue;
			const types = getJsonDefinition(list)?.types ?? [];

			for (const entry of getJsonEntries(list)) {
				const type = types.find((candidate) => candidate.type === null || candidate.type === entry['type']);
				if (!type || entry['id'] == null) continue;

				const rendered = type.template ? renderPlainStringTemplate(type.template, entry) : null;
				const fallback = LABEL_FIELDS.map((field) => entry[field]).find((value) => typeof value === 'string' && value);

				result[rowKey(list, String(entry['id']))] = {
					collection: type.key,
					item: String(entry['id']),
					label: rendered || fallback || type.name,
				};
			}
		}

		return result;
	}

	/**
	 * Saves a change to a JSON list. On a version the server applies it to the stored list entry by entry, so
	 * others' changes to other entries stay; without one the item's current list is changed and written back.
	 */
	function saveJson(list: ListData, change: JsonListChange, saved?: () => void) {
		const key = getWriteVersion(chainOf(list)[0]!.collection);
		const page = rootKey(lists.value);
		const payload = nestJsonChange(list.field, change);

		if (!isOnPage(list)) return Promise.resolve(false);

		return enqueue(async () => {
			if (key) {
				await write(list.collection, list.item, payload, key);
			} else {
				const [root, nested] = Object.entries(payload)[0]!;
				const current = await readItem({ key: '', collection: list.collection, item: list.item });
				await write(list.collection, list.item, { [root]: applyJsonListChange(current[root], nested) }, null);
			}

			await afterWrite(key, page);
			onSaved(list);
			await refreshDraft();
			saved?.();
		});
	}

	function getSchema(list: Pick<ListData, 'collection' | 'item' | 'field'>): ListSchema | null {
		if (isJsonList(list)) {
			const definition = getJsonDefinition(list);
			if (!definition) return null;

			return {
				type: 'json',
				rowCollection: list.collection,
				rowPrimaryKey: 'id',
				sortField: '',
				allowedCollections: definition.types.map((type) => type.key),
			};
		}

		const relations = relationsStore.getRelationsForField(list.collection, list.field);

		const o2m = relations.find(
			(relation) => relation.related_collection === list.collection && relation.meta?.one_field === list.field,
		);

		if (!o2m?.meta?.sort_field) return null;

		const rowPrimaryKey = fieldsStore.getPrimaryKeyFieldForCollection(o2m.collection)?.field;
		if (!rowPrimaryKey) return null;

		if (!o2m.meta.junction_field) {
			return {
				type: 'o2m',
				rowCollection: o2m.collection,
				rowPrimaryKey,
				sortField: o2m.meta.sort_field,
				allowedCollections: [o2m.collection],
			};
		}

		const m2a = relations.find(
			(relation) => relation.collection === o2m.collection && relation.field === o2m.meta?.junction_field,
		);

		if (!m2a?.meta?.one_collection_field) return null;

		return {
			type: 'm2a',
			rowCollection: o2m.collection,
			rowPrimaryKey,
			sortField: o2m.meta.sort_field,
			collectionField: m2a.meta.one_collection_field,
			junctionField: m2a.field,
			allowedCollections: m2a.meta.one_allowed_collections ?? [],
		};
	}

	/** Whether a collection holds blocks, from the schema alone, so it's known before any list reports in */
	function isBlockCollection(collection: string) {
		return relationsStore.relations.some(
			(relation) =>
				relation.meta?.one_allowed_collections?.includes(collection) ||
				(relation.collection === collection && !!relation.meta?.one_field && !!relation.meta?.sort_field),
		);
	}

	function savesToDraft(list: ListData) {
		return !!getWriteVersion(chainOf(list)[0]!.collection);
	}

	/** Block types the user may add to a list */
	function getCreatableCollections(list: ListData) {
		const schema = getSchema(list);
		if (!schema) return [];
		if (userStore.isAdmin) return schema.allowedCollections;
		if (schema.type === 'json')
			return permissionsStore.hasPermission(list.collection, 'update') ? schema.allowedCollections : [];
		if (schema.type === 'm2a' && !permissionsStore.hasPermission(schema.rowCollection, 'create')) return [];

		return schema.allowedCollections.filter((collection) => permissionsStore.hasPermission(collection, 'create'));
	}

	function getListLabel(list: ListData) {
		if (isJsonList(list)) {
			const { root, steps } = parseJsonListPath(list.field);
			const last = steps[steps.length - 1]?.field;
			return last ? formatTitle(last) : (fieldsStore.getField(list.collection, root)?.name ?? root);
		}

		return fieldsStore.getField(list.collection, list.field)?.name ?? list.field;
	}

	function rowKey(list: ListData, row: string) {
		return `${list.key}:${row}`;
	}

	/**
	 * Where an item sits in the site's data, so the site's preview finds the right one when another collection
	 * has an item with the same id: a block under its junction row's item field, a card under its group's field.
	 */
	function placeOf(collection: string, item: PrimaryKey): { field: string; item: PrimaryKey } | undefined {
		for (const list of lists.value) {
			const schema = getSchema(list);
			if (!schema || schema.type === 'json') continue;

			for (const row of getRows(list)) {
				const info = rowInfo.value[rowKey(list, row)];
				if (info?.collection !== collection || String(info.item) !== String(item)) continue;
				return schema.type === 'm2a'
					? { field: schema.junctionField!, item: row }
					: { field: list.field, item: list.item };
			}
		}

		return undefined;
	}

	/** The rows to show for a list: the site's, plus draft-created rows the site couldn't place */
	function getRows(list: ListData) {
		const draft = draftRows.value[list.key];
		if (!draft) return list.rows;

		const shown = new Set(list.rows);
		return draft.order.filter((row) => shown.has(row) || row in draft.created);
	}

	/**
	 * Also run after every save: the site doesn't count a new draft block until it gets its id from here,
	 * so its lists don't change and wouldn't trigger this.
	 */
	async function refreshDraft(clearDrafts = true) {
		if (clearDrafts) drafts.clear();
		await loadJsonValues();
		const placed = placement();
		await fetchRowInfo(await fetchDraftRows());

		// A list behind a block's link (like its buttons) is only placed once that block's row is known
		if (placement() !== placed) {
			await fetchRowInfo(await fetchDraftRows());
		}
	}

	/** Where each list sits under the page, to tell when newly known rows place more of them */
	function placement() {
		return supportedLists.value.map((list) => chainOf(list).length).join();
	}

	/** An item's draft was deleted or published elsewhere, so the ids known for its versions may be gone */
	function forgetVersions(collection: string, item: PrimaryKey) {
		const prefix = `${collection}:${item}:`;

		for (const [key, id] of versionIds) {
			if (!key.startsWith(prefix)) continue;
			if (id != null) markGone(key);
			versionIds.delete(key);
		}
	}

	/** A draft read or save was refused. Only a version that's really missing counts as gone, not a permission error. */
	async function checkGone(cacheKey: string, versionId: PrimaryKey) {
		const {
			data: { data },
		} = await api.get('/versions', { params: { filter: { id: { _eq: versionId } }, limit: 1, fields: ['id'] } });

		if (data.length > 0) return false;

		versionIds.delete(cacheKey);
		markGone(cacheKey);
		return true;
	}

	/** An open draft that went away isn't silently created again: the next save fails instead */
	function markGone(cacheKey: string) {
		const key = version.value?.key;
		if (!key || !cacheKey.endsWith(`:${key}`) || goneDrafts.has(cacheKey)) return;

		goneDrafts.add(cacheKey);
		draftGone.value++;
	}

	function rootKey(siteLists: ListData[] | undefined) {
		const root = siteLists?.find((list) => !list.parent);
		return root ? `${root.collection}:${root.item}` : null;
	}

	/**
	 * After someone else saves: their changes can be to any row, the draft, or its labels, and a draft may
	 * now exist. A known draft keeps its id; one deleted elsewhere is forgotten when reading it fails.
	 */
	async function refreshAll(panel?: { collection: string; primaryKey: PrimaryKey } | null) {
		for (const [key, id] of versionIds) if (id === null) versionIds.delete(key);

		for (const list of supportedLists.value) {
			if (isJsonList(list)) continue;
			for (const row of getRows(list)) staleRows.add(rowKey(list, row));
		}

		await refreshDraft();
		if (panel) markSaved(panel.collection, panel.primaryKey);
	}

	async function fetchDraftRows() {
		const seq = ++draftRowsSeq;
		const next: DraftRows = {};
		const labels = new Map<ListData, Record<string, any>[]>();

		await Promise.all(
			supportedLists.value.map(async (list) => {
				// Entries in JSON keep their ids in drafts, so the site places them itself
				if (isJsonList(list)) return;
				const chain = chainOf(list);
				const change = getDraftChange(await getDraft(chain[0]!), chain);
				if (!change?.create.length) return;

				const schema = getSchema(list)!;

				try {
					// A remote save needs both the order and the labels. If a label field is
					// forbidden, the smaller order-only read can still place draft rows.
					if (getRows(list).some((row) => staleRows.has(rowKey(list, row)))) {
						const rows = await readRows(list, labelFields(schema)).catch(() => null);
						if (rows) labels.set(list, rows);
					}

					const rows = labels.get(list) ?? (await readRows(list, []));
					const created: DraftRows[string]['created'] = {};

					for (const entry of change.create) {
						const id = entry[schema.rowPrimaryKey];
						if (id == null) continue;

						const collection = schema.type === 'm2a' ? entry[schema.collectionField!] : schema.rowCollection;
						const item = schema.type === 'm2a' ? entry[schema.junctionField!]?.[getPrimaryKey(collection)] : id;
						if (item != null) created[String(id)] = { collection, item: String(item) };
					}

					const order = rows.filter((row) => row[schema.rowPrimaryKey] != null);
					next[list.key] = { order: order.map((row) => String(row[schema.rowPrimaryKey])), created };
				} catch {
					// Without the order the site can't place them; they stay locked until publish
				}
			}),
		);

		// A refresh started after this one has fresher rows
		if (seq !== draftRowsSeq) return;
		if (JSON.stringify(next) !== JSON.stringify(draftRows.value)) draftRows.value = next;
		return labels;
	}

	function labelFields(schema: ListSchema) {
		return schema.type === 'm2a'
			? [
					schema.rowPrimaryKey,
					schema.collectionField!,
					...schema.allowedCollections.flatMap((collection) =>
						getLabelFields(collection).map((field) => `${schema.junctionField}:${collection}.${field}`),
					),
				]
			: [schema.rowPrimaryKey, ...getLabelFields(schema.rowCollection)];
	}

	/**
	 * Fetches labels for rows that don't have one yet, plus rows edited since. A reorder or an unchanged
	 * list costs nothing, and only the fields a label needs are requested.
	 */
	async function fetchRowInfo(labels?: Map<ListData, Record<string, any>[]>) {
		const pending = supportedLists.value
			.filter((list) => !isJsonList(list))
			.map((list) => ({
				list,
				rows: getRows(list).filter((row) => !rowInfo.value[rowKey(list, row)] || staleRows.has(rowKey(list, row))),
			}))
			.filter(({ rows }) => rows.length > 0);

		const seq = ++rowInfoSeq;

		for (const { list, rows } of pending) {
			for (const row of rows) {
				staleRows.delete(rowKey(list, row));
				rowInfoRequests.set(rowKey(list, row), seq);
			}
		}

		// A draft may have been created since (e.g. by the classic edit popover), so misses are checked again
		for (const [key, id] of versionIds) if (id === null) versionIds.delete(key);

		const fetched: Record<string, RowInfo> = {};

		await Promise.all(
			pending.map(async ({ list, rows }) => {
				const schema = getSchema(list)!;
				const wanted = new Set(rows);

				try {
					for (const row of labels?.get(list) ?? (await readRows(list, labelFields(schema)))) {
						const id = String(row[schema.rowPrimaryKey]);
						if (!wanted.has(id)) continue;

						const collection = schema.type === 'm2a' ? row[schema.collectionField!] : schema.rowCollection;
						const item = schema.type === 'm2a' ? row[schema.junctionField!] : row;
						const itemPrimaryKey = getPrimaryKey(collection);

						fetched[rowKey(list, id)] = {
							collection,
							item: isPlainObject(item) ? item[itemPrimaryKey] : item,
							label: getRowLabel(collection, isPlainObject(item) ? item : null),
						};
					}
				} catch {
					// Labels are a nicety; the outline falls back to a generic row label
				}
			}),
		);

		// Another refresh can finish while this one waits for its slowest list.
		for (const { list, rows } of pending) {
			for (const row of rows) {
				const key = rowKey(list, row);
				if (rowInfoRequests.get(key) === seq) rowInfoRequests.delete(key);
				else delete fetched[key];
			}
		}

		// Merged against the lists as they are now, since they may have changed while this was in flight
		const onPage = new Set(supportedLists.value.flatMap((list) => getRows(list).map((row) => rowKey(list, row))));

		for (const key of staleRows) if (!onPage.has(key)) staleRows.delete(key);

		const next = Object.fromEntries(
			Object.entries({ ...rowInfo.value, ...fetched, ...getJsonRowInfo() }).filter(([key]) => onPage.has(key)),
		);

		const changed = JSON.stringify(next) !== JSON.stringify(rowInfo.value);

		if (changed) rowInfo.value = next;
	}

	/** Only fields the user can read, since one forbidden field fails the whole request */
	function getLabelFields(collection: string) {
		const primaryKey = getPrimaryKey(collection);
		const template = collectionsStore.getCollection(collection)?.meta?.display_template;
		const fallback = LABEL_FIELDS.filter((field) => fieldsStore.getField(collection, field));
		const fields = [...new Set([primaryKey, ...getFieldsFromTemplate(template), ...fallback])];

		if (userStore.isAdmin) return fields;

		const permission = permissionsStore.getPermission(collection, 'read');
		if (!permission || permission.access === 'none') return [];
		if (!permission.fields || permission.fields.includes('*')) return fields;

		return fields.filter((field) => permission.fields!.includes(field.split('.')[0]!));
	}

	function getPrimaryKey(collection: string) {
		return fieldsStore.getPrimaryKeyFieldForCollection(collection)?.field ?? 'id';
	}

	/**
	 * The lists from the top-level item down to this one. A list nests under a row when it belongs to that
	 * row's item, or to an item the row links to on its own (like a hero's button group); anything else
	 * stands on its own.
	 */
	function chainOf(list: ListData): ListData[] {
		const parent = linkOf(list)?.parentList;
		return parent ? [...chainOf(parent), list] : [list];
	}

	/**
	 * How a list hangs off its parent list's row: on the row's item itself, or through a to-one field of
	 * that item (`via`), e.g. the buttons of a hero's button group. `collection` is the row item's.
	 */
	function linkOf(list: ListData): { parentList: ListData; collection: string; via: string | null } | null {
		if (!list.parent) return null;

		const parentList = lists.value.find((candidate) => candidate.key === list.parent!.key);
		const parentSchema = parentList && getSchema(parentList);
		if (!parentList || !parentSchema) return null;

		const info = rowInfo.value[rowKey(parentList, list.parent.row)];

		// A list inside a JSON entry belongs to the same item as the entry's list
		if (parentSchema.type === 'json') {
			return isJsonList(list) &&
				list.collection === parentList.collection &&
				String(list.item) === String(parentList.item)
				? { parentList, collection: list.collection, via: null }
				: null;
		}

		if (parentSchema.type === 'o2m') {
			if (list.collection === parentSchema.rowCollection) {
				return String(list.item) === list.parent.row ? { parentList, collection: list.collection, via: null } : null;
			}
		} else if (!info) {
			return parentSchema.allowedCollections.includes(list.collection)
				? { parentList, collection: list.collection, via: null }
				: null;
		} else if (info.collection === list.collection) {
			return String(info.item) === String(list.item) ? { parentList, collection: list.collection, via: null } : null;
		}

		const collection = parentSchema.type === 'o2m' ? parentSchema.rowCollection : info!.collection;
		const via = getLinkField(collection, list.collection);
		return via ? { parentList, collection, via } : null;
	}

	/** The one to-one field of a collection that links to another, e.g. block_hero.button_group */
	function getLinkField(collection: string, related: string) {
		const fields = relationsStore.relations
			.filter((relation) => relation.collection === collection && relation.related_collection === related)
			.map((relation) => relation.field);

		return fields.length === 1 ? fields[0]! : null;
	}

	/** The id of the item behind a list's parent row: the block for M2A rows, the row itself for O2M */
	function rowItemOf(list: ListData) {
		const parentList = linkOf(list)?.parentList;
		if (!parentList) return null;

		return getSchema(parentList)!.type === 'm2a'
			? (rowInfo.value[rowKey(parentList, list.parent!.row)]?.item ?? null)
			: list.parent!.row;
	}

	/**
	 * Reads a list's rows in order (every one, including rows the site hides) through its top-level item.
	 * On a draft, the draft's stored change is applied to the published rows here rather than by a draft
	 * read, because draft reads hide the ids of rows the draft created. Rows the draft created without an
	 * id (integer keys) are included too; they can't be addressed, but they hold a place in the order.
	 * Saves pass the chain and version they were queued with; by default it's what's on screen.
	 */
	async function readRows(
		list: ListData,
		fields: string[],
		chain = chainOf(list),
		versionKey = version.value?.key ?? null,
	): Promise<Record<string, any>[]> {
		const schema = getSchema(list)!;
		const draft = await getDraft(chain[0]!, versionKey);

		// Behind a to-one link, the published rows are read from the linked item the draft (or page) names
		const linked = lastLinkIndex(chain);
		const path = linked === -1 ? chain : chain.slice(linked);

		const base =
			linked === -1
				? { collection: chain[0]!.collection, item: chain[0]!.item as PrimaryKey | null, inDraft: false }
				: { collection: path[0]!.collection, ...(await resolveLinked(chain, linked, draft)) };

		const requested: string[] = [];
		let prefix = '';

		for (let i = 0; i < path.length - 1; i++) {
			const parentSchema = getSchema(path[i]!)!;
			prefix += `${path[i]!.field}.`;
			requested.push(`${prefix}${parentSchema.rowPrimaryKey}`);
			if (parentSchema.type === 'm2a') prefix += `${parentSchema.junctionField}:${path[i + 1]!.collection}.`;
		}

		prefix += `${list.field}.`;

		let node: Record<string, any> | null =
			base.item == null
				? null
				: await readPublished(base.collection, base.item, base.inDraft, [
						...requested,
						...[schema.rowPrimaryKey, schema.sortField, ...fields].map((field) => `${prefix}${field}`),
					]);

		for (let i = 0; i < path.length - 1; i++) {
			const parentSchema = getSchema(path[i]!)!;
			const rowId = path[i + 1]!.parent!.row;
			const row = (node?.[path[i]!.field] ?? []).find((r: any) => String(r?.[parentSchema.rowPrimaryKey]) === rowId);
			node = parentSchema.type === 'm2a' ? row?.[parentSchema.junctionField!] : row;
		}

		const published: Record<string, any>[] = Array.isArray(node?.[list.field])
			? node[list.field].filter(isPlainObject)
			: [];

		const change = getDraftChange(draft, chain);
		if (!change) return published;

		return applyChange(schema.rowCollection, published, change)
			.map((row, index) => ({ row, index, sort: row[schema.sortField] ?? Infinity }))
			.sort((a, b) => a.sort - b.sort || a.index - b.index)
			.map(({ row }) => row);
	}

	/**
	 * A top-level or linked item as published. A linked item only the draft created isn't there yet, so
	 * its rows are all in the draft.
	 */
	async function readPublished(collection: string, item: PrimaryKey, inDraft: boolean, fields: string[]) {
		const key = `${collection}:${item}`;
		if (inDraft && unpublished.has(key)) return null;

		try {
			const response = await api.get(`${getEndpoint(collection)}/${encodeURIComponent(item)}`, { params: { fields } });
			return response.data.data as Record<string, any>;
		} catch (error: any) {
			if (!inDraft || ![403, 404].includes(error?.response?.status)) throw error;
			unpublished.add(key);
			return null;
		}
	}

	/** The last list in a chain that hangs off its row through a to-one link, or -1 */
	function lastLinkIndex(chain: ListData[]) {
		for (let i = chain.length - 1; i > 0; i--) if (linkOf(chain[i]!)?.via) return i;
		return -1;
	}

	/**
	 * The item a list behind a to-one link belongs to, e.g. the button group of a hero: the one the draft
	 * links to, else the published one. Null when there's none yet; the first save creates it. `inDraft`
	 * when the draft holds the item's changes, so it may not be published yet. `unnamed` is a linked item
	 * the draft created without an id, e.g. from the item page; its rows are all in the draft.
	 */
	async function resolveLinked(
		chain: ListData[],
		index: number,
		draft: Record<string, any> | null,
	): Promise<{ item: PrimaryKey | null; inDraft: boolean; unnamed?: Record<string, any> }> {
		const list = chain[index]!;
		const { collection, via } = linkOf(list)!;
		const primaryKey = getPrimaryKey(list.collection);
		const draftItem = getDraftRowItem(draft, chain.slice(0, index + 1));

		if (draftItem && via! in draftItem) {
			const value = draftItem[via!];
			if (!isPlainObject(value)) return { item: value ?? null, inDraft: false };

			if (value[primaryKey] == null) return { item: null, inDraft: true, unnamed: value };
			return { item: value[primaryKey], inDraft: true };
		}

		const owner = rowItemOf(list);
		if (owner == null) return { item: null, inDraft: false };

		try {
			const response = await api.get(`${getEndpoint(collection)}/${encodeURIComponent(owner)}`, {
				params: { fields: [via] },
			});

			const value = response.data.data?.[via!];
			return { item: isPlainObject(value) ? (value[primaryKey] ?? null) : (value ?? null), inDraft: false };
		} catch (error: any) {
			// A block only the draft created has no published link yet
			if (draftItem && [403, 404].includes(error?.response?.status)) return { item: null, inDraft: false };
			throw error;
		}
	}

	/** The stored draft of a top-level item, or null when there's no draft open (or given) */
	function getDraft(root: SaveTarget, key = version.value?.key ?? null): Promise<Record<string, any> | null> {
		if (!key || !isVersioned(root.collection)) return Promise.resolve(null);

		const cacheKey = versionKey(root.collection, root.item, key);

		if (!drafts.has(cacheKey)) {
			let readId: PrimaryKey | null = null;

			const read = getVersionId(root.collection, root.item, key, false).then(async (versionId) => {
				readId = versionId ?? null;
				// Asking for just `delta` fails once the version has content, so the whole version is read
				return versionId == null ? null : ((await api.get(`/versions/${versionId}`)).data.data.delta ?? null);
			});

			drafts.set(cacheKey, read);

			read.catch((error) => {
				drafts.delete(cacheKey);

				if (readId != null && [403, 404].includes(error?.response?.status)) {
					checkGone(cacheKey, readId).catch(() => versionIds.delete(cacheKey));
				} else {
					versionIds.delete(cacheKey);
				}
			});
		}

		return drafts.get(cacheKey)!;
	}

	/** The draft's change to one list, found by following the lists' rows (and links) down from the top-level item */
	function getDraftChange(draft: Record<string, any> | null, chain: ListData[]): RelationalChange | null {
		const list = chain[chain.length - 1]!;
		let node = chain.length > 1 ? getDraftRowItem(draft, chain) : draft;

		const via = chain.length > 1 ? linkOf(list)?.via : null;
		if (via) node = node?.[via];

		const change = isPlainObject(node) ? node![list.field] : undefined;
		return isChange(change) ? change : null;
	}

	/**
	 * The draft's entry for the item behind the last list's parent row (before any link the list goes
	 * through), or null when the draft doesn't touch it. A linked item the draft only names by id is no
	 * change, so lists below it read as published.
	 */
	function getDraftRowItem(draft: Record<string, any> | null, chain: ListData[]): Record<string, any> | null {
		let node = draft;

		for (let i = 0; i < chain.length - 1; i++) {
			const via = i > 0 ? linkOf(chain[i]!)?.via : null;
			if (via) node = node?.[via];
			if (!isPlainObject(node)) return null;

			const change = node![chain[i]!.field];
			if (!isChange(change)) return null;

			const schema = getSchema(chain[i]!)!;
			const rowId = chain[i + 1]!.parent!.row;
			const entry = [...change.create, ...change.update].find((e) => String(e[schema.rowPrimaryKey]) === rowId);
			node = schema.type === 'm2a' ? entry?.[schema.junctionField!] : entry;
		}

		return isPlainObject(node) ? node : null;
	}

	/** Reads a block's own item for the fields panel, from the draft when there is one */
	async function readRow(list: ListData, row: string) {
		if (isJsonList(list)) {
			let entries = getJsonEntries(list);

			if (jsonVersion !== version.value?.key) {
				const { root } = parseJsonListPath(list.field);
				const item = await readItem(list, [root]);
				entries = getJsonListValue(item[root], list.field) ?? [];
			}

			const entry = entries.find((candidate) => String(candidate['id']) === row);
			if (!entry) throw Object.assign(new Error('Unknown row'), { response: { status: 404 } });
			return cloneDeep(entry);
		}

		const schema = getSchema(list)!;
		const info = rowInfo.value[rowKey(list, row)];
		if (!info) throw Object.assign(new Error('Unknown row'), { response: { status: 404 } });

		const fields =
			schema.type === 'm2a' ? [schema.collectionField!, `${schema.junctionField}:${info.collection}.*`] : ['*'];

		const match = (await readRows(list, fields)).find((r) => String(r[schema.rowPrimaryKey]) === row);
		const item = schema.type === 'm2a' ? match?.[schema.junctionField!] : match;
		if (!isPlainObject(item)) throw Object.assign(new Error('Unknown row'), { response: { status: 404 } });

		return item as Record<string, any>;
	}

	async function readItem(target: SaveTarget, fields?: string[]) {
		const response = await api.get(`${getEndpoint(target.collection)}/${encodeURIComponent(target.item)}`, {
			params: { ...(await getReadVersion(target)), ...(fields && { fields }) },
		});

		return response.data.data as Record<string, any>;
	}

	/** Reading a version that doesn't exist yet fails, so a page without a draft reads as published */
	async function getReadVersion(target: SaveTarget) {
		const key = version.value?.key;
		if (!key || !isVersioned(target.collection)) return {};

		const versionId = await getVersionId(target.collection, target.item, key, false);
		return versionId ? { version: key } : {};
	}

	function getRowLabel(collection: string, item: Record<string, any> | null) {
		const collectionInfo = collectionsStore.getCollection(collection);
		const template = collectionInfo?.meta?.display_template;
		const rendered = template && item ? renderPlainStringTemplate(template, item) : null;
		const fallback = LABEL_FIELDS.map((field) => item?.[field]).find((value) => typeof value === 'string' && value);
		return rendered || fallback || collectionInfo?.name || collection;
	}

	async function reorder(list: ListData, rows: string[]) {
		const schema = getSchema(list)!;
		const previous = list.rows;
		list.rows = rows;

		if (schema.type === 'json') {
			const ok = await saveJson(list, { update: rows.map((id, index) => ({ id, sort: index + 1 })) });
			if (!ok && list.rows === rows) list.rows = previous;
			return ok;
		}

		const ok = await save(list, async (context) => {
			const slots = await withHiddenRows(list, rows, context);
			const sorts = getSorts(slots);

			return {
				create: [],
				update: slots.flatMap((slot, index) =>
					typeof slot === 'string' ? [{ [schema.rowPrimaryKey]: slot, [schema.sortField]: sorts[index] }] : [],
				),
				delete: [],
			};
		});

		if (!ok && list.rows === rows) list.rows = previous;
		return ok;
	}

	/**
	 * Puts the site's visible order into the full list, so rows it hides (like a hidden block) keep their
	 * place and their sort values stay unique. Reads what the save writes to, e.g. the draft an edit on the
	 * published view lands in.
	 */
	async function withHiddenRows(list: ListData, visible: string[], { chain, key }: WriteContext): Promise<Slot[]> {
		const schema = getSchema(list)!;

		// Includes rows the draft created; their new sort folds into their create entry
		const all: Slot[] = (await readRows(list, [], chain, key)).map((row) =>
			row[schema.rowPrimaryKey] != null ? String(row[schema.rowPrimaryKey]) : { sort: row[schema.sortField] ?? null },
		);

		// Rows removed since the site rendered (e.g. by a collaborator) drop out; hidden rows keep their place
		const present = visible.filter((id) => all.includes(id));
		const shown = new Set(present);

		let next = 0;
		return all.map((slot) => (typeof slot === 'string' && shown.has(slot) ? present[next++]! : slot));
	}

	function getSorts(slots: Slot[]) {
		return assignSorts(slots.map((slot) => (typeof slot === 'string' ? null : slot.sort)));
	}

	async function remove(list: ListData, row: string) {
		// Only rows read from the page's list, not any id the site names
		if (!rowInfo.value[rowKey(list, row)]) return false;
		if (selected.value?.key === list.key && selected.value.row === row) selected.value = null;
		if (isJsonList(list)) return saveJson(list, { delete: [row] });
		return save(list, async () => ({ create: [], update: [], delete: [row] }));
	}

	/** `select: false` leaves the selection and the site's scroll alone, e.g. for blocks the AI assistant adds */
	async function insert(
		list: ListData,
		collection: string,
		edits: Record<string, any>,
		index: number,
		{ select = true }: { select?: boolean } = {},
	) {
		const schema = getSchema(list)!;
		const visible = [...list.rows];

		const selectNew = () => {
			if (select) pendingSelect.value = { key: list.key, index, count: visible.length + 1 };
		};

		if (schema.type === 'json') {
			const type = getJsonType(collection);
			if (!type) return false;

			const entry = { ...edits, id: edits['id'] ?? uuid(), ...(type.type ? { type: type.type } : {}) };
			selectNew();
			const ok = await saveJson(list, { create: [{ ...entry, sort: index + 1 }] });
			if (!ok && select) pendingSelect.value = null;
			return ok;
		}

		const item = getPrimaryKey(collection) in edits ? edits : withNewId(collection, edits);

		const created =
			schema.type === 'm2a'
				? withNewId(schema.rowCollection, { [schema.collectionField!]: collection, [schema.junctionField!]: item })
				: item;

		selectNew();

		const ok = await save(list, async (context) => {
			const order = await withHiddenRows(list, visible, context);
			// An add at the end goes after rows that just got ids, which the site didn't list yet
			const position = context.named && index === visible.length ? order.length : insertPosition(order, visible, index);
			const slots: Slot[] = [...order.slice(0, position), { sort: null }, ...order.slice(position)];
			const sorts = getSorts(slots);

			return {
				create: [{ ...created, [schema.sortField]: sorts[position] }],
				update: slots.flatMap((slot, i) =>
					typeof slot === 'string' ? [{ [schema.rowPrimaryKey]: slot, [schema.sortField]: sorts[i] }] : [],
				),
				delete: [],
			};
		});

		if (!ok && select) pendingSelect.value = null;
		return ok;
	}

	async function duplicate(list: ListData, row: string, options: { select?: boolean } = {}) {
		const schema = getSchema(list)!;
		const info = rowInfo.value[rowKey(list, row)];
		const key = rowKey(list, row);
		if (!info || duplicating.has(key)) return;

		duplicating.add(key);

		try {
			if (schema.type === 'json') {
				const entry = getJsonEntries(list).find((candidate) => String(candidate['id']) === row);
				if (entry) await insert(list, info.collection, copyBlock(entry as any), list.rows.indexOf(row) + 1, options);
				return;
			}

			// For O2M rows the copy gets its parent from the insert, so the old foreign key is dropped
			const omit = schema.type === 'o2m' ? getForeignKeys(list) : [];
			const copyFields = getCopyFields(info.collection, DUPLICATE_DEPTH);

			const fields =
				schema.type === 'm2a'
					? [
							schema.collectionField!,
							...copyFields.map((field) => `${schema.junctionField}:${info.collection}.${field}`),
						]
					: copyFields;

			const match = (await readRows(list, fields)).find((r) => String(r[schema.rowPrimaryKey]) === row);
			const item = schema.type === 'm2a' ? match?.[schema.junctionField!] : match;
			if (!isPlainObject(item)) return;

			const expanded = await expandLinks(info.collection, item, DUPLICATE_DEPTH);
			const copy = toCreate(info.collection, expanded, DUPLICATE_DEPTH, omit);
			await insert(list, info.collection, copy, list.rows.indexOf(row) + 1, options);
		} catch (error) {
			unexpectedError(error);
		} finally {
			duplicating.delete(key);
		}
	}

	/**
	 * Placeholder text for a new block's text fields, like Puck's defaultProps, so a dropped block shows
	 * up on the page with something to click and edit. Fields with a database default keep it.
	 */
	function getStarterValues(collection: string) {
		const values: Record<string, string> = {};

		for (const field of getJsonType(collection)?.fields ?? fieldsStore.getFieldsForCollection(collection)) {
			if (!['string', 'text'].includes(field.type) || field.schema?.is_primary_key) continue;
			if (field.schema?.default_value != null || field.meta?.hidden || field.meta?.readonly) continue;
			// Placeholder text would fail these on the second block of the same type
			if (field.schema?.is_unique || field.meta?.validation) continue;
			// Settings rather than copy; "Button URL" as a link would publish as a broken one
			if (NOT_COPY_FIELD.test(field.field)) continue;

			const text = field.meta?.options?.placeholder || field.name;

			if (field.meta?.interface === 'input-rich-text-html') values[field.field] = `<p>${text}</p>`;
			else if ([null, undefined, 'input', 'input-multiline', 'input-rich-text-md'].includes(field.meta?.interface))
				values[field.field] = text;
		}

		return values;
	}

	/** Fields of a new row that the insert fills in: its link to the parent and its sort */
	function getInsertFields(list: ListData) {
		if (isJsonList(list)) return ['id', 'type'];
		const schema = getSchema(list);
		return schema ? [schema.sortField, ...getForeignKeys(list)] : [];
	}

	function getForeignKeys(list: ListData) {
		return relationsStore
			.getRelationsForField(list.collection, list.field)
			.filter((relation) => relation.meta?.one_field === list.field)
			.map((relation) => relation.field);
	}

	function getO2M(collection: string, field: string) {
		return relationsStore
			.getRelationsForField(collection, field)
			.find((relation) => relation.related_collection === collection && relation.meta?.one_field === field);
	}

	function getO2MFields(collection: string) {
		return fieldsStore
			.getFieldsForCollection(collection)
			.filter((field) => getO2M(collection, field.field))
			.map((field) => field.field);
	}

	/** What a duplicate reads: the item, its children down to `depth`, and the items it owns through a link */
	function getCopyFields(collection: string, depth: number, path: string[] = []): string[] {
		const fields = ['*'];

		if (depth > 1) {
			for (const field of getO2MFields(collection)) {
				const child = getO2M(collection, field)!.collection;
				fields.push(...getCopyFields(child, depth - 1, path).map((sub) => `${field}.${sub}`));
			}
		}

		for (const [field, related] of getOwnedLinks(collection, path)) {
			// A linked item and its list are part of the item, e.g. a hero's button group and its buttons
			fields.push(...getCopyFields(related, depth + 1, [...path, collection]).map((sub) => `${field}.${sub}`));
		}

		return fields;
	}

	/**
	 * To-one links to an item that only holds this item's list, like a hero's button group, as [field,
	 * collection]. A copy gets its own. Links to things with a life of their own (a page, a user) don't count.
	 */
	function getOwnedLinks(collection: string, path: string[] = []) {
		return relationsStore.relations.flatMap((relation): [string, string][] => {
			const related = relation.related_collection;

			if (relation.collection !== collection || !related || relation.meta?.one_field) return [];
			if (related.startsWith('directus_') || related === collection || path.includes(related)) return [];
			if (isVersioned(related) || collectionsStore.getCollection(related)?.meta?.singleton) return [];
			if (getLinkField(collection, related) !== relation.field || !getListFields(related).length) return [];

			return [[relation.field, related]];
		});
	}

	/**
	 * Reads in full the linked items a copy owns that the draft names only by id, or relinks to another
	 * item, e.g. a hero the draft points at another button group: the read only has the published group.
	 */
	async function expandLinks(
		collection: string,
		item: Record<string, any>,
		depth: number,
		path: string[] = [],
	): Promise<Record<string, any>> {
		const result = { ...item };

		if (depth > 1) {
			for (const field of getO2MFields(collection)) {
				const child = getO2M(collection, field)!.collection;
				const expand = (row: unknown) => (isPlainObject(row) ? expandLinks(child, row as any, depth - 1, path) : row);
				const value = result[field];

				if (Array.isArray(value)) result[field] = await Promise.all(value.map(expand));
				else if (isChange(value)) result[field] = { ...value, create: await Promise.all(value.create.map(expand)) };
			}
		}

		for (const [field, related] of getOwnedLinks(collection, path)) {
			let value = result[field];
			const linkedPath = [...path, collection];
			const id = isPlainObject(value) ? value[getPrimaryKey(related)] : value;
			const partial = !isPlainObject(value) || getListFields(related).some((list) => !Array.isArray(value[list]));

			if (id != null && partial) {
				// Only a group the draft spells out may be missing; one named by id must be read to be copied
				const published =
					(await readPublished(related, id, isPlainObject(value), getCopyFields(related, depth + 1, linkedPath))) ?? {};

				value = isPlainObject(value) ? mergeItem(related, published, value) : published;
			}

			if (isPlainObject(value)) result[field] = await expandLinks(related, value, depth + 1, linkedPath);
		}

		return result;
	}

	/** Turns a read item into a create payload with new ids, copying its O2M children and owned links instead of sharing them */
	function toCreate(
		collection: string,
		item: Record<string, any>,
		depth: number,
		omit: string[] = [],
		path: string[] = [],
	): Record<string, any> {
		const copy: Record<string, any> = {};
		const owned = new Map(getOwnedLinks(collection, path));

		for (const field of fieldsStore.getFieldsForCollection(collection)) {
			const value = item[field.field];

			if (value === undefined || field.schema?.is_primary_key || omit.includes(field.field)) continue;
			if (AUTO_FIELD_SPECIALS.some((special) => field.meta?.special?.includes(special))) continue;

			const o2m = getO2M(collection, field.field);

			if (o2m) {
				// A block the draft created holds its children as a change rather than a list
				let children: Record<string, any>[] = Array.isArray(value) ? value : [];
				if (isChange(value)) children = value.create;

				if (depth > 1 && children.length) {
					copy[field.field] = {
						create: children
							.filter(isPlainObject)
							.map((child) => toCreate(o2m.collection, child, depth - 1, [o2m.field], path)),
						update: [],
						delete: [],
					};
				}

				continue;
			}

			const related = owned.get(field.field);

			if (related && isPlainObject(value)) {
				copy[field.field] = toCreate(related, value, depth + 1, [], [...path, collection]);
				continue;
			}

			copy[field.field] = value;
		}

		return withNewId(collection, copy);
	}

	/**
	 * New items get their id up front (uuid keys only), so a draft can point at a block it created. An
	 * integer id chosen here would collide with the database's own numbering once published.
	 */
	function withNewId(collection: string, values: Record<string, any>) {
		const field = fieldsStore.getPrimaryKeyFieldForCollection(collection);
		return field?.type === 'uuid' ? { ...values, [field.field]: uuid() } : values;
	}

	/**
	 * Related items a panel edit creates get their ids up front too, so the draft can name them again,
	 * e.g. a button group made from a hero's fields, and the buttons in it.
	 */
	function withNewIds(collection: string, values: Record<string, any>): Record<string, any> {
		const result = { ...values };

		for (const [field, value] of Object.entries(values)) {
			const o2m = getO2M(collection, field);

			if (o2m && isChange(value)) {
				result[field] = {
					...value,
					create: value.create.map((entry) =>
						isPlainObject(entry) ? withNewIds(o2m.collection, withId(o2m.collection, entry)) : entry,
					),
				};

				continue;
			}

			const related = relationsStore
				.getRelationsForField(collection, field)
				.find((relation) => relation.collection === collection && relation.field === field)?.related_collection;

			if (related && isPlainObject(value)) result[field] = withNewIds(related, withId(related, value));
		}

		return result;
	}

	/** An unsaved item edited again in a drawer comes back with its key set to undefined */
	function withId(collection: string, values: Record<string, any>) {
		return values[getPrimaryKey(collection)] != null ? values : withNewId(collection, values);
	}

	/** Fields holding lists of blocks, which the outline edits rather than the fields panel */
	function getListFields(collection: string) {
		const json = getJsonType(collection);
		if (json) return json.fields.filter((field) => field.meta?.interface === 'list').map((field) => field.field);

		return getO2MFields(collection).filter((field) => getO2M(collection, field)?.meta?.sort_field);
	}

	async function updateRow(list: ListData, row: string, values: Record<string, any>) {
		const schema = getSchema(list)!;
		const info = rowInfo.value[rowKey(list, row)];
		if (!info) return false;

		if (schema.type === 'json') {
			// An entry's `type` names its block type, unless its list has none (a repeater), where it's a field like any other
			const { id: _id, ...rest } = values;
			const { type: _type, ...typed } = rest;
			const edits = getJsonType(info.collection)?.type === null ? rest : typed;
			return saveJson(list, { update: [{ id: row, ...edits }] }, () => markSaved(info.collection, row));
		}

		const edits = withNewIds(info.collection, values);

		const itemPrimaryKey = getPrimaryKey(info.collection);

		const update =
			schema.type === 'm2a'
				? {
						[schema.rowPrimaryKey]: row,
						// Directus needs the collection alongside a nested M2A item update
						[schema.collectionField!]: info.collection,
						[schema.junctionField!]: { [itemPrimaryKey]: info.item, ...edits },
					}
				: { [schema.rowPrimaryKey]: row, ...edits };

		const ok = await save(list, async () => ({ create: [], update: [update], delete: [] }));

		if (ok) {
			markSaved(info.collection, info.item);
			staleRows.add(rowKey(list, row));
			fetchRowInfo();
		}

		return ok;
	}

	function markSaved(collection: string, item: PrimaryKey) {
		savedItem.value = { collection, item, seq: (savedItem.value?.seq ?? 0) + 1 };
	}

	/** Saves edits straight to an item, e.g. the page that owns the top-level list */
	function updateItem(target: SaveTarget, edits: Record<string, any>) {
		const key = getWriteVersion(target.collection);
		const page = rootKey(lists.value);

		return enqueue(async () => {
			await write(target.collection, target.item, edits, key);
			await afterWrite(key, page);
			onSaved(target);
			markSaved(target.collection, target.item);
		});
	}

	/** Runs a save after the ones before it; resolves to whether it worked */
	function enqueue(task: () => Promise<void>) {
		pendingSaves.value++;

		const run = queue.then(task).then(
			() => true,
			(error) => {
				if (error instanceof DraftGoneError) {
					if (!error.found) refusedSaves.value++;
				} else if (error instanceof LinkWithoutIdError) linkWithoutId.value++;
				else unexpectedError(error);
				return false;
			},
		);

		queue = run.finally(() => pendingSaves.value--);
		return run;
	}

	/**
	 * Writes a relational change to the list's parent item. When a version is active, the change is nested
	 * up through parent lists to the top-level item (e.g. cards inside a pricing block), matching how block
	 * edits are stored on a versioned page, even when a block in between is versioned itself.
	 * Where it goes is fixed now, so a save still queued when the page changes can't land somewhere else. The
	 * change is built once it's this save's turn, from data that includes the saves before it.
	 */
	function save(list: ListData, buildChange: (context: WriteContext) => Promise<RelationalChange>) {
		const chain = chainOf(list);
		const key = getWriteVersion(chain[0]!.collection);
		const page = rootKey(lists.value);

		if (!isOnPage(list)) return Promise.resolve(false);

		return enqueue(async () => {
			// A save that conflicts with one made since it read the list is built again from the fresh rows
			const named = key ? await nameLinkedItems(chain, key) : false;

			for (let attempt = 0; ; attempt++) {
				try {
					await writeChange(list, chain, key, await buildChange({ chain, key, named }));
					break;
				} catch (error: any) {
					if (!key || !isSortConflict(error) || attempt >= SAVE_RETRIES) throw error;
				}
			}

			await afterWrite(key, page);
			onSaved(list);
			if (key) refreshDraft();
		});
	}

	/**
	 * Gives linked items the draft created without an id (e.g. a button group made on the item page) one,
	 * with ids for their rows too, in a save of their own: the draft replaces such an item whole. Runs
	 * before a change is built, so its rows are listed and counted, e.g. an add at the end goes after them.
	 */
	async function nameLinkedItems(chain: ListData[], key: string) {
		let named = false;

		for (let index = 1; index < chain.length; index++) {
			const target = chain[index]!;
			if (!linkOf(target)?.via) continue;

			const { unnamed } = await resolveLinked(chain, index, await getDraft(chain[0]!, key));
			if (!unnamed || fieldsStore.getPrimaryKeyFieldForCollection(target.collection)?.type !== 'uuid') continue;

			const withKey = withNewIds(target.collection, withNewId(target.collection, unnamed));
			await writeChange(target, chain.slice(0, index + 1), key, null, withKey);
			named = true;
		}

		return named;
	}

	/**
	 * Nests a list's change up through its parent lists to the top-level item, and writes it there. A list
	 * behind a to-one link goes through the block that links to it, creating the linked item (e.g. a
	 * hero's button group) when there isn't one yet. Without a version, changes go straight to the item
	 * that holds the list. `named` replaces the last list's linked item whole, to give it an id.
	 */
	async function writeChange(
		list: ListData,
		chain: ListData[],
		key: string | null,
		change: RelationalChange | null,
		named?: Record<string, any>,
	) {
		let payload: Record<string, any> = change ? { [list.field]: change } : {};
		let index = chain.length - 1;
		const draft = key ? await getDraft(chain[0]!, key) : null;

		while (index > 0) {
			const target = chain[index]!;
			const link = linkOf(target)!;
			const parentList = chain[index - 1]!;
			const parentSchema = getSchema(parentList)!;
			if (!key && !link.via) break;

			let item: Record<string, any>;

			if (link.via) {
				const resolved = named ? null : await resolveLinked(chain, index, draft);
				const linked = resolved?.item ?? null;
				const owner = rowItemOf(target);
				const isUuid = fieldsStore.getPrimaryKeyFieldForCollection(target.collection)?.type === 'uuid';

				// One the draft creates without an id couldn't be added to again before it's published. A uuid
				// one was named before this change was built, so this is an integer key
				if (resolved?.unnamed || (key && !named && linked == null && !isUuid)) throw new LinkWithoutIdError();

				if (!key && linked != null) {
					await write(target.collection, linked, payload, null);
					return;
				}

				if (owner == null) throw new Error(`No ${link.collection} to link ${target.collection} to`);

				let linkedItem: Record<string, any>;

				if (named) linkedItem = named;
				else if (linked == null) linkedItem = withNewId(target.collection, payload);
				else linkedItem = { [getPrimaryKey(target.collection)]: linked, ...payload };

				named = undefined;

				if (!key) {
					await write(link.collection, owner, { [link.via]: linkedItem }, null);
					return;
				}

				item = { [getPrimaryKey(link.collection)]: owner, [link.via]: linkedItem };
			} else {
				item = { [getPrimaryKey(target.collection)]: target.item, ...payload };
			}

			const row =
				parentSchema.type === 'm2a'
					? {
							[parentSchema.rowPrimaryKey]: target.parent!.row,
							[parentSchema.collectionField!]: link.collection,
							[parentSchema.junctionField!]: item,
						}
					: item;

			payload = { [parentList.field]: { create: [], update: [row], delete: [] } };
			index--;
		}

		const target = chain[index]!;
		await write(target.collection, target.item, payload, key);
	}

	/**
	 * Whether a list is part of the page, as read from the API: its top-level item is the page's, and each
	 * list it nests under holds the row it hangs off. The site only reports lists, so a script on it can't
	 * point saves at an item the page doesn't contain.
	 */
	function isOnPage(list: ListData) {
		const page = supportedLists.value.find((candidate) => !candidate.parent);
		const chain = chainOf(list);
		const root = chain[0]!;

		if (!page || root.collection !== page.collection || String(root.item) !== String(page.item)) return false;

		return chain.every((entry, index) => {
			if (index === 0) return true;
			const info = rowInfo.value[rowKey(chain[index - 1]!, entry.parent!.row)];
			const link = linkOf(entry);
			if (!info || !link) return false;

			// An entry of a JSON list is known by its id in the list's value, read from the API
			if (isJsonList(entry)) return true;

			// A linked item is found from the row's block when saving, never taken from the site
			return link.via
				? info.collection === link.collection
				: info.collection === entry.collection && String(info.item) === String(entry.item);
		});
	}

	/** Whether an item is the page or a block on it, so the site's edits to it can be saved without asking */
	function isPageItem(collection: string, item: PrimaryKey) {
		const page = supportedLists.value.find((candidate) => !candidate.parent);
		if (page && page.collection === collection && String(page.item) === String(item)) return true;

		return supportedLists.value.some(
			(list) =>
				isOnPage(list) &&
				getRows(list).some((row) => {
					const info = rowInfo.value[rowKey(list, row)];
					return info?.collection === collection && String(info.item) === String(item);
				}),
		);
	}

	/** The version a write goes to: the open one, or the draft when editing a versioned page's published view */
	function getWriteVersion(collection: string) {
		if (!isVersioned(collection)) return null;
		if (version.value) return version.value.key;
		return canUseDraft.value ? VERSION_KEY_DRAFT : null;
	}

	/** Editing starts on a versioned page's published view: the page moves to its draft before anything is saved */
	function startDraft() {
		const root = lists.value.find((list) => !list.parent);
		if (version.value || !canUseDraft.value || !root || !isVersioned(root.collection)) return Promise.resolve();

		startingDraft ??= switchToDraft().finally(() => (startingDraft = null));
		return startingDraft;
	}

	/** The first edit on a published view lands in the draft, then the page switches to show it */
	async function afterWrite(key: string | null, page: string | null) {
		if (key && !version.value && page === rootKey(lists.value)) await switchToDraft();
	}

	/**
	 * Versions store one change per top-level field. The server merges this save's change into the stored
	 * one (creates and deletes add up, updates to the same row combine, and updates or deletes of a row the
	 * draft created change its create entry), so saves by others in the meantime are kept.
	 */
	async function write(collection: string, item: PrimaryKey, payload: Record<string, any>, key: string | null) {
		await beforeWrite?.();

		if (!key) {
			await api.patch(`${getEndpoint(collection)}/${encodeURIComponent(item)}`, payload);
			return;
		}

		const cacheKey = versionKey(collection, item, key);
		const versionId = (await getVersionId(collection, item, key, true))!;
		drafts.clear();

		try {
			await api.post(`/versions/${versionId}/save`, payload, { params: { mergeChanges: true } });
		} catch (error: any) {
			// Published or discarded elsewhere. A fresh draft would get a change made against the old one
			if ([403, 404].includes(error?.response?.status) && (await checkGone(cacheKey, versionId))) {
				throw new DraftGoneError(true);
			}

			throw error;
		}
	}

	/** A row as the draft shows it: the draft's update applied to the published row, down through its children */
	function mergeItem(collection: string, base: Record<string, any>, incoming: Record<string, any>) {
		const result = { ...base };

		for (const [field, value] of Object.entries(incoming)) {
			const current = base[field];
			const o2m = getO2M(collection, field);

			if (o2m && Array.isArray(current) && isChange(value)) {
				result[field] = applyChange(o2m.collection, current, value);
				continue;
			}

			const m2o = relationsStore
				.getRelationsForField(collection, field)
				.find((relation) => relation.collection === collection && relation.field === field);

			const related = m2o?.meta?.one_collection_field
				? (incoming[m2o.meta.one_collection_field] ?? base[m2o.meta.one_collection_field])
				: m2o?.related_collection;

			// As the server does: a draft that links another item (or a new one) replaces the published one
			result[field] = related && isSameItem(related, current, value) ? mergeItem(related, current, value) : value;
		}

		return result;
	}

	function isSameItem(collection: string, current: unknown, value: unknown) {
		if (!isPlainObject(current) || !isPlainObject(value)) return false;

		const primaryKey = getPrimaryKey(collection);
		const before = (current as Record<string, any>)[primaryKey];
		const after = (value as Record<string, any>)[primaryKey];
		return before != null && after != null && String(before) === String(after);
	}

	/** Published rows (or their ids) with a draft's change applied: deletes dropped, updates merged, creates added */
	function applyChange(collection: string, rows: unknown[], change: RelationalChange): any[] {
		const primaryKey = getPrimaryKey(collection);
		const deleted = new Set(change.delete.map(String));
		const idOf = (row: unknown) => String(isPlainObject(row) ? (row as Record<string, any>)[primaryKey] : row);

		return [
			...rows
				.filter((row) => !deleted.has(idOf(row)))
				.map((row) => {
					const update = isPlainObject(row) && change.update.find((entry) => String(entry[primaryKey]) === idOf(row));
					return update ? mergeItem(collection, row as Record<string, any>, update) : row;
				}),
			...change.create,
		];
	}

	/** The server refuses a save whose sorts clash with rows another save added since this one read the list */
	function isSortConflict(error: any) {
		const reason = error?.response?.data?.errors?.[0]?.extensions?.reason;
		return error?.response?.status === 422 && typeof reason === 'string' && reason.startsWith('Sort conflict');
	}

	function isChange(value: unknown): value is RelationalChange {
		return (
			isPlainObject(value) &&
			Array.isArray((value as any).create) &&
			Array.isArray((value as any).update) &&
			Array.isArray((value as any).delete)
		);
	}

	function isVersioned(collection: string) {
		return !!collectionsStore.getCollection(collection)?.meta?.versioning;
	}

	function versionKey(collection: string, item: PrimaryKey, key: string) {
		return `${collection}:${item}:${key}`;
	}

	async function getVersionId(collection: string, item: PrimaryKey, key: string, create: boolean) {
		const cacheKey = versionKey(collection, item, key);
		// Even a draft someone has since started again: edits made against the old one don't go into it
		if (create && goneDrafts.has(cacheKey)) throw new DraftGoneError();

		const cached = versionIds.get(cacheKey);
		if (cached != null || (cached === null && !create)) return cached;

		let lookup = versionLookups.get(cacheKey);

		if (!lookup) {
			lookup = api
				.get('/versions', {
					params: {
						filter: { collection: { _eq: collection }, item: { _eq: String(item) }, key: { _eq: key } },
						limit: 1,
						fields: ['id'],
					},
				})
				.then(({ data: { data } }) => (data[0]?.id as PrimaryKey | undefined) ?? null)
				.finally(() => versionLookups.delete(cacheKey));

			versionLookups.set(cacheKey, lookup);
		}

		const existing = await lookup;

		if (existing != null) {
			versionIds.set(cacheKey, existing);
			return existing;
		}

		if (!create) {
			versionIds.set(cacheKey, null);
			return null;
		}

		const {
			data: { data: created },
		} = await api.post('/versions', { key, collection, item: String(item) });

		versionIds.set(cacheKey, created.id);
		return created.id as PrimaryKey;
	}
}
