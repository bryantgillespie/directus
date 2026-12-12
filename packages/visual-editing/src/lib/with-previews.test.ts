import { describe, expect, it } from 'vitest';
import { withPreviews } from './with-previews.ts';

describe('withPreviews', () => {
	it('merges item previews by collection and id without changing the data', () => {
		const button = { id: 1, label: 'Old' };
		const hero = { id: 1, headline: 'Old', button_group: { id: 2, buttons: [button] } };
		const page = { id: 1, title: 'Home', blocks: [{ id: 42, collection: 'block_hero', item: hero }] };

		const result = withPreviews(page, {
			'pages:1': { title: 'New title' },
			'block_hero:1': { headline: 'New', command: 'npx directus' },
			'block_button:1': { label: 'Start' },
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
		expect(result.blocks[0]!.item.button_group).not.toBe(hero.button_group);
	});

	it("keeps a many-to-any item to its own collection's previews", () => {
		const page = { blocks: [{ id: 9, collection: 'block_cta', item: { id: 1, headline: 'CTA' } }] };
		expect(withPreviews(page, { 'block_hero:1': { headline: 'Hero' } })).toBe(page);
	});

	it('only takes fields an item of unknown collection already has', () => {
		const page = { cards: [{ id: 1, title: 'Card' }] };
		expect(withPreviews(page, { 'block_hero:1': { headline: 'Hero' } })).toBe(page);

		expect(withPreviews(page, { 'block_card:1': { title: 'New', hidden: true } }).cards[0]).toEqual({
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
				'blocks.a.tiers.t.highlighted': false,
				'blocks.a.tiers.t.buttons.b.label': 'Buy',
				'blocks.missing.headline': 'Ignored',
			},
		});

		expect(result.blocks[0]!.tiers![0]).toEqual({ id: 't', highlighted: false, buttons: [{ id: 'b', label: 'Buy' }] });
		expect(result.blocks[1]).toBe(page.blocks[1]);
		expect(page.blocks[0]!.tiers![0]!.highlighted).toBe(true);
	});

	it('returns the same data when there is nothing to show', () => {
		const page = { id: 1, title: 'Home' };
		expect(withPreviews(page, {})).toBe(page);
		expect(withPreviews(null, { 'pages:1': { title: 'x' } })).toBeNull();
	});
});
