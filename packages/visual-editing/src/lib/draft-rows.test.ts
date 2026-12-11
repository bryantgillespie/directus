import { afterEach, describe, expect, it } from 'vitest';
import { DraftRows, matchDraftRows } from './draft-rows.ts';
import { EditableList } from './editable-list.ts';
import { ListStore } from './list-store.ts';

const created = { n1: {}, n2: {} };

describe('matchDraftRows', () => {
	it('gives empty markers the created ids in order', () => {
		expect(matchDraftRows(['a', null, 'b', null], ['a', 'n1', 'b', 'n2'], created)).toEqual([null, 'n1', null, 'n2']);
	});

	it('skips rows the site hides', () => {
		expect(matchDraftRows(['a', null], ['a', 'hidden', 'n1'], created)).toEqual([null, 'n1']);
	});

	it('fails when there are more empty markers than created rows', () => {
		expect(matchDraftRows([null, null, null], ['n1', 'n2'], created)).toBeNull();
	});

	it('refuses created rows rendered in another order than their collections', () => {
		const types = { hero: { collection: 'block_hero', item: 'h1' }, cta: { collection: 'block_cta', item: 'c1' } };

		expect(matchDraftRows([null, null], ['hero', 'cta'], types, ['block_cta', 'block_hero'])).toBeNull();
		expect(matchDraftRows([null, null], ['hero', 'cta'], types, ['block_hero', 'block_cta'])).toEqual(['hero', 'cta']);
	});

	it('fails when a rendered row would be skipped', () => {
		expect(matchDraftRows([null, 'a'], ['a', 'n1'], created)).toBeNull();
	});

	it('fails when real rows are out of order', () => {
		expect(matchDraftRows(['b', 'a', null], ['a', 'b', 'n1'], created)).toBeNull();
	});

	it('fails on a row the editor does not know', () => {
		expect(matchDraftRows(['x', null], ['a', 'n1'], created)).toBeNull();
	});

	describe('when the site hides created rows', () => {
		const typed = { n1: { collection: 'block_hero' }, n2: { collection: 'block_text' } };

		it("doesn't give a visible row the id of a hidden one before it", () => {
			expect(matchDraftRows([null], ['n1', 'n2'], typed, ['block_text'])).toEqual(['n2']);
		});

		it('fails when the rows left over share a collection', () => {
			const same = { n1: { collection: 'block_text' }, n2: { collection: 'block_text' } };
			expect(matchDraftRows([null], ['n1', 'n2'], same, ['block_text'])).toBeNull();
		});

		it("fails when the row's collection is unknown", () => {
			expect(matchDraftRows([null], ['n1', 'n2'], typed, [null])).toBeNull();
			expect(matchDraftRows([null], ['n1', 'n2'], typed)).toBeNull();
		});

		it('matches each stretch between real rows on its own', () => {
			expect(matchDraftRows([null, 'a', null], ['n1', 'a', 'n2'], typed, ['block_hero', null, 'block_text'])).toEqual([
				'n1',
				null,
				'n2',
			]);
		});
	});
});

describe('DraftRows.stamp', () => {
	afterEach(() => {
		DraftRows.clear();
		ListStore.removeItems();
		document.body.innerHTML = '';
	});

	function setup() {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section id="old" data-directus-row="a"></section>
				<section id="new" data-directus-row="">
					<h2 id="title" data-directus="collection:block_pricing;item:null;fields:headline">Plans</h2>
					<div id="cards" data-directus-list="collection:block_pricing;item:;field:pricing_cards">
						<article id="card" data-directus-row=""></article>
					</div>
				</section>
			</div>
		`;

		ListStore.addItem(new EditableList(document.getElementById('page')!, 'page'));
	}

	it('stamps the new row and the markers that belong to it, not deeper rows', () => {
		setup();
		DraftRows.set({ page: { order: ['a', 'n1'], created: { n1: { collection: 'block_pricing', item: 'p1' } } } });

		expect(DraftRows.stamp()).toBe(true);
		expect(EditableList.rowId(document.getElementById('new')!)).toBe('n1');
		expect(document.getElementById('title')!.dataset['directusDraftItem']).toBe('p1');
		expect(document.getElementById('cards')!.dataset['directusDraftItem']).toBe('p1');
		expect(document.getElementById('card')!.dataset['directusDraftRow']).toBeUndefined();
		expect(ListStore.getItemByKey('page')!.toData(() => undefined).rows).toEqual(['a', 'n1']);
	});

	it('stamps nested lists once they register with their stamped item', () => {
		setup();

		DraftRows.set({
			page: { order: ['a', 'n1'], created: { n1: { collection: 'block_pricing', item: 'p1' } } },
			cards: { order: ['c1'], created: { c1: { collection: 'block_pricing_cards', item: 'c1' } } },
		});

		DraftRows.stamp();
		ListStore.addItem(new EditableList(document.getElementById('cards')!, 'cards'));

		expect(ListStore.getItemByKey('cards')!.config.item).toBe('p1');
		expect(DraftRows.stamp()).toBe(true);
		expect(EditableList.rowId(document.getElementById('card')!)).toBe('c1');
	});

	it("leaves rows unstamped and out of the list when the order doesn't line up", () => {
		setup();
		DraftRows.set({ page: { order: ['n1', 'a'], created: { n1: { collection: 'block_pricing', item: 'p1' } } } });

		expect(DraftRows.stamp()).toBe(false);
		expect(ListStore.getItemByKey('page')!.toData(() => undefined).rows).toEqual(['a']);
	});

	it('stamps the visible row with its own id when an earlier created row is hidden', () => {
		setup();

		DraftRows.set({
			page: {
				order: ['a', 'hidden', 'n1'],
				created: {
					hidden: { collection: 'block_hero', item: 'h1' },
					n1: { collection: 'block_pricing', item: 'p1' },
				},
			},
		});

		expect(DraftRows.stamp()).toBe(true);
		expect(EditableList.rowId(document.getElementById('new')!)).toBe('n1');
		expect(document.getElementById('title')!.dataset['directusDraftItem']).toBe('p1');
	});

	it('matches a new row by its own fields when it also holds a list for an item its block links to', () => {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section id="new" data-directus-row="">
					<h1 id="headline" data-directus="collection:block_hero;item:;fields:headline">Hi</h1>
					<div id="buttons" data-directus-list="collection:block_button_group;item:;field:buttons"></div>
				</section>
			</div>
		`;

		ListStore.addItem(new EditableList(document.getElementById('page')!, 'page'));

		DraftRows.set({
			page: {
				order: ['n0', 'n1'],
				created: {
					n0: { collection: 'block_cta', item: 'c1' },
					n1: { collection: 'block_hero', item: 'h1' },
				},
			},
		});

		expect(DraftRows.stamp()).toBe(true);
		expect(EditableList.rowId(document.getElementById('new')!)).toBe('n1');
		expect(document.getElementById('headline')!.dataset['directusDraftItem']).toBe('h1');
		expect(document.getElementById('buttons')!.dataset['directusDraftItem']).toBeUndefined();
	});

	it('removes stamps when the editor stops sending them', () => {
		setup();
		DraftRows.set({ page: { order: ['a', 'n1'], created: { n1: { collection: 'block_pricing', item: 'p1' } } } });
		DraftRows.stamp();

		DraftRows.set({});

		expect(DraftRows.stamp()).toBe(true);
		expect(document.getElementById('new')!.dataset['directusDraftRow']).toBeUndefined();
	});
});
