import type { ContentVersion, PrimaryKey } from '@directus/types';
import type {
	InlineEditData,
	ListCapabilitiesData,
	ListData,
	MoveRowData,
	RowLabelsData,
	RowRef,
	SelectRowData,
} from '@directus/visual-editing/types';
import { computed, type Ref, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useContextStaging } from '@/ai/composables/use-context-staging';
import type EditingLayer from '@/modules/visual/components/editing-layer.vue';
import { useBlockAiTools } from '@/modules/visual/composables/use-block-ai-tools';
import type { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { parseJsonFieldPath } from '@/modules/visual/utils/json-lists';
import { isPreviewValue, previewableChanges } from '@/modules/visual/utils/preview-changes';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useNotificationsStore } from '@/stores/notifications';
import { usePermissionsStore } from '@/stores/permissions';
import { unexpectedError } from '@/utils/unexpected-error';

const AUTO_SPECIALS = new Set(['uuid', 'date-created', 'user-created', 'date-updated', 'user-updated']);

/**
 * The block controls on the site (select, move, duplicate, remove, inline edits) and the fields of the selected
 * block, shared by the visual editor and the item page's live preview. Both save through the page's draft.
 */
export function useSiteBlocks({
	blocks,
	editingLayer,
	version,
	pageTitle,
	disabled,
	openRow,
}: {
	blocks: ReturnType<typeof useBlockLists>;
	editingLayer: Readonly<Ref<InstanceType<typeof EditingLayer> | null>>;
	version: Ref<Pick<ContentVersion, 'key'> | null>;
	/** The page's title, shown above a top-level block's fields */
	pageTitle: Ref<string | null | undefined>;
	/** No block controls at all, e.g. on a phone, with nowhere to edit a block */
	disabled?: Ref<boolean>;
	/** Shows the fields of a block the user asked to edit */
	openRow: (list: ListData, row: string) => void;
}) {
	const { t } = useI18n();
	const collectionsStore = useCollectionsStore();
	const fieldsStore = useFieldsStore();
	const permissionsStore = usePermissionsStore();
	const notificationsStore = useNotificationsStore();
	const { stageVisualElement } = useContextStaging();

	const rootList = computed(() => blocks.lists.value.find((list) => !list.parent) ?? null);

	const selectedList = computed(() => {
		const selected = blocks.selected.value;
		return selected ? (blocks.lists.value.find((list) => list.key === selected.key) ?? null) : null;
	});

	/** The selected block's fields: how to read and save them, and the list to go back up to */
	const blockTarget = computed(() => {
		const selected = blocks.selected.value;
		const list = selectedList.value;
		if (!selected || !list) return null;

		const info = blocks.rowInfo.value[`${list.key}:${selected.row}`];
		if (!info) return null;

		const parentList = list.parent && blocks.lists.value.find((candidate) => candidate.key === list.parent!.key);
		const parentTitle = parentList ? blocks.rowInfo.value[`${parentList.key}:${list.parent!.row}`]?.label : null;
		const json = blocks.getJsonType(info.collection);

		return {
			collection: info.collection,
			primaryKey: info.item,
			// A block inside a JSON field: its form comes from its type, and its changes show on the site by path
			json: json ? { fields: json.fields, icon: json.icon, list } : null,
			title: info.label,
			parentTitle: parentTitle ?? pageTitle.value ?? collectionsStore.getCollection(list.collection)?.name,
			// Lists of blocks inside this one are edited on the site and in the outline
			hiddenFields: blocks.getListFields(info.collection),
			read: () => blocks.readRow(list, selected.row),
			save: (edits: Record<string, any>) => blocks.updateRow(list, selected.row, edits),
			back: () => (parentList ? onSelectRow(parentList, list.parent!.row) : clearSelection()),
		};
	});

	const pageListFieldsKey = computed(() => {
		const root = rootList.value;
		if (!root) return '';

		return blocks.lists.value
			.filter((list) => list.collection === root.collection && list.item === root.item)
			.map((list) => list.field)
			.join(',');
	});

	const pageListFields = computed(() => (pageListFieldsKey.value ? pageListFieldsKey.value.split(',') : []));

	/** What the fields panel edits: the selected block, or the page when nothing is selected */
	const fieldsTarget = computed(() => {
		const selected = blocks.selected.value;
		const list = selectedList.value;

		// A selected block whose label hasn't loaded yet shows nothing, not the page
		if (selected && list) return blockTarget.value;

		const root = rootList.value;
		if (!root) return null;

		return {
			collection: root.collection,
			primaryKey: root.item,
			title: pageTitle.value ?? collectionsStore.getCollection(root.collection)?.name ?? root.collection,
			parentTitle: null,
			// The outline already covers the page's block lists
			hiddenFields: pageListFields.value,
			json: null,
			read: () => blocks.readItem(root),
			save: (edits: Record<string, any>) => blocks.updateItem(root, edits),
			back: () => {},
		};
	});

	useBlockAiTools({ blocks, reorder });

	/** A new block with required fields to fill in first, shown in a create form */
	const creating = ref<{ list: ListData; collection: string; index: number } | null>(null);

	const creatingActive = computed({
		get: () => creating.value !== null,
		set: (active) => {
			if (!active) creating.value = null;
		},
	});

	const removing = ref<{ list: ListData; row: string } | null>(null);

	const removeDialogActive = computed({
		get: () => removing.value !== null,
		set: (active) => {
			if (!active) removing.value = null;
		},
	});

	const removingLabel = computed(() => {
		if (!removing.value) return null;
		return blocks.rowInfo.value[`${removing.value.list.key}:${removing.value.row}`]?.label ?? null;
	});

	// Unchanged ones aren't sent again (see the editing layer); a reloaded site gets them with its first lists
	watch([blocks.siteLists, blocks.rowInfo, blocks.draftRows, () => disabled?.value], ([, info]) => {
		const labels: RowLabelsData = {};

		for (const list of blocks.lists.value) {
			labels[list.key] = Object.fromEntries(list.rows.map((row) => [row, info[`${list.key}:${row}`]?.label ?? '']));
		}

		editingLayer.value?.sendRowLabels(labels);
		editingLayer.value?.sendListCapabilities(getListCapabilities());
		editingLayer.value?.sendDraftRows(blocks.draftRows.value);
	});

	let remotePaths: Record<string, any> = {};
	let localPaths: Record<string, any> = {};

	let lastPreview: { target: Parameters<typeof onFieldsPreview>[0]; changes: Record<string, any> } | null = null;

	watch([() => rootList.value?.key, () => version.value?.key, blocks.selected], () => {
		if (!lastPreview?.target.json) return;
		localPaths = {};
		lastPreview = null;
	});

	return {
		rootList,
		selectedList,
		blockTarget,
		removing,
		removeDialogActive,
		removingLabel,
		onSiteLists,
		onSiteSelectRow,
		onSelectRow,
		clearSelection,
		onSiteMoveRow,
		reorder,
		onSiteDuplicateRow,
		onSiteRowToContext,
		onSiteRemoveRow,
		onRemoveRequest,
		confirmRemove,
		onSiteInlineEdit,
		editInPanel,
		onFieldsPreview,
		onSiteLoad,
		onFieldsFocus,
		sendPreview,
		creating,
		creatingActive,
		dropNewBlock,
		onAdd,
		onCreated,
		onOutlineReorder,
		onOutlineHover,
		fieldsTarget,
	};

	function onSiteLists(lists: ListData[]) {
		blocks.siteLists.value = lists;

		const pending = blocks.pendingSelect.value;
		const pendingList = pending && lists.find((list) => list.key === pending.key);

		if (pending && pendingList && pendingList.rows.length === pending.count) {
			blocks.pendingSelect.value = null;
			onSelectRow(pendingList, pendingList.rows[pending.index]!);
			return;
		}

		// The site drops its row highlight when a re-render replaces the row element
		const selected = blocks.selected.value;

		const stillPresent =
			selected && lists.some((list) => list.key === selected.key && list.rows.includes(selected.row));

		if (selected && !stillPresent) blocks.selected.value = null;
		if (stillPresent) editingLayer.value?.sendSelectRow(selected);
	}

	function onSiteSelectRow(data: SelectRowData) {
		blocks.selected.value = data;
	}

	function onSelectRow(list: ListData, row: string) {
		blocks.selected.value = { key: list.key, row };
		editingLayer.value?.sendSelectRow(blocks.selected.value);
	}

	function clearSelection() {
		blocks.selected.value = null;
		editingLayer.value?.sendSelectRow(null);
	}

	/** What the user may do in each list; lists left out (unsupported ones) get no block controls on the site */
	function getListCapabilities() {
		const capabilities: ListCapabilitiesData = {};
		if (disabled?.value) return capabilities;

		for (const list of blocks.lists.value) {
			// Lists the site reports outside the page get no block controls
			if (!blocks.isOnPage(list)) continue;

			const { rowCollection, type } = blocks.getSchema(list)!;

			capabilities[list.key] = {
				move: permissionsStore.hasPermission(rowCollection, 'update'),
				duplicate: blocks.getCreatableCollections(list).length > 0,
				// Removing a block from a JSON field is an update of the item holding it
				remove: permissionsStore.hasPermission(rowCollection, type === 'json' ? 'update' : 'delete'),
			};
		}

		return capabilities;
	}

	function onSiteMoveRow({ key, rows }: MoveRowData) {
		const list = blocks.lists.value.find((candidate) => candidate.key === key);
		if (!list) return;

		// A move from a stale view of the list would drop or repeat rows, so the site is put back instead
		const remaining = new Set(list.rows);
		const same = rows.length === list.rows.length && rows.every((row) => remaining.delete(row));
		if (same) reorder(list, rows);
		else editingLayer.value?.sendRowOrder({ key: list.key, rows: [...list.rows] });
	}

	async function reorder(list: ListData, rows: string[]) {
		const previous = [...list.rows];
		const saved = await blocks.reorder(list, rows);

		// Puts the site back right away instead of waiting for its fallback timeout
		if (!saved) editingLayer.value?.sendRowOrder({ key: list.key, rows: previous });
		return saved;
	}

	function onSiteDuplicateRow({ key, row }: RowRef) {
		const list = blocks.lists.value.find((candidate) => candidate.key === key);
		if (list) blocks.duplicate(list, row);
	}

	/** The AI button on a block's toolbar: a JSON block is named by its path in the page's field */
	function onSiteRowToContext({ key, row }: RowRef) {
		const list = blocks.lists.value.find((candidate) => candidate.key === key);
		const info = list && blocks.rowInfo.value[`${key}:${row}`];
		if (!list || !info) return;

		if (blocks.isJsonList(list)) {
			stageVisualElement({
				key: `${key}:${row}`,
				collection: list.collection,
				item: list.item,
				fields: [`${list.field}.${row}`],
			});
		} else {
			stageVisualElement({ key: `${key}:${row}`, collection: info.collection, item: info.item });
		}
	}

	function onRemoveRequest(list: ListData, row: string) {
		removing.value = { list, row };
	}

	function onSiteRemoveRow({ key, row }: RowRef) {
		const list = blocks.lists.value.find((candidate) => candidate.key === key);
		if (list) onRemoveRequest(list, row);
	}

	function confirmRemove() {
		if (!removing.value) return;
		blocks.remove(removing.value.list, removing.value.row);
		removing.value = null;
	}

	/** Text edited in place on the site: saved through its block when it has one, so drafts nest correctly */
	function onSiteInlineEdit({ key, collection, item, field, value, previous }: InlineEditData) {
		const refuse = () => {
			editingLayer.value?.sendSaved({ key, collection, item, payload: {} });
			return false;
		};

		// Saves go wherever the editor points when they run, so an edit made on one page or version isn't saved to
		// another the editor switched to while the stored value was being read
		const destination = () => `${rootList.value?.collection}:${rootList.value?.item}:${version.value?.key}`;
		const editedOn = destination();

		// The site shows a rendered value. When it differs from what's stored (truncated, formatted, translated),
		// saving the edited text would overwrite the real value.
		const saveIfStored = (read: Promise<Record<string, any>>, save: () => Promise<unknown>) =>
			read.then(
				(stored) => {
					if (destination() !== editedOn) return refuse();
					// Site libraries from before `previous` leave it out
					if (previous === undefined || String(stored[field] ?? '').trim() === previous.trim()) return save();
					notificationsStore.add({ title: t('visual_editor_inline_mismatch'), icon: 'warning' });
					return refuse();
				},
				(error) => {
					unexpectedError(error);
					return refuse();
				},
			);

		// A field of a block inside a JSON field, named by its path from the page, e.g. `blocks.<id>.headline`
		const path = parseJsonFieldPath(field);

		const jsonList =
			path &&
			blocks.lists.value.find(
				(list) =>
					blocks.isJsonList(list) &&
					list.collection === collection &&
					String(list.item) === String(item) &&
					list.field === path.list &&
					list.rows.includes(path.row) &&
					blocks.isOnPage(list),
			);

		if (path && jsonList) {
			return saveIfStored(
				blocks.readRow(jsonList, path.row).then((entry) => ({ [field]: entry[path.field] })),
				() => blocks.updateRow(jsonList, path.row, { [path.field]: value }),
			);
		}

		for (const list of blocks.lists.value) {
			if (!blocks.isOnPage(list)) continue;

			const row = list.rows.find((candidate) => {
				const info = blocks.rowInfo.value[`${list.key}:${candidate}`];
				return info?.collection === collection && String(info.item) === String(item);
			});

			if (row) return saveIfStored(blocks.readRow(list, row), () => blocks.updateRow(list, row, { [field]: value }));
		}

		// A block not found yet (labels still loading) would otherwise be written live, around the draft
		if (blocks.isBlockCollection(collection)) return refuse();

		// Only the page itself saves straight from the site; anything else it names is edited through its edit button
		if (!blocks.isPageItem(collection, item)) {
			notificationsStore.add({ title: t('visual_editor_inline_off_page'), icon: 'warning' });
			return refuse();
		}

		const target = { key, collection, item };
		return saveIfStored(blocks.readItem(target), () => blocks.updateItem(target, { [field]: value }));
	}

	/** A block's fields on a versioned page are edited through the draft, by `openRow`; returns whether it was one */
	function editInPanel(collection: string, item: PrimaryKey, fields: string[] = []) {
		// A block inside a JSON field is named by a path from the page, like `blocks.<id>.image`
		const path = fields.length ? parseJsonFieldPath(fields[0]!) : null;

		if (path) {
			const list = blocks.lists.value.find(
				(candidate) =>
					blocks.isJsonList(candidate) &&
					candidate.collection === collection &&
					String(candidate.item) === String(item) &&
					candidate.field === path.list &&
					candidate.rows.includes(path.row),
			);

			if (list) {
				onSelectRow(list, path.row);
				openRow(list, path.row);
				return true;
			}
		}

		for (const list of blocks.lists.value) {
			const row = list.rows.find((candidate) => {
				const info = blocks.rowInfo.value[`${list.key}:${candidate}`];
				return info?.collection === collection && String(info.item) === String(item);
			});

			if (!row || !blocks.savesToDraft(list)) continue;

			onSelectRow(list, row);
			openRow(list, row);
			return true;
		}

		return false;
	}

	/** Like Puck, a dropped block appears right away, unless it has required fields to fill in first */
	function dropNewBlock(list: ListData, collection: string, index: number) {
		const values = blocks.getStarterValues(collection);
		// Set by the insert itself
		const setByInsert = new Set(blocks.getInsertFields(list));

		const needsInput = fieldsStore.getFieldsForCollection(collection).some((field) => {
			if (field.schema?.is_primary_key || setByInsert.has(field.field) || values[field.field] !== undefined)
				return false;
			if (field.schema?.default_value != null || field.meta?.special?.some((special) => AUTO_SPECIALS.has(special)))
				return false;

			// A NOT NULL column without a default fails the insert just like a required field
			return field.meta?.required || (field.schema && !field.schema.is_nullable);
		});

		if (needsInput) creating.value = { list, collection, index };
		else blocks.insert(list, collection, values, index);
	}

	/** Clicking a block type adds it after the selected block in that list, or at the end */
	function onAdd(list: ListData, collection: string) {
		const selected = blocks.selected.value;
		const selectedIndex = selected?.key === list.key ? list.rows.indexOf(selected.row) : -1;
		dropNewBlock(list, collection, selectedIndex === -1 ? list.rows.length : selectedIndex + 1);
	}

	function onCreated(edits: Record<string, any>) {
		if (!creating.value) return;

		const { list, collection, index } = creating.value;
		blocks.insert(list, collection, edits, index);
		creating.value = null;
	}

	function onOutlineReorder(list: ListData, rows: string[]) {
		editingLayer.value?.sendRowOrder({ key: list.key, rows });
		reorder(list, rows);
	}

	function onOutlineHover(list: ListData | null, row: string | null) {
		editingLayer.value?.sendHoverRow(list && row ? { key: list.key, row } : null);
	}

	/** Clicking into a field on a published view moves the page to its draft first, so typing starts from the draft */
	function onFieldsFocus(event: FocusEvent) {
		if ((event.target as HTMLElement | null)?.closest('.panel-header')) return;
		blocks.startDraft();
	}

	/** A reloaded site, e.g. on the draft it just moved to, shows the unsaved changes again */
	function onSiteLoad() {
		if (lastPreview && Object.keys(lastPreview.changes).length > 0)
			onFieldsPreview(lastPreview.target, lastPreview.changes);
	}

	/** Unsaved changes in a block's or the page's fields, shown on the site as they're typed */
	function onFieldsPreview(
		target: {
			collection: string;
			primaryKey: PrimaryKey;
			json: { fields: { field: string; meta?: any }[]; list: ListData } | null;
		},
		changes: Record<string, any>,
	) {
		lastPreview = { target, changes };

		// The first change moves the page to its draft, where the save goes, so the site shows what's being edited.
		// Usually focusing a field already did (see onFieldsFocus).
		// The form keeps the typing; the reloaded site gets it again (see onSiteLoad).
		if (Object.keys(changes).length > 0) blocks.startDraft();

		if (target.json) {
			const { list, fields } = target.json;
			const prefix = `${list.field}.${target.primaryKey}.`;

			const shown = Object.entries(changes).filter(([key, value]) => {
				const field = fields.find((candidate) => candidate.field === key);
				return field && !field.meta?.hidden && isPreviewValue(value, field);
			});

			localPaths = Object.fromEntries(
				shown.map(([key, value]) => [`${prefix}${key}`, Array.isArray(value) ? [...value] : value]),
			);

			editingLayer.value?.sendPreview({
				collection: list.collection,
				item: list.item,
				changes: { ...remotePaths, ...localPaths },
			});

			return;
		}

		sendPreview({ collection: target.collection, item: target.primaryKey, changes });
	}

	/** Unsaved changes shown on the site, cut down to what it may see (see previewableChanges) */
	function sendPreview({
		collection,
		item,
		changes,
		paths,
	}: {
		collection: string;
		item: PrimaryKey;
		changes: Record<string, any>;
		paths?: boolean;
	}) {
		if (paths) {
			remotePaths = changes;
			editingLayer.value?.sendPreview({ collection, item, changes: { ...remotePaths, ...localPaths } });
			return;
		}

		editingLayer.value?.sendPreview({
			collection,
			item,
			changes: previewableChanges(changes, (field) => fieldsStore.getField(collection, field)),
			parent: blocks.placeOf(collection, item),
		});
	}
}
