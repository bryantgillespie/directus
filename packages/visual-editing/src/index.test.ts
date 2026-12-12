import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apply, disable, remove, setAttr } from './index.ts';
import { DirectusFrame } from './lib/directus-frame.ts';
import { EditableStore } from './lib/editable-store.ts';
import { ListStore } from './lib/list-store.ts';
import { PageManager } from './lib/page-manager.ts';
import type { EditConfig } from './lib/types/index.ts';

vi.mock('@reach/observe-rect', () => ({
	default: vi.fn(() => ({ observe: vi.fn(), unobserve: vi.fn() })),
}));

vi.mock('./lib/directus-frame.ts', () => ({
	DirectusFrame: Object.assign(vi.fn(), { disconnect: vi.fn() }),
}));

vi.mock('./lib/page-manager.ts', () => ({
	PageManager: { onNavigation: vi.fn(), stop: vi.fn() },
}));

function createEditableElement(config: EditConfig = { collection: 'articles', item: 1 }) {
	const el = document.createElement('div');
	el.dataset['directus'] = setAttr(config);
	document.body.appendChild(el);
	return el;
}

function setupFrame(overrides?: { connect?: boolean; confirm?: boolean; permittedKeys?: string[] }) {
	vi.mocked(DirectusFrame).mockImplementation(function (this: any) {
		Object.assign(this, {
			connect: vi.fn().mockReturnValue(overrides?.connect ?? true),
			receiveConfirm: vi.fn().mockResolvedValue(overrides?.confirm ?? true),
			send: vi.fn().mockImplementation((action: string, data?: any) => {
				if (action === 'checkFieldAccess' && Array.isArray(data)) {
					const keys = overrides?.permittedKeys ?? data.map((i: any) => i.key);
					EditableStore.activateItems(keys);
				}
			}),
			isAiEnabled: vi.fn().mockReturnValue(false),
			isBlocksEnabled: vi.fn().mockReturnValue(true),
			getTheme: vi.fn().mockReturnValue(null),
			getMessages: vi.fn().mockReturnValue(null),
		});

		return this;
	});
}

beforeEach(() => {
	document.body.innerHTML = '';
	document.head.innerHTML = '';
	vi.clearAllMocks();
	setupFrame();

	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
		width: 100,
		height: 50,
		top: 10,
		left: 10,
		right: 110,
		bottom: 60,
		x: 10,
		y: 10,
		toJSON: () => ({}),
	} as DOMRect);
});

afterEach(() => {
	remove();
	vi.restoreAllMocks();
});

