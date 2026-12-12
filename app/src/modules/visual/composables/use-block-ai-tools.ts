import type { Field } from '@directus/types';
import type { ListData } from '@directus/visual-editing/types';
import { z } from 'zod';
import type { useBlockLists } from './use-block-lists';
import { defineTool } from '@/ai/composables/define-tool';
import { useFieldsStore } from '@/stores/fields';

const VALUE_TYPES = new Set(['string', 'text', 'integer', 'bigInteger', 'float', 'decimal', 'boolean']);
const AUTO_SPECIALS = new Set(['uuid', 'date-created', 'user-created', 'date-updated', 'user-updated']);

/**
 * Lets the AI assistant read and change the blocks of the page open on the site: read a block's values, change
 * them, add a block of any type the list allows, move, duplicate or remove one. Everything goes through the
 * editor's own reads and saves, so it covers blocks that only exist in the draft and blocks inside JSON fields,
 * lands in the page's draft, and shows on the site right away.
 */
export function useBlockAiTools({
	blocks,
	reorder,
}: {
	blocks: ReturnType<typeof useBlockLists>;
	/** Saves a list's new row order, true when it saved */
	reorder: (list: ListData, rows: string[]) => Promise<boolean>;
}) {
	const fieldsStore = useFieldsStore();

	defineTool({
		name: 'read-page-blocks',
		displayName: 'Read page blocks',
		description:
			"Read the blocks of the page open in the visual editor, as they are in the page's draft: each list of blocks (the page itself, and lists inside blocks such as buttons), the blocks in it in page order, and the block types that can be added with the fields each type takes. Pass `list` and `block` to read one block's current field values instead. Blocks can exist only in the draft, so read them here rather than with the items tool. Call this before edit-page-blocks.",
		inputSchema: z.object({
			list: z.string().optional().describe('A list key, with `block`, to read that block'),
			block: z.string().optional().describe("A block id, to read that block's current values"),
		}),
		execute: async ({ list: key, block }) => {
			if (key || block) {
				const list = blocks.lists.value.find((candidate) => candidate.key === key);
				if (!list || !block || !blocks.getRows(list).includes(block))
					return { error: `No block "${block}" in list "${key}".` };

				const type = blocks.rowInfo.value[`${list.key}:${block}`]?.collection;
				if (!type) return { error: 'The block is still loading. Try again.' };

				const values = await blocks.readRow(list, block);
				const fields = valueFields(list, type).map((field) => field.field);

				return { block, type, values: Object.fromEntries(fields.map((field) => [field, values[field] ?? null])) };
			}

			return blocks.lists.value.map((list) => ({
				list: list.key,
				label: blocks.getListLabel(list),
				insideBlock: list.parent ? { list: list.parent.key, block: list.parent.row } : null,
				blocks: blocks.getRows(list).map((row) => {
					const info = blocks.rowInfo.value[`${list.key}:${row}`];
					return { block: row, type: info?.collection ?? null, label: info?.label ?? null };
				}),
				addableTypes: blocks.getCreatableCollections(list).map((collection) => ({
					type: collection,
					name: blocks.getTypeInfo(collection)?.name ?? collection,
					fields: valueFields(list, collection).map((field) => ({
						field: field.field,
						type: field.type,
						required: isRequired(field),
						...(field.meta?.options?.choices ? { choices: field.meta.options.choices } : {}),
					})),
				})),
			}));
		},
	});

	defineTool({
		name: 'edit-page-blocks',
		displayName: 'Edit page blocks',
		description:
			"Change a block's fields, or add, move, duplicate or remove a block, on the page open in the visual editor. Changes are saved to the page's draft (not the published page) and show on the site right away. Use read-page-blocks first for list keys, block ids, types and fields. `update` sets the given fields of an existing block and leaves the rest. `position` is the block's 0-based place in the list after the change (0 = first; leave it out to add at the end). For `add`, `values` sets the new block's fields; lists inside a block (like buttons) are separate lists you add to once the block is on the page.",
		inputSchema: z.object({
			action: z.enum(['update', 'add', 'move', 'duplicate', 'remove']),
			list: z.string().describe('The list key from read-page-blocks'),
			block: z.string().optional().describe('The block id, for update, move, duplicate and remove'),
			type: z.string().optional().describe('The block type to add'),
			position: z.number().int().min(0).optional(),
			values: z.record(z.string(), z.unknown()).optional().describe('Field values, for add and update'),
		}),
		execute: async ({ action, list: key, block, type, position, values }) => {
			const list = blocks.lists.value.find((candidate) => candidate.key === key);
			if (!list) return { error: `No list "${key}" on the page. Call read-page-blocks for the current lists.` };

			if (action === 'add') {
				if (!type || !blocks.getCreatableCollections(list).includes(type)) {
					return {
						error: `"${type}" can't be added to this list. Addable types: ${blocks.getCreatableCollections(list).join(', ')}`,
					};
				}

				const fields = valueFields(list, type);
				const known = new Set(fields.map((field) => field.field));
				const given = Object.fromEntries(Object.entries(values ?? {}).filter(([field]) => known.has(field)));
				const edits = { ...blocks.getStarterValues(type), ...given };

				const missing = fields
					.filter((field) => isRequired(field) && edits[field.field] == null)
					.map((field) => field.field);

				if (missing.length > 0) return { error: `Required fields missing: ${missing.join(', ')}` };

				const rows = blocks.getRows(list);
				const index = Math.min(position ?? rows.length, rows.length);
				// Your view stays put; the assistant says what it changed
				const ok = await blocks.insert(list, type, edits, index, { select: false });
				const ignored = Object.keys(values ?? {}).filter((field) => !known.has(field));

				return ok
					? {
							result: `Added a ${blocks.getTypeInfo(type)?.name ?? type} block at position ${index}.`,
							...(ignored.length > 0 ? { ignoredFields: ignored } : {}),
						}
					: { error: 'The block could not be saved.' };
			}

			if (!block || !blocks.getRows(list).includes(block)) return { error: `No block "${block}" in list "${key}".` };

			if (action === 'update') {
				const type = blocks.rowInfo.value[`${list.key}:${block}`]?.collection;
				if (!type) return { error: 'The block is still loading. Try again.' };

				const fields = valueFields(list, type);
				const known = new Set(fields.map((field) => field.field));
				const edits = Object.fromEntries(Object.entries(values ?? {}).filter(([field]) => known.has(field)));
				const ignored = Object.keys(values ?? {}).filter((field) => !known.has(field));

				if (Object.keys(edits).length === 0) {
					return { error: `No fields to change. Fields this block takes: ${[...known].join(', ')}` };
				}

				const cleared = fields.filter(
					(field) => isRequired(field) && field.field in edits && edits[field.field] == null,
				);

				if (cleared.length > 0)
					return { error: `Required fields can't be empty: ${cleared.map((field) => field.field).join(', ')}` };

				return (await blocks.updateRow(list, block, edits))
					? { result: 'Updated the block in the draft.', ...(ignored.length > 0 ? { ignoredFields: ignored } : {}) }
					: { error: 'The block could not be saved.' };
			}

			if (action === 'move') {
				const rows = blocks.getRows(list).filter((row) => row !== block);
				rows.splice(Math.min(position ?? rows.length, rows.length), 0, block);
				return (await reorder(list, rows)) ? { result: 'Moved the block.' } : { error: 'The move could not be saved.' };
			}

			if (action === 'duplicate') {
				await blocks.duplicate(list, block, { select: false });
				return { result: 'Duplicated the block; the copy is right after it.' };
			}

			return (await blocks.remove(list, block))
				? { result: 'Removed the block from the draft.' }
				: { error: 'The block could not be removed.' };
		},
	});

	/** Fields a new block's values can set: plain values, not its id, its place in the list, or lists inside it */
	function valueFields(list: ListData, collection: string): Field[] {
		const setByInsert = new Set(blocks.getInsertFields(list));
		const lists = new Set(blocks.getListFields(collection));
		const all = blocks.getJsonType(collection)?.fields ?? fieldsStore.getFieldsForCollection(collection);

		return all.filter(
			(field) =>
				VALUE_TYPES.has(field.type) &&
				!field.schema?.is_primary_key &&
				!field.meta?.hidden &&
				!field.meta?.readonly &&
				!setByInsert.has(field.field) &&
				!lists.has(field.field),
		);
	}

	function isRequired(field: Field) {
		if (field.schema?.default_value != null || field.meta?.special?.some((special) => AUTO_SPECIALS.has(special))) {
			return false;
		}

		return Boolean(field.meta?.required || (field.schema && field.schema.is_nullable === false));
	}
}
