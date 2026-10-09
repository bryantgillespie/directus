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

	it('fails when a rendered row would be skipped', () => {
		expect(matchDraftRows([null, 'a'], ['a', 'n1'], created)).toBeNull();
	});

	it('fails when real rows are out of order', () => {
		expect(matchDraftRows(['b', 'a', null], ['a', 'b', 'n1'], created)).toBeNull();
	});

	it('fails on a row the editor does not know', () => {
		expect(matchDraftRows(['x', null], ['a', 'n1'], created)).toBeNull();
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

	it('removes stamps when the editor stops sending them', () => {
		setup();
		DraftRows.set({ page: { order: ['a', 'n1'], created: { n1: { collection: 'block_pricing', item: 'p1' } } } });
		DraftRows.stamp();

		DraftRows.set({});

		expect(DraftRows.stamp()).toBe(true);
		expect(document.getElementById('new')!.dataset['directusDraftRow']).toBeUndefined();
	});
});
