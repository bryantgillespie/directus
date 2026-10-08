import type { ContentVersion, PrimaryKey } from '@directus/types';
import { getEndpoint } from '@directus/utils';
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

type RelationalChange = { create: Record<string, any>[]; update: Record<string, any>[]; delete: PrimaryKey[] };

export function useBlockLists({
	version,
	switchToDraft,
	onSaved,
}: {
	version: Ref<Pick<ContentVersion, 'key'> | null>;
	switchToDraft: () => Promise<void>;
	onSaved: (list: ListData) => void;
}) {
	const relationsStore = useRelationsStore();
	const collectionsStore = useCollectionsStore();
	const fieldsStore = useFieldsStore();

	const lists = ref<ListData[]>([]);
	const selected = ref<SelectRowData>(null);
	const rowInfo = ref<Record<string, RowInfo>>({});
	const saving = ref(false);

	const supportedLists = computed(() => lists.value.filter((list) => getSchema(list)));

	watch(lists, fetchRowInfo);

	return {
		siteLists: lists,
		lists: supportedLists,
		selected,
		rowInfo,
		saving,
		getSchema,
		getListLabel,
		reorder,
		remove,
		insert,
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

	async function fetchRowInfo() {
		const info: Record<string, RowInfo> = {};

		await Promise.all(
			supportedLists.value.map(async (list) => {
				const schema = getSchema(list)!;
				if (list.rows.length === 0) return;

				const fields =
					schema.type === 'm2a'
						? [
								schema.rowPrimaryKey,
								schema.collectionField!,
								...schema.allowedCollections.map((collection) => `${schema.junctionField}:${collection}.*`),
							]
						: ['*'];

				try {
					const response = await api.get(getEndpoint(schema.rowCollection), {
						params: {
							filter: { [schema.rowPrimaryKey]: { _in: list.rows } },
							fields,
							limit: -1,
						},
					});

					for (const row of response.data.data as Record<string, any>[]) {
						const collection = schema.type === 'm2a' ? row[schema.collectionField!] : schema.rowCollection;
						const item = schema.type === 'm2a' ? row[schema.junctionField!] : row;

						const itemPrimaryKey = fieldsStore.getPrimaryKeyFieldForCollection(collection)?.field ?? 'id';

						info[rowKey(list, String(row[schema.rowPrimaryKey]))] = {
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

		rowInfo.value = info;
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

		await save(list, { create: [created], update, delete: [] });
	}

	async function updateRow(list: ListData, row: string, edits: Record<string, any>) {
		const schema = getSchema(list)!;
		const info = rowInfo.value[rowKey(list, row)];
		if (!info) return false;

		const itemPrimaryKey = fieldsStore.getPrimaryKeyFieldForCollection(info.collection)?.field ?? 'id';

		const update =
			schema.type === 'm2a'
				? { [schema.rowPrimaryKey]: row, [schema.junctionField!]: { [itemPrimaryKey]: info.item, ...edits } }
				: { [schema.rowPrimaryKey]: row, ...edits };

		return save(list, { create: [], update: [update], delete: [] });
	}

	/** Saves edits to the item that owns a top-level list, e.g. the page itself */
	async function updateItem(list: ListData, edits: Record<string, any>) {
		saving.value = true;

		try {
			await write(list.collection, list.item, edits);
			onSaved(list);
			fetchRowInfo();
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
						? { [parentSchema.rowPrimaryKey]: target.parent.row, [parentSchema.junctionField!]: item }
						: item;

				payload = { [parentList.field]: { create: [], update: [row], delete: [] } };
				target = parentList;
			}

			await write(target.collection, target.item, payload);
			onSaved(list);
			fetchRowInfo();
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