describe('apply()', () => {
	it('updates fields and lists when a router reuses the page elements', async () => {
		vi.useFakeTimers();

		try {
			const element = createEditableElement();
			element.dataset['directusList'] = 'collection:pages;item:1;field:blocks';
			await apply({ directusUrl: 'https://directus.example.com' });
			const old = EditableStore.getItem(element)!;

			element.dataset['directus'] = 'collection:articles;item:2';
			element.dataset['directusList'] = 'collection:pages;item:2;field:blocks';
			await vi.advanceTimersByTimeAsync(100);

			expect(EditableStore.getItemByKey(old.key)).toBeUndefined();
			expect(EditableStore.getItem(element)?.editConfig.item).toBe('2');
			expect(ListStore.getItem(element)?.config.item).toBe('2');

			delete element.dataset['directus'];
			delete element.dataset['directusList'];
			await vi.advanceTimersByTimeAsync(100);
			expect(EditableStore.getItem(element)).toBeUndefined();
			expect(ListStore.getItems()).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('registers a cached list again when the same node returns', async () => {
		vi.useFakeTimers();

		try {
			const list = document.createElement('main');
			list.dataset['directusList'] = 'collection:pages;item:1;field:blocks';
			document.body.append(list);
			await apply({ directusUrl: 'https://directus.example.com' });
			list.remove();
			await vi.advanceTimersByTimeAsync(100);
			expect(ListStore.getItems()).toHaveLength(0);
			document.body.append(list);
			await vi.advanceTimersByTimeAsync(100);
			expect(ListStore.getItems()).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('hands the site complete previews once per item, including fields without elements', async () => {
		const onPreview = vi.fn();
		const el = createEditableElement({ collection: 'articles', item: 1, fields: 'title' });
		el.textContent = 'Original';
		createEditableElement({ collection: 'articles', item: 1, fields: 'title' });
		await apply({ directusUrl: 'https://directus.example.com', onPreview });

		const data = { collection: 'articles', item: 1, changes: { title: 'New', visible: false, image: null } };
		EditableStore.preview(data);
		expect(el.textContent).toBe('Original');
		expect(onPreview).toHaveBeenCalledExactlyOnceWith({ 'articles:1': { changes: data.changes } });

		EditableStore.clearPreview('articles', '1');
		expect(onPreview).toHaveBeenLastCalledWith({});
	});

	it('keeps JSON paths intact and clears only outstanding previews on URL changes', async () => {
		const onPreview = vi.fn();
		await apply({ directusUrl: 'https://directus.example.com', onPreview });
		const navigate = vi.mocked(PageManager.onNavigation).mock.calls[0]![0];
		const data = { collection: 'pages_json', item: 'p', changes: { 'blocks.row.buttons.b.label': 'Go' } };
		EditableStore.preview(data);
		navigate({ url: window.location.href, title: 'Edited title' });
		expect(onPreview).toHaveBeenCalledExactlyOnceWith({ 'pages_json:p': { changes: data.changes } });

		EditableStore.preview({ ...data, item: 'other' });

		expect(onPreview).toHaveBeenLastCalledWith({
			'pages_json:p': { changes: data.changes },
			'pages_json:other': { changes: data.changes },
		});

		EditableStore.preview({ ...data, item: 'other', changes: {} });
		expect(onPreview).toHaveBeenLastCalledWith({ 'pages_json:p': { changes: data.changes } });
		onPreview.mockClear();
		navigate({ url: 'https://example.com/next', title: 'Next' });
		expect(onPreview).toHaveBeenCalledExactlyOnceWith({});
	});

	it('limits scoped previews to matching items and clears them on removal', async () => {
		const onPreview = vi.fn();
		const elements = createEditableElement();
		const handle = await apply({ directusUrl: 'https://directus.example.com', elements, onPreview });
		const data = { collection: 'articles', item: 1, changes: { title: 'New' } };
		EditableStore.preview({ ...data, item: 2 });
		EditableStore.preview(data);
		handle?.remove();
		EditableStore.preview(data);
		expect(onPreview.mock.calls).toEqual([[{ 'articles:1': { changes: data.changes } }], [{}]]);
	});

	it('returns undefined when connect() returns false', async () => {
		setupFrame({ connect: false });
		expect(await apply({ directusUrl: 'https://directus.example.com' })).toBeUndefined();
	});

	it('returns undefined when receiveConfirm() resolves false', async () => {
		setupFrame({ confirm: false });
		expect(await apply({ directusUrl: 'https://directus.example.com' })).toBeUndefined();
	});

	it('injects style into document.head', async () => {
		await apply({ directusUrl: 'https://directus.example.com' });
		expect(document.head.querySelector('#directus-visual-editing-style')).toBeInstanceOf(HTMLStyleElement);
	});

	it('applies customClass only to the specified element overlay', async () => {
		const el1 = createEditableElement({ collection: 'articles', item: 1 });
		createEditableElement({ collection: 'pages', item: 2 });

		await apply({ directusUrl: 'https://directus.example.com', elements: el1, customClass: 'my-class' });

		expect(document.querySelectorAll('.my-class').length).toBe(1);
		expect(document.querySelector('.directus-visual-editing-overlay.my-class')).toBeInstanceOf(HTMLElement);
	});

	describe('returned object', () => {
		it('contains a remove/enable/disable functions', async () => {
			createEditableElement();
			const result = await apply({ directusUrl: 'https://directus.example.com' });

			expect(typeof result?.remove).toBe('function');
			expect(typeof result?.enable).toBe('function');
			expect(typeof result?.disable).toBe('function');
		});

		describe('remove()', () => {
			it('removes scoped elements, leaving others intact', async () => {
				const el1 = createEditableElement({ collection: 'a', item: 1 });
				const el2 = createEditableElement({ collection: 'b', item: 2 });

				const result1 = await apply({ directusUrl: 'https://directus.example.com', elements: el1 });
				await apply({ directusUrl: 'https://directus.example.com', elements: el2 });

				result1?.remove();

				expect(document.querySelectorAll('.directus-visual-editing-overlay').length).toBe(1);
				expect(EditableStore.getItem(el1)).toBeUndefined();
				expect(EditableStore.getItem(el2)).toBeDefined();
			});
		});

		describe('disable() / enable()', () => {
			it('disable() hides overlay rect, enable() restores it', async () => {
				createEditableElement();
				const result = await apply({ directusUrl: 'https://directus.example.com' });
				const rect = document.querySelector('.directus-visual-editing-rect') as HTMLElement;

				result?.disable();
				expect(rect.style.display).toBe('none');

				result?.enable();
				expect(rect.style.display).toBe('');
			});
		});
	});
});

describe('remove()', () => {
	it('ignores confirmation of an apply removed while connecting', async () => {
		const pending = apply({ directusUrl: 'https://directus.example.com' });
		remove();
		expect(await pending).toBeUndefined();
	});

	it('cancels a pending DOM sync before it can register fields again', async () => {
		vi.useFakeTimers();

		try {
			await apply({ directusUrl: 'https://directus.example.com' });
			const element = createEditableElement();
			await vi.advanceTimersByTimeAsync(10);
			remove();
			await vi.advanceTimersByTimeAsync(100);
			expect(EditableStore.getItem(element)).toBeUndefined();
		} finally {
			vi.useRealTimers();
		}
	});

	it('removes all editable elements and their overlays', async () => {
		createEditableElement({ collection: 'articles', item: 1 });
		createEditableElement({ collection: 'pages', item: 2 });
		await apply({ directusUrl: 'https://directus.example.com' });

		remove();

		expect(document.querySelectorAll('.directus-visual-editing-overlay').length).toBe(0);
	});
});

describe('block clicks while disabled', () => {
	function clickLinkInRow() {
		document.body.innerHTML =
			'<main data-directus-list="collection:pages;item:1;field:blocks"><section data-directus-row="row1"><a id="link" href="/pricing">Pricing</a></section></main>';
	}

	function click() {
		const event = new MouseEvent('click', { bubbles: true, cancelable: true });
		document.getElementById('link')!.dispatchEvent(event);
		return event.defaultPrevented;
	}

	function selections() {
		const frame = vi.mocked(DirectusFrame).mock.instances[0] as unknown as { send: ReturnType<typeof vi.fn> };
		return frame.send.mock.calls.filter(([action]) => action === 'selectRow').length;
	}

	it("the handle's disable() lets links work and selects nothing, enable() restores selection", async () => {
		clickLinkInRow();
		const handle = await apply({ directusUrl: 'https://directus.example.com' });

		expect(click()).toBe(true);
		expect(selections()).toBe(1);

		handle?.disable();
		expect(click()).toBe(false);
		expect(selections()).toBe(1);

		handle?.enable();
		expect(click()).toBe(true);
		expect(selections()).toBe(2);
	});

	it('releases the drag keyboard listener when disabled during a grip press', async () => {
		clickLinkInRow();
		const handle = await apply({ directusUrl: 'https://directus.example.com' });
		click();
		const grip = document.querySelector<HTMLElement>('.directus-visual-editing-block-grip')!;
		grip.setPointerCapture = vi.fn();
		const add = vi.spyOn(document, 'addEventListener');
		const removeListener = vi.spyOn(document, 'removeEventListener');
		grip.dispatchEvent(new PointerEvent('pointerdown', { button: 0 }));
		const listener = add.mock.calls.find(([type]) => type === 'keydown')![1];

		handle!.disable();
		expect(removeListener).toHaveBeenCalledWith('keydown', listener);
	});

	it('the exported disable() does the same', async () => {
		clickLinkInRow();
		await apply({ directusUrl: 'https://directus.example.com' });

		const { enable } = disable();
		expect(click()).toBe(false);
		expect(selections()).toBe(0);

		enable();
		expect(click()).toBe(true);
		expect(selections()).toBe(1);
	});

	it('a nested disable() leaves blocks paused until the outer one is restored', async () => {
		clickLinkInRow();
		await apply({ directusUrl: 'https://directus.example.com' });

		const outer = disable();
		const inner = disable();

		inner.enable();
		expect(click()).toBe(false);

		outer.enable();
		expect(click()).toBe(true);
	});

	it("a disable() from before remove() can't resume the editor set up after it", async () => {
		clickLinkInRow();
		await apply({ directusUrl: 'https://directus.example.com' });
		const stale = disable();

		remove();
		clickLinkInRow();
		await apply({ directusUrl: 'https://directus.example.com' });
		disable();

		stale.enable();
		expect(click()).toBe(false);
	});
});

describe('disable()', () => {
	it('cannot restart tracking for a removed field', async () => {
		const element = createEditableElement();
		await apply({ directusUrl: 'https://directus.example.com' });
		const observer = EditableStore.getItem(element)!.rectObserver!;
		const handle = disable();
		remove();
		vi.mocked(observer.observe).mockClear();
		handle.enable();
		expect(observer.observe).not.toHaveBeenCalled();
	});

	it('hides all overlays and returns enable()', async () => {
		createEditableElement();
		await apply({ directusUrl: 'https://directus.example.com' });
		const rect = document.querySelector('.directus-visual-editing-rect') as HTMLElement;

		const { enable } = disable();
		expect(rect.style.display).toBe('none');

		enable();
		expect(rect.style.display).toBe('');
	});
});

describe('setAttr()', () => {
	it('serializes collection and item', () => {
		expect(setAttr({ collection: 'articles', item: 123 })).toBe('collection:articles;item:123');
	});

	it('serializes fields array', () => {
		expect(setAttr({ collection: 'articles', item: 1, fields: ['title', 'body'] })).toBe(
			'collection:articles;item:1;fields:title,body',
		);
	});
});
