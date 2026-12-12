import { mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { computed, nextTick, ref, shallowRef } from 'vue';
import { type BlockRoomState, useBlockPresence } from './use-block-presence';

vi.mock('@/stores/fields', () => ({ useFieldsStore: () => ({ getField: vi.fn() }) }));
vi.mock('@/api', () => ({ default: {} }));
vi.mock('@/ai/stores/use-ai', () => ({ useAiStore: () => ({ status: 'ready' }) }));
vi.mock('@/utils/user-name', () => ({ userName: () => 'Ada' }));
vi.mock('@/views/private/components/collab/utils', () => ({ formatUserAvatar: () => ({ name: 'Ada' }) }));

test('shares the page room for JSON rows and joins draft creations only inside their draft', async () => {
	const root = { parent: null, key: 'page', collection: 'pages_json', item: 1, field: 'blocks', rows: ['a', 'ab'] };
	const scope = ref<string | null>(null);
	const state = shallowRef<BlockRoomState | null>(null);
	const sendPresence = vi.fn();
	const sendPreview = vi.fn();
	const registerField = vi.fn();

	const blocks = {
		lists: ref([root, { key: 'links', rows: ['new'] }]),
		getRows: (list: typeof root) => list.rows,
		isJsonList: (list: typeof root) => list.key === 'page',
		getJsonField: (_collection: string, _item: number, path: string) => ({
			name: 'Headline',
			meta: { hidden: path.endsWith('secret') },
		}),
		selected: ref(null),
		saving: ref(false),
		draftRows: ref({ links: { created: { new: true } } }),
		rowInfo: ref({
			'page:a': { collection: 'json:hero', item: 'a' },
			'page:ab': { collection: 'json:hero', item: 'ab' },
			'links:new': { collection: 'hero', item: 'uuid' },
		}),
	};

	let presence!: ReturnType<typeof useBlockPresence>;

	const wrapper = mount({
		setup() {
			presence = useBlockPresence({
				blocks: blocks as any,
				page: () => state.value && { root, state: state.value },
				scope: () => scope.value,
				panelItem: computed(() => null),
				sendPresence,
				sendPreview,
				refreshCanvas: vi.fn(),
			});

			return () => null;
		},
	});

	expect(presence.rooms.value).toEqual([]);
	scope.value = 'draft';
	expect(presence.rooms.value.map((room) => room.key)).toEqual(['hero:uuid']);

	state.value = {
		users: [{ connection: 'other', color: 'blue' }],
		connectionId: 'me',
		focused: { other: 'blocks.ab.headline', me: 'blocks.a.title' },
		edits: { 'blocks.ab.headline': 'Typing', 'blocks.a.secret': 'Hidden', 'blocks.a.image': { id: 1 } },
		context: { registerField },
	} as unknown as BlockRoomState;

	await nextTick();

	expect(sendPresence).toHaveBeenLastCalledWith({
		page: { ab: [expect.objectContaining({ field: 'headline', fieldName: 'Headline' })] },
	});

	expect(sendPreview).toHaveBeenLastCalledWith({
		collection: 'pages_json',
		item: 1,
		changes: { 'blocks.ab.headline': 'Typing' },
		paths: true,
	});

	presence.onInlineInput({ collection: 'pages_json', item: 1, field: 'blocks.a.title', value: 'Hello' });
	expect(registerField).toHaveBeenCalledWith('blocks.a.title');
	state.value = null;
	await nextTick();
	expect(sendPreview).toHaveBeenLastCalledWith(expect.objectContaining({ changes: {} }));
	wrapper.unmount();
});
