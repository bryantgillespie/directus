import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import NewPageButton from './new-page-button.vue';
import api from '@/api';
import { i18n } from '@/lang';
import { useCollectionsStore } from '@/stores/collections';
import { usePermissionsStore } from '@/stores/permissions';

vi.mock('@/api', () => ({ default: { post: vi.fn() } }));
vi.mock('@/utils/unexpected-error', () => ({ unexpectedError: vi.fn() }));

it('opens a nested preview URL and retains the form after a failed create', async () => {
	const pinia = createTestingPinia({ createSpy: vi.fn });
	const meta = { preview_url: 'https://example.com/{{section.slug}}/{{slug}}' };

	useCollectionsStore(pinia).collections = [
		{ collection: 'pages', name: 'Pages', meta },
		{ collection: 'home', name: 'Home', meta: { ...meta, singleton: true } },
	] as any;

	vi.mocked(usePermissionsStore(pinia).hasPermission).mockReturnValue(true);

	const wrapper = mount(NewPageButton, {
		props: { siteUrls: ['https://example.com'] },
		global: {
			plugins: [i18n, pinia],
			stubs: {
				VMenu: { template: '<div><slot /></div>' },
				VList: { template: '<div><slot /></div>' },
				VListItem: { template: '<button><slot /></button>' },
				VListItemContent: { template: '<span><slot /></span>' },
				VListItemIcon: true,
				OverlayItem: true,
			},
		},
	});

	expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['Pages']);
	await wrapper.get('button').trigger('click');
	const edits = { section: 1, slug: 'hello' };
	vi.mocked(api.post).mockRejectedValueOnce(new Error('Save failed'));
	wrapper.getComponent({ name: 'OverlayItem' }).vm.$emit('input', edits);
	await flushPromises();

	const retry = wrapper.getComponent({ name: 'OverlayItem' });
	expect(retry.props('edits')).toEqual(edits);
	vi.mocked(api.post).mockResolvedValueOnce({ data: { data: { section: { slug: 'news' }, slug: 'hello' } } });
	retry.vm.$emit('input', edits);
	await flushPromises();
	expect(wrapper.emitted('created')).toEqual([['https://example.com/news/hello']]);
});
