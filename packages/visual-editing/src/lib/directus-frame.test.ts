import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlockOverlay } from './block-overlay.ts';
import { DirectusFrame } from './directus-frame.ts';
import type { EditableElement } from './editable-element.ts';
import { EditableStore } from './editable-store.ts';
import { InlineEditor } from './inline-editor.ts';

vi.mock('./editable-store.ts', () => ({
	EditableStore: {
		getItem: vi.fn(),
		getItemByKey: vi.fn(),
		getItemByEditConfig: vi.fn(),
		getHoveredItems: vi.fn(),
		addItem: vi.fn(),
		activateItems: vi.fn(),
		enableItems: vi.fn(),
		disableItems: vi.fn(),
		removeItems: vi.fn(),
		highlightItems: vi.fn(),
		highlightElement: vi.fn(),
		preview: vi.fn(),
		clearPreview: vi.fn(),
	},
}));

const ORIGIN = 'https://directus.example.com';

function makeEvent(origin: string, action: string, data: unknown): MessageEvent {
	return { origin, data: { action, data } } as MessageEvent;
}

describe('DirectusFrame', () => {
	let postMessageSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		(DirectusFrame as any).SINGLETON = undefined;
		vi.clearAllMocks();
		postMessageSpy = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('returns same singleton instance on second construction', () => {
		const a = new DirectusFrame();
		const b = new DirectusFrame();
		expect(a).toBe(b);
	});

	describe('connect()', () => {
		it('reuses the confirmed connection on repeated renders', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			frame.receive(makeEvent(ORIGIN, 'confirm', {}));
			for (let i = 0; i < 100; i++) expect(frame.connect(ORIGIN)).toBe(true);
			expect(postMessageSpy).toHaveBeenCalledOnce();
		});

		it('stores origin and sends connect action to parent', () => {
			const frame = new DirectusFrame();
			const result = frame.connect(ORIGIN);

			expect(result).toBe(true);
			expect(postMessageSpy).toHaveBeenCalledOnce();

			expect(postMessageSpy).toHaveBeenCalledWith(
				{ action: 'connect', data: { pageLoad: expect.any(String) } },
				ORIGIN,
			);
		});
	});

	describe('disconnect()', () => {
		it('stops listening for messages and starts over on the next connect', () => {
			const add = vi.spyOn(window, 'addEventListener');
			const remove = vi.spyOn(window, 'removeEventListener');

			const frame = new DirectusFrame();
			const listener = add.mock.calls.find(([type]) => type === 'message')![1];

			DirectusFrame.disconnect();

			expect(remove).toHaveBeenCalledWith('message', listener);
			expect(new DirectusFrame()).not.toBe(frame);

			add.mockRestore();
			remove.mockRestore();
		});
	});

	describe('send()', () => {
		it('posts message with action and data when origin is set', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			postMessageSpy.mockClear();

			frame.send('edit', { key: 'k1', editConfig: { collection: 'articles', item: 1 } });

			expect(postMessageSpy).toHaveBeenCalledOnce();

			expect(postMessageSpy).toHaveBeenCalledWith(
				{ action: 'edit', data: { key: 'k1', editConfig: { collection: 'articles', item: 1 } } },
				ORIGIN,
			);
		});

		it('returns true on success', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			postMessageSpy.mockClear();

			expect(frame.send('connect')).toBe(true);
		});

		it('does not call postMessage and returns false when origin is not set', () => {
			vi.spyOn(console, 'error').mockImplementation(() => {});
			const frame = new DirectusFrame();

			const result = frame.send('connect');

			expect(result).toBe(false);
			expect(postMessageSpy).not.toHaveBeenCalled();
		});

		it('returns false when postMessage throws', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);

			postMessageSpy.mockImplementation(() => {
				throw new Error('cross-origin postMessage blocked');
			});

			const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			const result = frame.send('connect');
			errorSpy.mockRestore();

			expect(result).toBe(false);
		});
	});

	describe('receive() ', () => {
		it('ignores messages from a different origin', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);

			frame.receive(makeEvent('https://different.origin.com', 'showEditableElements', true));

			expect(EditableStore.highlightItems).not.toHaveBeenCalled();
		});

		it('receives confirm action via window message', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);

			window.dispatchEvent(
				new MessageEvent('message', { origin: ORIGIN, data: { action: 'confirm', data: { aiEnabled: true } } }),
			);

			expect(frame.isAiEnabled()).toBe(true);
		});

		describe('confirm action', () => {
			it('sets aiEnabled to true when confirm carries aiEnabled: true', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'confirm', { aiEnabled: true }));

				expect(frame.isAiEnabled()).toBe(true);
			});

			it('sets aiEnabled to false when confirm carries aiEnabled: false', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'confirm', { aiEnabled: false }));

				expect(frame.isAiEnabled()).toBe(false);
			});

			it('stores theme and messages when present on confirm payload', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				const theme = {
					primaryColor: '#abc',
					primaryAccentColor: '#def',
					borderRadius: '4px',
					buttonSize: '24px',
					focusRingWidth: '2px',
					focusRingOffset: '2px',
				};

				const messages = { edit: 'Edit', addToContext: 'Add to AI Context' };

				frame.receive(makeEvent(ORIGIN, 'confirm', { aiEnabled: false, theme, messages }));

				expect(frame.getTheme()).toEqual(theme);
				expect(frame.getMessages()).toEqual(messages);
			});

			it('exposes null theme and messages when confirm omits them (older admin)', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'confirm', { aiEnabled: false }));

				expect(frame.getTheme()).toBeNull();
				expect(frame.getMessages()).toBeNull();
			});
		});

		describe('showEditableElements action', () => {
			it('highlights items when data is truthy', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'showEditableElements', true));

				expect(EditableStore.highlightItems).toHaveBeenCalledOnce();
				expect(EditableStore.highlightItems).toHaveBeenCalledWith(true);
			});

			it('removes highlight when data is falsy', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'showEditableElements', null));

				expect(EditableStore.highlightItems).toHaveBeenCalledOnce();
				expect(EditableStore.highlightItems).toHaveBeenCalledWith(false);
			});
		});

		describe('saved action', () => {
			it('drops a held save superseded before the next flush', () => {
				vi.useFakeTimers();
				const active = vi.spyOn(InlineEditor, 'active', 'get').mockReturnValue(true);
				const onSaved = vi.fn();
				vi.mocked(EditableStore.getItemByKey).mockReturnValue({ onSaved } as any);
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);
				const item = { key: 'k1', collection: 'articles', item: 1 };

				frame.receive(makeEvent(ORIGIN, 'saved', { ...item, payload: { title: 'Old' } }));
				active.mockReturnValue(false);
				frame.receive(makeEvent(ORIGIN, 'saved', { ...item, payload: { title: 'New' } }));
				vi.advanceTimersByTime(200);

				expect(onSaved).toHaveBeenCalledOnce();
				expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ payload: { title: 'New' } }));
			});

			it('calls onSaved callback when item is found and has onSaved function', () => {
				const onSaved = vi.fn();
				vi.mocked(EditableStore.getItemByKey).mockReturnValue({ onSaved } as any);

				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(
					makeEvent(ORIGIN, 'saved', { key: 'k1', collection: 'articles', item: 1, payload: { title: 'New' } }),
				);

				expect(onSaved).toHaveBeenCalledOnce();
				expect(onSaved).toHaveBeenCalledWith({ collection: 'articles', item: 1, payload: { title: 'New' } });
			});

			it('does not reload when onSaved callback is present', () => {
				const reloadSpy = vi.fn();
				vi.spyOn(window, 'location', 'get').mockReturnValue({ reload: reloadSpy } as any);

				vi.mocked(EditableStore.getItemByKey).mockReturnValue({ onSaved: vi.fn() } as any);

				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'saved', { key: 'k1', collection: 'articles', item: 1, payload: {} }));

				expect(reloadSpy).not.toHaveBeenCalled();
			});

			it('reloads when item is not in the store', () => {
				const reloadSpy = vi.fn();
				vi.spyOn(window, 'location', 'get').mockReturnValue({ reload: reloadSpy } as any);
				vi.mocked(EditableStore.getItemByKey).mockReturnValue(undefined);

				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'saved', { key: 'k1', collection: 'articles', item: 1, payload: {} }));

				expect(reloadSpy).toHaveBeenCalledOnce();
			});

			it('reloads when item has no onSaved callback', () => {
				const reloadSpy = vi.fn();
				vi.spyOn(window, 'location', 'get').mockReturnValue({ reload: reloadSpy } as any);
				vi.mocked(EditableStore.getItemByKey).mockReturnValue({ onSaved: undefined } as any);

				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'saved', { key: 'k1', collection: 'articles', item: 1, payload: {} }));

				expect(reloadSpy).toHaveBeenCalledOnce();
			});
		});

		describe('highlightElement action', () => {
			it('passes { key } to highlightElement when key is a string', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'highlightElement', { key: 'uuid-1' }));

				expect(EditableStore.highlightElement).toHaveBeenCalledOnce();
				expect(EditableStore.highlightElement).toHaveBeenCalledWith({ key: 'uuid-1' });
			});

			it('passes null to highlightElement when key is null and clears highlight', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'highlightElement', { key: null }));

				expect(EditableStore.highlightElement).toHaveBeenCalledOnce();
				expect(EditableStore.highlightElement).toHaveBeenCalledWith(null);
			});

			it('passes null to highlightElement when data is null and clears highlight', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'highlightElement', null));

				expect(EditableStore.highlightElement).toHaveBeenCalledOnce();
				expect(EditableStore.highlightElement).toHaveBeenCalledWith(null);
			});

			it('passes { collection, item } without fields when fields is absent', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(makeEvent(ORIGIN, 'highlightElement', { collection: 'articles', item: 1 }));

				expect(EditableStore.highlightElement).toHaveBeenCalledOnce();
				expect(EditableStore.highlightElement).toHaveBeenCalledWith({ collection: 'articles', item: 1 });
			});

			it('passes { collection, item, fields } when fields is present', () => {
				const frame = new DirectusFrame();
				frame.connect(ORIGIN);

				frame.receive(
					makeEvent(ORIGIN, 'highlightElement', { collection: 'articles', item: 1, fields: ['title', 'body'] }),
				);

				expect(EditableStore.highlightElement).toHaveBeenCalledOnce();

				expect(EditableStore.highlightElement).toHaveBeenCalledWith({
					collection: 'articles',
					item: 1,
					fields: ['title', 'body'],
				});
			});
		});
	});

	describe('checkFieldAccess action', () => {
		it('sends checkFieldAccess action with the provided items', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			postMessageSpy.mockClear();

			const items = [{ key: 'k1', collection: 'articles', item: 1, fields: ['title'] }];
			frame.send('checkFieldAccess', items);

			expect(postMessageSpy).toHaveBeenCalledWith({ action: 'checkFieldAccess', data: items }, ORIGIN);
		});

		it('activates items with permitted keys when activateElements is received', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);

			frame.send('checkFieldAccess', [{ key: 'k1', collection: 'articles', item: 1, fields: [] }]);
			frame.receive(makeEvent(ORIGIN, 'activateElements', ['k1']));

			expect(EditableStore.activateItems).toHaveBeenCalledOnce();
			expect(EditableStore.activateItems).toHaveBeenCalledWith(['k1']);
		});

		it('activates items with empty array when activateElements data is not an array', () => {
			const frame = new DirectusFrame();
			frame.connect(ORIGIN);

			frame.send('checkFieldAccess', []);
			frame.receive(makeEvent(ORIGIN, 'activateElements', null));

			expect(EditableStore.activateItems).toHaveBeenCalledOnce();
			expect(EditableStore.activateItems).toHaveBeenCalledWith([]);
		});
	});

	describe('receiveConfirm()', () => {
		it('resolves true immediately when already confirmed before polling begins', async () => {
			vi.useFakeTimers();

			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			frame.receive(makeEvent(ORIGIN, 'confirm', { aiEnabled: false }));

			const result = await frame.receiveConfirm();

			expect(result).toBe(true);
		});

		it('resolves true when confirm arrives between polls', async () => {
			vi.useFakeTimers();

			const frame = new DirectusFrame();
			frame.connect(ORIGIN);

			const promise = frame.receiveConfirm();

			frame.receive(makeEvent(ORIGIN, 'confirm', { aiEnabled: false }));
			await vi.advanceTimersByTimeAsync(100);

			expect(await promise).toBe(true);
		});

		it('resolves false after exhausting all 10 attempts (1000 ms)', async () => {
			vi.useFakeTimers();

			const frame = new DirectusFrame();
			frame.connect(ORIGIN);

			const promise = frame.receiveConfirm();

			await vi.advanceTimersByTimeAsync(1100);

			expect(await promise).toBe(false);
		});
	});

	describe('while text is edited in place', () => {
		beforeEach(() => {
			vi.spyOn(BlockOverlay, 'select').mockImplementation(() => {});
		});

		it('keeps the edit open when the editor selects the same block again', () => {
			const commit = vi.spyOn(InlineEditor, 'commit');
			vi.spyOn(InlineEditor, 'isEditingIn').mockReturnValue(true);

			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			frame.receive(makeEvent(ORIGIN, 'selectRow', { key: 'page', row: '10' }));

			expect(commit).not.toHaveBeenCalled();
			expect(BlockOverlay.select).toHaveBeenCalledWith({ key: 'page', row: '10' });
		});

		it('saves the edit when the editor selects another block', () => {
			const commit = vi.spyOn(InlineEditor, 'commit');
			vi.spyOn(InlineEditor, 'isEditingIn').mockReturnValue(false);

			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			frame.receive(makeEvent(ORIGIN, 'selectRow', { key: 'page', row: '11' }));

			expect(commit).toHaveBeenCalledOnce();
		});

		it("doesn't preview over the field being typed in", () => {
			const editing = {} as EditableElement;
			vi.spyOn(InlineEditor, 'editingItem', 'get').mockReturnValue(editing);

			const frame = new DirectusFrame();
			frame.connect(ORIGIN);
			const data = { collection: 'a', item: '1', changes: { title: 'x' } };
			frame.receive(makeEvent(ORIGIN, 'preview', data));

			expect(EditableStore.preview).toHaveBeenCalledWith(data, editing);
		});
	});
});
