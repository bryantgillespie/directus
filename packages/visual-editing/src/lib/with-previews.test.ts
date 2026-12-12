import { describe, expect, it } from 'vitest';
import { withPreviews } from './with-previews.ts';

describe('withPreviews', () => {
	it('merges previews into items where the editor placed them, without changing the data', () => {
		const button = { id: 1, label: 'Old' };
		const hero = { id: 1, headline: 'Old', button_group: { id: 2, buttons: [button] } };
		const page = { id: 1, title: 'Home', blocks: [{ id: 42, collection: 'block_hero', item: hero }] };

		const result = withPreviews(page, {
			'pages:1': { changes: { title: 'New title' } },
			'block_hero:1': { changes: { headline: 'New', command: 'npx directus' }, parent: { field: 'item', item: 42 } },
			'block_button:1': { changes: { label: 'Start' }, parent: { field: 'buttons', item: '2' } },
		});

		expect(result.title).toBe('New title');

		expect(result.blocks[0]!.item).toEqual({
			id: 1,
			headline: 'New',
			command: 'npx directus',
			button_group: { id: 2, buttons: [{ id: 1, label: 'Start' }] },
		});

		expect(page.title).toBe('Home');
		expect(hero.headline).toBe('Old');
		expect(button.label).toBe('Old');
	});

	it('keeps integer ids from different collections apart', () => {
		const page = {
			blocks: [
				{ id: 1, collection: 'block_cards', item: { id: 1, cards: [{ id: 1, title: 'Card' }] } },
				{ id: 2, collection: 'block_metrics', item: { id: 1, metrics: [{ id: 1, title: 'Metric' }] } },
			],
		};

		const result = withPreviews(page, {
			'block_card:1': { changes: { title: 'New' }, parent: { field: 'cards', item: 1 } },
		});

		expect(result.blocks[0]!.item.cards![0]!.title).toBe('New');
		expect(result.blocks[1]).toBe(page.blocks[1]);
		expect(withPreviews(page, { 'block_cta:1': { changes: { headline: 'CTA' } } })).toBe(page);
	});

	it('only takes fields an item without a known place already has', () => {
		const page = { id: 1, title: 'Home' };

		expect(withPreviews(page, { 'pages:1': { changes: { title: 'New', hidden: true } } })).toEqual({
			id: 1,
			title: 'New',
		});
	});

	it('steps through JSON paths by row id', () => {
		const page = {
			id: 'p',
			blocks: [
				{ id: 'a', type: 'pricing', tiers: [{ id: 't', highlighted: true, buttons: [{ id: 'b', label: 'Old' }] }] },
				{ id: 'c', type: 'cta', headline: 'Stays' },
			],
		};

		const result = withPreviews(page, {
			'pages_json:p': {
				changes: {
					'blocks.a.tiers.t.highlighted': false,
					'blocks.a.tiers.t.buttons.b.label': 'Buy',
					'blocks.missing.headline': 'Ignored',
				},
			},
		});

		expect(result.blocks[0]!.tiers![0]).toEqual({ id: 't', highlighted: false, buttons: [{ id: 'b', label: 'Buy' }] });
		expect(result.blocks[1]).toBe(page.blocks[1]);
		expect(page.blocks[0]!.tiers![0]!.highlighted).toBe(true);
	});

	it('returns the same data when there is nothing to show', () => {
		const page = { id: 1, title: 'Home' };
		expect(withPreviews(page, {})).toBe(page);
		expect(withPreviews(null, { 'pages:1': { changes: { title: 'x' } } })).toBeNull();
	});
});
