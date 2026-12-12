import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import BlockFields from './block-fields.vue';
import { i18n } from '@/lang';
import { useFieldsStore } from '@/stores/fields';

let remoteSave: () => Promise<void>;

vi.mock('@/composables/use-collab', () => ({
	useCollab: (...args: any[]) => {
		remoteSave = args[5];
		return {
			collabContext: undefined,
			discard: vi.fn(),
			users: ref([]),
			collabCollision: ref(undefined),
			update: vi.fn(),
			clearCollidingChanges: vi.fn(),
		};
	},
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

	it('waits for the refreshed draft before reloading the panel and keeps local typing', async () => {
		const read = vi.fn().mockResolvedValue({ id: 1, headline: 'Hello' });
		const wrapper = mountFields(read);
		await wrapper.setProps({ scope: 'v1', versionKey: 'draft' });
		await flushPromises();
		read.mockClear();
		const form = wrapper.findComponent(VFormStub);
		form.vm.$emit('update:modelValue', { headline: 'Still typing' });
		await remoteSave();
		await remoteSave();
		expect(read).not.toHaveBeenCalled();

		read.mockResolvedValue({ id: 1, headline: 'Hello', title: 'Updated' });
		await wrapper.setProps({ savedItem: { collection: 'block_hero', item: 1, seq: 1 } });
		await flushPromises();

		expect(read).toHaveBeenCalledOnce();
		expect(form.props('initialValues')).toMatchObject({ title: 'Updated' });
		expect(form.props('modelValue')).toEqual({ headline: 'Still typing' });
	});

	it('keeps typing and reloads the other fields from the draft', async () => {
		let resolveDraft!: (item: Record<string, any>) => void;
		const draft = new Promise<Record<string, any>>((resolve) => (resolveDraft = resolve));
		const read = vi.fn().mockResolvedValueOnce({ title: 'Published' }).mockReturnValueOnce(draft);
		const wrapper = mountFields(read);
		await flushPromises();

		const form = wrapper.findComponent(VFormStub);
		form.vm.$emit('update:modelValue', { headline: 'Typing' });
		await wrapper.setProps({ versionKey: 'draft' });
		expect(form.props('loading')).toBe(false);
		form.vm.$emit('update:modelValue', { headline: 'Still typing' });
		resolveDraft({ title: 'Draft' });
		await flushPromises();

		expect(form.props('initialValues')).toEqual({ title: 'Draft' });
		expect(form.props('modelValue')).toEqual({ headline: 'Still typing' });
	});

	it('leaves the lists the outline edits out of the form', async () => {
		const pinia = createTestingPinia({ createSpy: vi.fn });

		vi.mocked(useFieldsStore(pinia).getFieldsForCollection).mockReturnValue([
			{ collection: 'block_card_group', field: 'headline' },
			{ collection: 'block_card_group', field: 'cards' },
		] as any);

		const wrapper = mount(BlockFields, {
			props: {
				collection: 'block_card_group',
				primaryKey: 1,
				title: 'Cards',
				saving: false,
				hiddenFields: ['cards'],
				read: vi.fn().mockResolvedValue({ id: 1 }),
				save: vi.fn(),
			},
			global: {
				plugins: [i18n, pinia],
				stubs: { VForm: VFormStub, VIcon: true, VNotice: true, VButton: true, ComparisonModal: true, VDialog: true },
			},
		});

		await flushPromises();

		const form = wrapper.findComponent(VFormStub);
		// Given a collection, VForm would show all of its fields
		expect(form.props('collection')).toBeNull();
		expect((form.props('fields') as { field: string }[]).map((field) => field.field)).toEqual(['headline']);
	});
});
