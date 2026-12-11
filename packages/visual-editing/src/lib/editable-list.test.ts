import { afterEach, describe, expect, it } from 'vitest';
import { EditableList } from './editable-list.ts';

afterEach(() => {
	document.body.innerHTML = '';
});

describe('EditableList', () => {
	it('round-trips the list attribute', () => {
		const attr = EditableList.objectToListAttr({ collection: 'pages', item: '1', field: 'blocks' });

		expect(attr).toBe('collection:pages;item:1;field:blocks');
		expect(EditableList.listAttrToObject(attr)).toEqual({ collection: 'pages', item: '1', field: 'blocks' });
	});

	it('keeps values that contain a colon', () => {
		expect(EditableList.listAttrToObject('collection:pages;item:urn:1;field:blocks').item).toBe('urn:1');
	});

	it('only returns rows owned by the list, not rows of nested lists', () => {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section data-directus-row="10">
					<div id="cards" data-directus-list="collection:block_pricing;item:4;field:pricing_cards">
						<article data-directus-row="a"></article>
						<article data-directus-row="b"></article>
					</div>
				</section>
				<section data-directus-row="11"></section>
			</div>
		`;

		const page = new EditableList(document.getElementById('page')!);
		const cards = new EditableList(document.getElementById('cards')!);

		expect(page.getRows().map(EditableList.rowId)).toEqual(['10', '11']);
		expect(cards.getRows().map(EditableList.rowId)).toEqual(['a', 'b']);
	});

	it('links a nested list to its parent list and row', () => {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section data-directus-row="10">
					<div id="cards" data-directus-list="collection:block_pricing;item:4;field:pricing_cards"></div>
				</section>
			</div>
		`;

		const page = new EditableList(document.getElementById('page')!);
		const cards = new EditableList(document.getElementById('cards')!);
		const getKey = (element: HTMLElement) => (element === page.element ? page.key : undefined);

		expect(page.toData(getKey).parent).toBeNull();
		expect(cards.toData(getKey).parent).toEqual({ key: page.key, row: '10' });
	});

	it('is invalid without collection, item, and field', () => {
		document.body.innerHTML = `<div id="list" data-directus-list="collection:pages"></div>`;
		expect(new EditableList(document.getElementById('list')!).isValid()).toBe(false);
	});

	it('accepts a list with no item only inside a row with an id', () => {
		document.body.innerHTML = `
			<div data-directus-list="collection:pages;item:1;field:blocks">
				<section data-directus-row="10">
					<div id="linked" data-directus-list="collection:block_button_group;item:;field:buttons"></div>
				</section>
				<section data-directus-row="">
					<div id="unplaced" data-directus-list="collection:block_button_group;item:;field:buttons"></div>
				</section>
			</div>
			<div id="loose" data-directus-list="collection:block_button_group;item:;field:buttons"></div>
		`;

		const list = (id: string) => new EditableList(document.getElementById(id)!);

		expect(list('linked').isValid()).toBe(true);
		expect(list('unplaced').isValid()).toBe(false);
		expect(list('loose').isValid()).toBe(false);
	});
});
