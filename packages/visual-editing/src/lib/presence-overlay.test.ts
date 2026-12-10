import { afterEach, describe, expect, it } from 'vitest';
import { EditableList } from './editable-list.ts';
import { ListStore } from './list-store.ts';
import { PresenceOverlay } from './presence-overlay.ts';
import type { PresenceMessage } from './types/index.ts';

const avatar = { image: null, initial: 'A', background: '#fff', foreground: '#000', font: '' };

const message: PresenceMessage = {
	scale: 1,
	blocks: { page: { a: [{ name: 'Ada', color: 'red', field: null, fieldName: null, avatar }] } },
};

describe('PresenceOverlay', () => {
	afterEach(() => {
		PresenceOverlay.stop();
		ListStore.removeItems();
		document.body.innerHTML = '';
	});

	function setup() {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section id="a" data-directus-row="a"></section>
			</div>
		`;

		ListStore.addItem(new EditableList(document.getElementById('page')!, 'page'));
	}

	function frame() {
		return document.querySelector('.directus-visual-editing-presence-frame');
	}

	it("keeps what's drawn when nothing changed, e.g. a re-render elsewhere on the page", () => {
		setup();
		PresenceOverlay.set(message);
		const drawn = frame();
		expect(drawn).not.toBeNull();

		PresenceOverlay.render();
		PresenceOverlay.set(JSON.parse(JSON.stringify(message)));

		expect(frame()).toBe(drawn);
	});

	it('redraws when the block is re-mounted or presence changes', () => {
		setup();
		PresenceOverlay.set(message);
		const drawn = frame();

		const page = document.getElementById('page')!;
		page.replaceChildren(document.getElementById('a')!.cloneNode());
		PresenceOverlay.render();
		const remounted = frame();
		expect(remounted).not.toBe(drawn);

		PresenceOverlay.set({ ...message, blocks: {} });
		expect(frame()).toBeNull();
	});
});
