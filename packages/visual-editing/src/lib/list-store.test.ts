import { afterEach, describe, expect, it } from 'vitest';
import { EditableList } from './editable-list.ts';
import { ListStore } from './list-store.ts';

afterEach(() => {
	ListStore.removeItems();
	document.body.innerHTML = '';
});

function setup() {
	document.body.innerHTML = `
		<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
			<section id="block" data-directus-row="10">
				<div id="cards" data-directus-list="collection:block_pricing;item:4;field:pricing_cards">
					<article id="card" data-directus-row="a"><h3 id="title">Plan</h3></article>
				</div>
			</section>
		</div>
	`;

	const page = new EditableList(document.getElementById('page')!, 'page');
	const cards = new EditableList(document.getElementById('cards')!, 'cards');
	ListStore.addItem(page);
	ListStore.addItem(cards);

	return { page, cards, title: document.getElementById('title')! };
}

describe('ListStore.rowElementFromTarget', () => {
	it('returns the innermost row', () => {
		const { cards, title } = setup();
		expect(ListStore.rowElementFromTarget(title)).toEqual({ list: cards, row: document.getElementById('card') });
	});

	it("walks up past rows of lists the editor can't edit", () => {
		const { page, title } = setup();
		ListStore.setCapabilities({ page: { move: true, duplicate: true, remove: true } });

		expect(ListStore.rowElementFromTarget(title)).toEqual({ list: page, row: document.getElementById('block') });
	});

	it('walks up past rows whose list was never registered, e.g. an invalid marker', () => {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section id="block" data-directus-row="10">
					<div data-directus-list="collection:block_pricing">
						<article data-directus-row="a"><h3 id="title">Plan</h3></article>
					</div>
				</section>
			</div>
		`;

		const page = new EditableList(document.getElementById('page')!, 'page');
		ListStore.addItem(page);

		const hit = ListStore.rowElementFromTarget(document.getElementById('title')!);
		expect(hit).toEqual({ list: page, row: document.getElementById('block') });
	});
});

describe('ListStore.takeChangedSnapshot', () => {
	it('sends unchanged lists again once the snapshot is forgotten, e.g. after the site navigates', () => {
		setup();

		expect(ListStore.takeChangedSnapshot()).toHaveLength(2);
		expect(ListStore.takeChangedSnapshot()).toBeNull();

		ListStore.forgetSnapshot();

		expect(ListStore.takeChangedSnapshot()).toHaveLength(2);
	});
});
