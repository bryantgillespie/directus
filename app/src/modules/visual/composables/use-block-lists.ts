import type { ContentVersion, PrimaryKey } from '@directus/types';
import { getEndpoint, getFieldsFromTemplate } from '@directus/utils';
import type { ListData, SelectRowData } from '@directus/visual-editing/types';
import { computed, nextTick, type Ref, ref, watch } from 'vue';
import api from '@/api';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';
import { renderPlainStringTemplate } from '@/utils/render-string-template';
import { unexpectedError } from '@/utils/unexpected-error';

export type ListSchema = {
	type: 'm2a' | 'o2m';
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

/** How many levels of child rows a duplicate copies, e.g. a pricing block (1) and its cards (2) */
const DUPLICATE_DEPTH = 2;

/** What a save reports back to the site: a list, or a single editable element */
type SaveTarget = Pick<ListData, 'key' | 'collection' | 'item'>;

type RelationalChange = { create: Record<string, any>[]; update: Record<string, any>[]; delete: PrimaryKey[] };

export function useBlockLists({
	version,
	switchToDraft,
	onSaved,
}: {
	version: Ref<Pick<ContentVersion, 'key'> | null>;
	switchToDraft: () => Promise<void>;
	onSaved: (target: SaveTarget) => void;
}) {
	const relationsStore = useRelationsStore();
	const collectionsStore = useCollectionsStore();
	const fieldsStore = useFieldsStore();

	const lists = ref<ListData[]>([]);
	const selected = ref<SelectRowData>(null);
	const rowInfo = ref<Record<string, RowInfo>>({});
	const saving = ref(false);
	/** The last item whose fields were saved, so a fields panel showing it knows to reload */
	const savedItem = ref<{ collection: string; item: PrimaryKey; seq: number } | null>(null);
	/** Rows whose labels may have changed with an edit */
	const staleRows = new Set<string>();
	/** A just-inserted row to select once the site re-renders with it */
	const pendingSelect = ref<{ key: string; index: number; count: number } | null>(null);

	const supportedLists = computed(() => lists.value.filter((list) => getSchema(list)));

	watch(lists, fetchRowInfo);

	return {
		siteLists: lists,
		lists: supportedLists,
		selected,
		rowInfo,
		saving,
		pendingSelect,
		savedItem,
		getSchema,
		getListLabel,
		reorder,
		remove,
		insert,
		duplicate,
		getStarterValues,
		updateRow,
		updateItem,
	};

	function getSchema(list: Pick<ListData, 'collection' | 'field'>): ListSchema | null {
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

	function getListLabel(list: ListData) {
		return fieldsStore.getField(list.collection, list.field)?.name ?? list.field;
	}

	function rowKey(list: ListData, row: string) {
		return `${list.key}:${row}`;
	}

	/**
	 * Fetches labels for rows that don't have one yet, plus rows edited since. A reorder or an unchanged
	 * list costs nothing, and only the fields a label needs are requested.
	 */
	async function fetchRowInfo() {
		const pending = supportedLists.value
			.map((list) => ({
				list,
				rows: list.rows.filter((row) => !rowInfo.value[rowKey(list, row)] || staleRows.has(rowKey(list, row))),
			}))
			.filter(({ rows }) => rows.length > 0);

		pending.forEach(({ list, rows }) => rows.forEach((row) => staleRows.delete(rowKey(list, row))));

		const fetched: Record<string, RowInfo> = {};

		await Promise.all(
			pending.map(async ({ list, rows }) => {
				const schema = getSchema(list)!;

				const fields =
					schema.type === 'm2a'
						? [
								schema.rowPrimaryKey,
								schema.collectionField!,
								...schema.allowedCollections.flatMap((collection) =>
									getLabelFields(collection).map((field) => `${schema.junctionField}:${collection}.${field}`),
								),
							]
						: [schema.rowPrimaryKey, ...getLabelFields(schema.rowCollection)];

				try {
					const response = await api.get(getEndpoint(schema.rowCollection), {
						params: { filter: { [schema.rowPrimaryKey]: { _in: rows } }, fields, limit: -1 },
					});

					for (const row of response.data.data as Record<string, any>[]) {
						const collection = schema.type === 'm2a' ? row[schema.collectionField!] : schema.rowCollection;
						const item = schema.type === 'm2a' ? row[schema.junctionField!] : row;
						const itemPrimaryKey = fieldsStore.getPrimaryKeyFieldForCollection(collection)?.field ?? 'id';

						fetched[rowKey(list, String(row[schema.rowPrimaryKey]))] = {
							collection,
							item: item?.[itemPrimaryKey],
							label: getRowLabel(collection, item),
						};
					}
				} catch {
					// Labels are a nicety; the outline falls back to a generic row label
				}
			}),
		);

		// Merged against the lists as they are now, since they may have changed while this was in flight
		const onPage = new Set(supportedLists.value.flatMap((list) => list.rows.map((row) => rowKey(list, row))));

		const next = Object.fromEntries(
			Object.entries({ ...rowInfo.value, ...fetched }).filter(([key]) => onPage.has(key)),
		);

		const changed = Object.keys(fetched).length > 0 || Object.keys(next).length !== Object.keys(rowInfo.value).length;

		if (changed) rowInfo.value = next;
	}

	function getLabelFields(collection: string) {
		const primaryKey = fieldsStore.getPrimaryKeyFieldForCollection(collection)?.field ?? 'id';
		const template = collectionsStore.getCollection(collection)?.meta?.display_template;
		const fallback = LABEL_FIELDS.filter((field) => fieldsStore.getField(collection, field));
		return [...new Set([primaryKey, ...getFieldsFromTemplate(template), ...fallback])];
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

		const ok = await save(list, {
			create: [],
			update: rows.map((id, index) => ({ [schema.rowPrimaryKey]: id, [schema.sortField]: index + 1 })),
			delete: [],
		});

		if (!ok) list.rows = previous;
		return ok;
	}

	async function remove(list: ListData, row: string) {
		if (selected.value?.key === list.key && selected.value.row === row) selected.value = null;
		await save(list, { create: [], update: [], delete: [row] });
	}

	async function insert(list: ListData, collection: string, edits: Record<string, any>, index: number) {
		const schema = getSchema(list)!;

		const created =
			schema.type === 'm2a'
				? { [schema.collectionField!]: collection, [schema.junctionField!]: edits, [schema.sortField]: index + 1 }
				: { ...edits, [schema.sortField]: index + 1 };

		const update = list.rows.map((id, i) => ({
			[schema.rowPrimaryKey]: id,
			[schema.sortField]: i < index ? i + 1 : i + 2,
		}));

		pendingSelect.value = { key: list.key, index, count: list.rows.length + 1 };
		const ok = await save(list, { create: [created], update, delete: [] });
		if (!ok) pendingSelect.value = null;
	}

	async function duplicate(list: ListData, row: string) {
		const schema = getSchema(list)!;
		const info = rowInfo.value[rowKey(list, row)];
		if (!info) return;

		try {
			// For O2M rows the copy gets its parent from the insert, so the old foreign key is dropped
			const omit = schema.type === 'o2m' ? getForeignKeys(list) : [];
			const copy = await copyItem(info.collection, info.item, DUPLICATE_DEPTH, omit);
			await insert(list, info.collection, copy, list.rows.indexOf(row) + 1);
		} catch (error) {
			unexpectedError(error);
		}
	}

	/**
	 * Placeholder text for a new block's text fields, like Puck's defaultProps, so a dropped block shows
	 * up on the page with something to click and edit. Fields with a database default keep it.
	 */
	function getStarterValues(collection: string) {
		const values: Record<string, string> = {};

		for (const field of fieldsStore.getFieldsForCollection(collection)) {
			if (!['string', 'text'].includes(field.type) || field.schema?.is_primary_key) continue;
			if (field.schema?.default_value != null || field.meta?.hidden || field.meta?.readonly) continue;

			const text = field.meta?.options?.placeholder || field.name;

			if (field.meta?.interface === 'input-rich-text-html') values[field.field] = `<p>${text}</p>`;
			else if ([null, undefined, 'input', 'input-multiline', 'input-rich-text-md'].includes(field.meta?.interface))
				values[field.field] = text;
		}

		return values;
	}

	function getForeignKeys(list: ListData) {
		return relationsStore
			.getRelationsForField(list.collection, list.field)
			.filter((relation) => relation.meta?.one_field === list.field)
			.map((relation) => relation.field);
	}

	/** Reads an item as a create payload, copying its O2M children instead of moving them */
	async function copyItem(collection: string, primaryKey: PrimaryKey, depth: number, omit: string[] = []) {
		const response = await api.get(`${getEndpoint(collection)}/${encodeURIComponent(primaryKey)}`, {
			params: { fields: ['*'] },
		});

		const item: Record<string, any> = response.data.data;
		const copy: Record<string, any> = {};

		for (const field of fieldsStore.getFieldsForCollection(collection)) {
			const value = item[field.field];

			if (value === undefined || field.schema?.is_primary_key || omit.includes(field.field)) continue;
			if (AUTO_FIELD_SPECIALS.some((special) => field.meta?.special?.includes(special))) continue;

			const o2m = relationsStore
				.getRelationsForField(collection, field.field)
				.find((relation) => relation.related_collection === collection && relation.meta?.one_field === field.field);

			if (o2m) {
				if (depth > 0 && Array.isArray(value)) {
					copy[field.field] = await Promise.all(
						value.map((child) => copyItem(o2m.collection, child, depth - 1, [o2m.field])),
					);
				}

				continue;
			}

			copy[field.field] = value;
		}

		return copy;
	}

	async function updateRow(list: ListData, row: string, edits: Record<string, any>) {
		const schema = getSchema(list)!;
		const info = rowInfo.value[rowKey(list, row)];
		if (!info) return false;

		const itemPrimaryKey = fieldsStore.getPrimaryKeyFieldForCollection(info.collection)?.field ?? 'id';

		const update =
			schema.type === 'm2a'
				? {
						[schema.rowPrimaryKey]: row,
						// Directus needs the collection alongside a nested M2A item update
						[schema.collectionField!]: info.collection,
						[schema.junctionField!]: { [itemPrimaryKey]: info.item, ...edits },
					}
				: { [schema.rowPrimaryKey]: row, ...edits };

		const ok = await save(list, { create: [], update: [update], delete: [] });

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
	async function updateItem(target: SaveTarget, edits: Record<string, any>) {
		saving.value = true;

		try {
			await write(target.collection, target.item, edits);
			onSaved(target);
			markSaved(target.collection, target.item);
			return true;
		} catch (error) {
			unexpectedError(error);
			return false;
		} finally {
			saving.value = false;
		}
	}

	/**
	 * Writes a relational change to the list's parent item. When a version is active and the parent
	 * isn't versioned (e.g. cards inside a pricing block), the change is nested up through parent lists
	 * until it reaches a versioned item, matching how block edits are stored on a versioned page.
	 */
	async function save(list: ListData, change: RelationalChange) {
		saving.value = true;

		try {
			if (!version.value && isVersioned(rootOf(list).collection)) {
				await switchToDraft();
				await nextTick();
			}

			let target = list;
			let payload: Record<string, any> = { [list.field]: change };

			while (version.value && !isVersioned(target.collection) && target.parent) {
				const parentList = lists.value.find((candidate) => candidate.key === target.parent!.key);
				const parentSchema = parentList ? getSchema(parentList) : null;
				if (!parentList || !parentSchema) break;

				const itemPrimaryKey = fieldsStore.getPrimaryKeyFieldForCollection(target.collection)?.field ?? 'id';
				const item = { [itemPrimaryKey]: target.item, ...payload };

				const row =
					parentSchema.type === 'm2a'
						? {
								[parentSchema.rowPrimaryKey]: target.parent.row,
								[parentSchema.collectionField!]: target.collection,
								[parentSchema.junctionField!]: item,
							}
						: item;

				payload = { [parentList.field]: { create: [], update: [row], delete: [] } };
				target = parentList;
			}

			await write(target.collection, target.item, payload);
			onSaved(list);
			return true;
		} catch (error) {
			unexpectedError(error);
			return false;
		} finally {
			saving.value = false;
		}
	}

	async function write(collection: string, item: PrimaryKey, payload: Record<string, any>) {
		if (!version.value && isVersioned(collection)) {
			await switchToDraft();
			await nextTick();
		}

		if (version.value && isVersioned(collection)) {
			const versionId = await fetchOrCreateVersionId(collection, item, version.value.key);
			await api.post(`/versions/${versionId}/save`, payload);
		} else {
			await api.patch(`${getEndpoint(collection)}/${encodeURIComponent(item)}`, payload);
		}
	}

	function rootOf(list: ListData): ListData {
		const parent = list.parent && lists.value.find((candidate) => candidate.key === list.parent!.key);
		return parent ? rootOf(parent) : list;
	}

	function isVersioned(collection: string) {
		return !!collectionsStore.getCollection(collection)?.meta?.versioning;
	}

	async function fetchOrCreateVersionId(collection: string, item: PrimaryKey, key: string) {
		const {
			data: { data: existing },
		} = await api.get('/versions', {
			params: {
				filter: { collection: { _eq: collection }, item: { _eq: String(item) }, key: { _eq: key } },
				limit: 1,
				fields: ['id'],
			},
		});

		if (existing.length) return existing[0].id;

		const {
			data: { data: created },
		} = await api.post('/versions', { key, collection, item: String(item) });

		return created.id;
	}
}
