import { beforeEach, describe, expect, test, vi } from 'vitest';
import { useBlockAiTools } from './use-block-ai-tools';

const tools = new Map<string, { execute: (input: any) => any }>();

vi.mock('@/ai/composables/define-tool', () => ({
	defineTool: (tool: { name: string; execute: (input: any) => any }) => tools.set(tool.name, tool),
}));

const heroFields = [
	{ field: 'id', type: 'uuid', schema: { is_primary_key: true }, meta: {} },
	{ field: 'headline', type: 'string', schema: { is_nullable: false }, meta: { required: true } },
	{ field: 'eyebrow', type: 'string', schema: { is_nullable: true }, meta: {} },
];

vi.mock('@/stores/fields', () => ({
	useFieldsStore: () => ({ getFieldsForCollection: () => heroFields }),
}));

const list = { key: 'pages:1:blocks', collection: 'pages', item: '1', field: 'blocks', rows: ['row-1'], parent: null };

function setup() {
	const blocks = {
		lists: { value: [list] },
		// A block created in the draft that the site couldn't place yet
		getRows: () => ['row-1', 'draft-row'],
		rowInfo: {
			value: {
				'pages:1:blocks:row-1': { collection: 'block_hero', item: 'a', label: 'Hello' },
				'pages:1:blocks:draft-row': { collection: 'block_hero', item: 'b', label: 'Draft only' },
			},
		},
		getListLabel: () => 'Blocks',
		getCreatableCollections: () => ['block_hero'],
		getTypeInfo: () => ({ name: 'Hero' }),
		getInsertFields: () => [],
		getListFields: () => [],
		getJsonType: () => null,
		readRow: vi.fn(async () => ({ id: 'b', headline: 'Draft only', eyebrow: 'Eyebrow', secret: 'x' })),
		updateRow: vi.fn(async () => true),
		insert: vi.fn(async () => true),
		duplicate: vi.fn(async () => {}),
		getStarterValues: () => ({}),
	};

	useBlockAiTools({ blocks: blocks as any, reorder: vi.fn() });
	return blocks;
}

beforeEach(() => tools.clear());

describe('read-page-blocks', () => {
	test('lists blocks that only exist in the draft', async () => {
		setup();
		const [page] = await tools.get('read-page-blocks')!.execute({});
		expect(page.blocks.map((block: any) => block.block)).toEqual(['row-1', 'draft-row']);
	});

	test("reads one block's draft values, limited to the fields it takes", async () => {
		const blocks = setup();
		const result = await tools.get('read-page-blocks')!.execute({ list: list.key, block: 'draft-row' });

		expect(blocks.readRow).toHaveBeenCalledWith(list, 'draft-row');

		expect(result).toEqual({
			block: 'draft-row',
			type: 'block_hero',
			values: { headline: 'Draft only', eyebrow: 'Eyebrow' },
		});
	});
});

describe('edit-page-blocks update', () => {
	test('saves only the fields the block takes, through the editor', async () => {
		const blocks = setup();

		const result = await tools
			.get('edit-page-blocks')!
			.execute({ action: 'update', list: list.key, block: 'draft-row', values: { headline: 'New', id: 'z' } });

		expect(blocks.updateRow).toHaveBeenCalledWith(list, 'draft-row', { headline: 'New' });
		expect(result).toEqual({ result: 'Updated the block in the draft.', ignoredFields: ['id'] });
	});

	test("refuses to empty a required field or touch a block that isn't there", async () => {
		const blocks = setup();
		const edit = tools.get('edit-page-blocks')!;

		expect(
			await edit.execute({ action: 'update', list: list.key, block: 'row-1', values: { headline: null } }),
		).toEqual({
			error: "Required fields can't be empty: headline",
		});

		expect(await edit.execute({ action: 'update', list: list.key, block: 'gone', values: { headline: 'x' } })).toEqual({
			error: `No block "gone" in list "${list.key}".`,
		});

		expect(blocks.updateRow).not.toHaveBeenCalled();
	});
});

describe('edit-page-blocks add and duplicate', () => {
	test("leave the editor's selection and scroll alone", async () => {
		const blocks = setup();
		const edit = tools.get('edit-page-blocks')!;

		await edit.execute({ action: 'add', list: list.key, type: 'block_hero', values: { headline: 'New' } });
		await edit.execute({ action: 'duplicate', list: list.key, block: 'row-1' });

		expect(blocks.insert).toHaveBeenCalledWith(list, 'block_hero', { headline: 'New' }, 2, { select: false });
		expect(blocks.duplicate).toHaveBeenCalledWith(list, 'row-1', { select: false });
	});
});
