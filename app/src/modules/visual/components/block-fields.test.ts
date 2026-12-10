import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import BlockFields from './block-fields.vue';
import { i18n } from '@/lang';

vi.mock('@/composables/use-collab', () => ({
	useCollab: () => ({
		collabContext: undefined,
		discard: vi.fn(),
		users: ref([]),
		collabCollision: ref(undefined),
		update: vi.fn(),
		clearCollidingChanges: vi.fn(),
	}),
}));

const VFormStub = defineComponent({
	name: 'VForm',
	props: {
		initialValues: { type: Object, default: null },
		loading: { type: Boolean, default: false },
		modelValue: { type: Object, default: null },
		collection: { type: String, default: null },
		fields: { type: Array, default: undefined },
		primaryKey: { type: [String, Number], default: null },
		collabContext: { type: Object, default: undefined },
	},
	template: '<div class="v-form" />',
});

function mountFields(read: () => Promise<Record<string, any>>) {
	return mount(BlockFields, {
		props: { collection: 'block_hero', primaryKey: 1, title: 'Hero', saving: false, read, save: vi.fn() },
		global: {
			plugins: [i18n, createTestingPinia({ createSpy: vi.fn })],
			stubs: { VForm: VFormStub, VIcon: true, VNotice: true, VButton: true, ComparisonModal: true, VDialog: true },
		},
	});
}

describe('block-fields', () => {
	it('loads the block when it mounts', async () => {
		const read = vi.fn().mockResolvedValue({ id: 1, headline: 'Hello' });
		const wrapper = mountFields(read);
		await flushPromises();

		expect(read).toHaveBeenCalledOnce();
		const form = wrapper.findComponent(VFormStub);
		expect(form.props('initialValues')).toEqual({ id: 1, headline: 'Hello' });
		expect(form.props('loading')).toBe(false);
	});
});
