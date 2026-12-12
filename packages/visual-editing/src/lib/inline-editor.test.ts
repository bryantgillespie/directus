import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAttr } from '../index.ts';
import { EditableElement } from './editable-element.ts';
import { EditableList } from './editable-list.ts';
import { InlineEditor, toValue } from './inline-editor.ts';
import { ListStore } from './list-store.ts';

vi.mock('@reach/observe-rect', () => ({
	default: vi.fn(() => ({ observe: vi.fn(), unobserve: vi.fn() })),
}));

vi.mock('./directus-frame.ts', () => ({
	DirectusFrame: vi.fn(function (this: {
		isAiEnabled: () => boolean;
		isBlocksEnabled: () => boolean;
		getMessages: () => null;
		getTheme: () => null;
		send: () => void;
	}) {
		this.isAiEnabled = () => false;
		this.isBlocksEnabled = () => true;
		this.getMessages = () => null;
		this.getTheme = () => null;
		this.send = vi.fn();
	}),
}));

describe('toValue', () => {
	it('drops only the whitespace the template rendered around the text', () => {
		expect(toValue('\n  Hello world  \n', '\n  Hello  \n')).toBe('Hello world');
	});

	it('keeps spaces the user typed', () => {
		expect(toValue('Hello ', 'Hello')).toBe('Hello ');
		expect(toValue(' Hello', 'Hello')).toBe(' Hello');
	});

	it('turns the non-breaking spaces browsers insert into normal ones', () => {
		expect(toValue(`Hello${String.fromCharCode(0xa0)}`, 'Hello')).toBe('Hello ');
	});

	it('keeps non-breaking spaces that were already in the text', () => {
		const nbsp = String.fromCharCode(0xa0);
		expect(toValue(`10${nbsp}km away`, `10${nbsp}km`)).toBe(`10${nbsp}km away`);
	});
});

describe('InlineEditor', () => {
	afterEach(() => {
		InlineEditor.stop();
		ListStore.removeItems();
		ListStore.setCapabilities(null);
		document.body.innerHTML = '';
	});

	function setup(text: string) {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section id="block" data-directus-row="10">
					<h2 id="title" data-directus="${setAttr({ collection: 'block_hero', item: '10', fields: ['headline'] })}"></h2>
				</section>
				<section id="other" data-directus-row="11"></section>
			</div>
		`;

		const title = document.getElementById('title')!;
		title.textContent = text;

		ListStore.addItem(new EditableList(document.getElementById('page')!, 'page'));
		ListStore.setCapabilities({ page: { move: true, duplicate: true, remove: true } });

		const item = new EditableElement(title);
		const onCommit = vi.fn();
		InlineEditor.start(onCommit);

		// Starts the edit the way a click on the selected block does
		(InlineEditor as any).editing = { item, text: title.firstChild, original: text };

		return { item, title, onCommit };
	}

	it('never commits replacement page text to the previous item', () => {
		const { title, onCommit } = setup('Hello');
		title.dataset['directus'] = 'collection:block_hero;item:11;fields:headline';
		title.textContent = 'Next page';
		InlineEditor.removeDetached();

		expect(InlineEditor.active).toBe(false);
		expect(onCommit).not.toHaveBeenCalled();
		expect(title.textContent).toBe('Next page');
	});

	it('saves the new value along with the text the edit started from', () => {
		const { title, onCommit } = setup('  Hello  ');

		title.firstChild!.nodeValue = '  Hello there  ';
		InlineEditor.commit();

		expect(onCommit).toHaveBeenCalledWith(expect.objectContaining({ value: 'Hello there', previous: 'Hello' }));
		expect(title.textContent).toBe('  Hello there  ');
	});

	it("doesn't save when the text is unchanged", () => {
		const { onCommit } = setup('Hello');

		InlineEditor.commit();

		expect(onCommit).not.toHaveBeenCalled();
	});

	it('pastes line breaks as spaces, since the field is a single line', () => {
		const { title } = setup('Hello');
		const insertText = vi.fn(() => true);
		(document as any).execCommand = insertText;

		const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
		Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'foo\r\n  bar\nbaz' } });
		(InlineEditor as any).onPaste(event);

		expect(event.defaultPrevented).toBe(true);
		expect(insertText).toHaveBeenCalledWith('insertText', false, 'foo bar baz');
		expect(title.textContent).toBe('Hello');
	});

	it("keeps a click inside the edit from reaching the document's row click listener", () => {
		const { title } = setup('Hello');
		const rowClick = vi.fn();
		document.addEventListener('click', rowClick, true);

		title.click();

		document.removeEventListener('click', rowClick, true);
		expect(rowClick).not.toHaveBeenCalled();
	});

	it('knows which block the edit is in', () => {
		setup('Hello');

		expect(InlineEditor.isEditingIn({ key: 'page', row: '10' })).toBe(true);
		expect(InlineEditor.isEditingIn({ key: 'page', row: '11' })).toBe(false);
		expect(InlineEditor.isEditingIn(null)).toBe(false);
	});
});
