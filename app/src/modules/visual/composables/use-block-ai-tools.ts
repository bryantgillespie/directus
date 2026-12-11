import type { Field } from '@directus/types';
import type { ListData } from '@directus/visual-editing/types';
import { z } from 'zod';
import type { useBlockLists } from './use-block-lists';
import { defineTool } from '@/ai/composables/define-tool';
import { useFieldsStore } from '@/stores/fields';

const VALUE_TYPES = new Set(['string', 'text', 'integer', 'bigInteger', 'float', 'decimal', 'boolean']);
const AUTO_SPECIALS = new Set(['uuid', 'date-created', 'user-created', 'date-updated', 'user-updated']);

/**
 * Lets the AI assistant read and change the blocks of the page open on the site: add a block of any type the
 * list allows, move, duplicate or remove one. Changes go through the same saves as the editor's own controls,
 * so they land in the page's draft and show on the site right away.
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
			'Read the blocks of the page open in the visual editor: each list of blocks (the page itself, and lists inside blocks such as buttons), the blocks in it in page order, and the block types that can be added with the fields each type takes. Call this before edit-page-blocks.',
		inputSchema: z.object({}),
		execute: () =>
			blocks.lists.value.map((list) => ({
				list: list.key,
				label: blocks.getListLabel(list),
				insideBlock: list.parent ? { list: list.parent.key, block: list.parent.row } : null,
				blocks: list.rows.map((row) => {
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
			})),
	});

	defineTool({
		name: 'edit-page-blocks',
		displayName: 'Edit page blocks',
		description:
			"Add, move, duplicate or remove a block on the page open in the visual editor. Changes are saved to the page's draft (not the published page) and show on the site right away. Use read-page-blocks first for list keys, block ids, types and fields. `position` is the block's 0-based place in the list after the change (0 = first; leave it out to add at the end). For `add`, `values` sets the new block's fields; lists inside a block (like buttons) are separate lists you add to once the block is on the page. To change the fields of an existing block, use the items tool or the form tools instead.",
		inputSchema: z.object({
			action: z.enum(['add', 'move', 'duplicate', 'remove']),
			list: z.string().describe('The list key from read-page-blocks'),
			block: z.string().optional().describe('The block id, for move, duplicate and remove'),
			type: z.string().optional().describe('The block type to add'),
			position: z.number().int().min(0).optional(),
			values: z.record(z.string(), z.unknown()).optional().describe('Field values for the new block'),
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

				const index = Math.min(position ?? list.rows.length, list.rows.length);
				const ok = await blocks.insert(list, type, edits, index);
				const ignored = Object.keys(values ?? {}).filter((field) => !known.has(field));

				return ok
					? {
							result: `Added a ${blocks.getTypeInfo(type)?.name ?? type} block at position ${index}.`,
							...(ignored.length > 0 ? { ignoredFields: ignored } : {}),
						}
					: { error: 'The block could not be saved.' };
			}

			if (!block || !list.rows.includes(block)) return { error: `No block "${block}" in list "${key}".` };

			if (action === 'move') {
				const rows = list.rows.filter((row) => row !== block);
				rows.splice(Math.min(position ?? rows.length, rows.length), 0, block);
				return (await reorder(list, rows)) ? { result: 'Moved the block.' } : { error: 'The move could not be saved.' };
			}

			if (action === 'duplicate') {
				await blocks.duplicate(list, block);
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
