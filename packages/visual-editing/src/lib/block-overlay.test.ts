import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlockOverlay } from './block-overlay.ts';
import { EditableList } from './editable-list.ts';
import { ListStore } from './list-store.ts';

describe('BlockOverlay.applyOrder', () => {
	afterEach(() => {
		ListStore.removeItems();
		document.body.innerHTML = '';
		vi.restoreAllMocks();
	});

	function setup() {
		document.body.innerHTML = `
			<div id="page" data-directus-list="collection:pages;item:1;field:blocks">
				<section id="a" data-directus-row="a"></section>
				<section id="hidden" data-directus-row="hidden"></section>
				<section id="c" data-directus-row="c"></section>
			</div>
		`;

		const boxes: Record<string, Partial<DOMRect>> = {
			a: { top: 0, bottom: 100, height: 100, left: 0, width: 500 },
			hidden: { top: 0, bottom: 0, height: 0, left: 0, width: 0 },
			c: { top: 100, bottom: 200, height: 100, left: 0, width: 500 },
		};

		for (const [id, box] of Object.entries(boxes)) {
			vi.spyOn(document.getElementById(id)!, 'getBoundingClientRect').mockReturnValue(box as DOMRect);
		}

		ListStore.addItem(new EditableList(document.getElementById('page')!, 'page'));
	}

	it('moves the rows that show and leaves hidden ones out of the math', () => {
		setup();

		BlockOverlay.applyOrder({ key: 'page', rows: ['c', 'hidden', 'a'] });

		expect(document.getElementById('c')!.style.transform).toBe('translate(0px, -100px)');
		expect(document.getElementById('a')!.style.transform).toBe('translate(0px, 100px)');
		expect(document.getElementById('hidden')!.style.transform).toBe('');
	});
});
