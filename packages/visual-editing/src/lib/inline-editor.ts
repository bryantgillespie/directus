import { BlockOverlay } from './block-overlay.ts';
import { DirectusFrame } from './directus-frame.ts';
import type { EditableElement } from './editable-element.ts';
import { EditableList } from './editable-list.ts';
import { EditableStore, FIELD_READY_ATTRIBUTE } from './editable-store.ts';
import { ListStore } from './list-store.ts';
import { OverlayManager } from './overlay-manager.ts';
import type { InlineEditData, InlineInputData, SelectRowData } from './types/index.ts';
import { UiScale } from './ui-scale.ts';

/**
 * Field editing inside the selected block (the first click selects the block). Plain text, as marked by
 * the editor, is edited in place on click, Puck-style: Enter or clicking away saves, Escape cancels.
 * Other fields show an edit button on hover that opens the editor's popover.
 */
export class InlineEditor {
	private static readonly STYLE_ID = 'directus-visual-editing-inline-style';
	private static readonly EDITING_CLASS_NAME = 'directus-visual-editing-inline-editing';
	private static readonly EDIT_BUTTON_CLASS_NAME = 'directus-visual-editing-field-edit';

	private static started = false;
	private static readonly INPUT_THROTTLE_MS = 100;

	private static onCommit: ((data: InlineEditData) => void) | null = null;
	/** Live typing, so others editing the page see it as it happens */
	private static onInput: ((data: InlineInputData) => void) | null = null;
	private static inputTimer: ReturnType<typeof setTimeout> | null = null;
	private static armed: EditableElement | null = null;
	private static editing: { item: EditableElement; text: Text; original: string } | null = null;
	private static editButton: HTMLButtonElement | null = null;
	private static editTarget: EditableElement | null = null;

	static start(onCommit: (data: InlineEditData) => void, onInput?: (data: InlineInputData) => void) {
		InlineEditor.onCommit = onCommit;
		InlineEditor.onInput = onInput ?? null;
		if (InlineEditor.started) return;
		InlineEditor.started = true;

		InlineEditor.addStyles();
		InlineEditor.createEditButton();
		document.addEventListener('pointerdown', InlineEditor.onPointerDown, true);
		document.addEventListener('click', InlineEditor.onClick, true);
		document.addEventListener('pointermove', InlineEditor.onPointerMove, { passive: true });
		window.addEventListener('scroll', InlineEditor.onScroll, { capture: true, passive: true });
	}

	static stop() {
		if (!InlineEditor.started) return;
		InlineEditor.started = false;
		InlineEditor.armed = null;

		InlineEditor.end(false);
		document.removeEventListener('pointerdown', InlineEditor.onPointerDown, true);
		document.removeEventListener('click', InlineEditor.onClick, true);
		document.removeEventListener('pointermove', InlineEditor.onPointerMove);
		window.removeEventListener('scroll', InlineEditor.onScroll, { capture: true });
		InlineEditor.editButton?.parentElement?.remove();
		document.getElementById(InlineEditor.STYLE_ID)?.remove();
		InlineEditor.editButton = null;
		InlineEditor.editTarget = null;
	}

	/** Saves the edit in progress, e.g. when the editor selects another block */
	static get active() {
		return !!InlineEditor.editing;
	}

	static get editingItem() {
		return InlineEditor.editing?.item ?? null;
	}

	/** Whether the edit in progress is in the given block, which the editor may select again without moving on */
	static isEditingIn(ref: SelectRowData) {
		const element = InlineEditor.editing?.item.element;
		const hit = element ? ListStore.rowElementFromTarget(element) : null;
		return !!ref && !!hit && hit.list.key === ref.key && EditableList.rowId(hit.row) === ref.row;
	}

	static commit() {
		InlineEditor.end(true);
	}

	/** Saves an edit whose element the site's re-render removed, since blur doesn't reliably fire then */
	static removeDetached() {
		const stale = (item: EditableElement) => !item.element.isConnected || !item.hasCurrentMarker();
		if (InlineEditor.editing && stale(InlineEditor.editing.item)) InlineEditor.end(true);
		if (InlineEditor.editTarget && stale(InlineEditor.editTarget)) InlineEditor.showEditButton(null);
		if (InlineEditor.armed && stale(InlineEditor.armed)) InlineEditor.armed = null;
	}

	private static onScroll = () => InlineEditor.showEditButton(null);

	/** Shows the edit button for the innermost non-text field under the pointer */
	private static onPointerMove = (event: PointerEvent) => {
		const target = event.target;
		if (!(target instanceof Element) || InlineEditor.editButton?.contains(target)) return;

		const element = InlineEditor.editing ? null : target.closest(`[${FIELD_READY_ATTRIBUTE}]`);
		const item = element?.getAttribute(FIELD_READY_ATTRIBUTE) === 'edit' ? EditableStore.getItem(element) : null;

		InlineEditor.showEditButton(item ?? null);
	};

	/** Keeps the edit button the editor's size after its zoom changed (see UiScale) */
	static rescale() {
		if (!InlineEditor.editButton) return;
		const target = InlineEditor.editTarget;
		InlineEditor.editTarget = null;
		InlineEditor.showEditButton(target);
	}

	private static showEditButton(item: EditableElement | null) {
		const button = InlineEditor.editButton!;
		if (item === InlineEditor.editTarget) return;

		InlineEditor.editTarget = item;

		if (!item) {
			button.style.display = 'none';
			return;
		}

		// Docked inside the field's top-left corner, so moving onto it never leaves the field
		const rect = item.element.getBoundingClientRect();
		const scale = UiScale.value;
		const gap = 4 * scale;
		button.style.display = '';
		button.style.transform = `translate(${Math.max(gap, rect.left + gap)}px, ${Math.max(gap, rect.top + gap)}px) scale(${scale})`;
	}

	private static createEditButton() {
		const container = document.createElement('div');
		container.className = `${InlineEditor.EDIT_BUTTON_CLASS_NAME}-container`;

		const button = document.createElement('button');
		button.type = 'button';
		button.className = InlineEditor.EDIT_BUTTON_CLASS_NAME;
		button.style.display = 'none';
		button.innerHTML = InlineEditor.ICON_EDIT;
		button.append(new DirectusFrame().getMessages()?.edit ?? 'Edit');

		button.addEventListener('click', (event) => {
			event.stopPropagation();
			InlineEditor.editTarget?.edit();
		});

		container.appendChild(button);
		OverlayManager.getGlobalOverlay().appendChild(container);
		InlineEditor.editButton = button;
	}

	// Material Symbols "edit"
	private static readonly ICON_EDIT = `<svg viewBox="0 -960 960 960" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M200-200h57l391-391-57-57-391 391v57Zm-80 80v-170l528-527q12-11 26.5-17t30.5-6q16 0 31 6t26 18l55 56q12 11 17.5 26t5.5 30q0 16-5.5 30.5T817-647L290-120H120Zm640-584-56-56 56 56Zm-141 85-28-29 57 57-29-28Z"/></svg>`;

	/** Decided on pointerdown, before the click selects the block, so the first click only selects */
	private static onPointerDown = (event: PointerEvent) => {
		if (InlineEditor.editing?.item.element.contains(event.target as Node)) return;

		// An edit left open by switching windows ends with the next click elsewhere
		InlineEditor.end(true);
		InlineEditor.armed = event.button === 0 ? InlineEditor.findTarget(event.target) : null;
	};

	private static onClick = (event: MouseEvent) => {
		const target = event.target as Node;

		// Keeps links and the site's own click handlers from firing while editing
		// Immediate, since the row click listener is on the document too and would select the row again
		if (InlineEditor.editing?.item.element.contains(target)) {
			event.preventDefault();
			event.stopImmediatePropagation();
			return;
		}

		const armed = InlineEditor.armed;
		InlineEditor.armed = null;
		if (!armed?.element.contains(target) || !armed.hasCurrentMarker()) return;

		event.preventDefault();
		event.stopImmediatePropagation();
		InlineEditor.begin(armed, event);
	};

	private static findTarget(target: EventTarget | null) {
		if (!(target instanceof Element)) return null;

		const element = target.closest('[data-directus]');
		const item = element ? EditableStore.getItem(element) : undefined;
		if (!item?.isActive() || !item.inline || !item.getTextNode()) return null;

		// Fields outside blocks (nav, footer) keep the classic overlay and its edit button
		const row = ListStore.rowElementFromTarget(item.element)?.row;
		if (!row || row !== BlockOverlay.getSelectedRow()) return null;

		return item;
	}

	private static begin(item: EditableElement, event: MouseEvent) {
		const text = item.getTextNode();
		if (!text) return;

		const { element } = item;
		InlineEditor.editing = { item, text, original: text.nodeValue ?? '' };

		element.setAttribute('contenteditable', 'plaintext-only');
		element.classList.add(InlineEditor.EDITING_CLASS_NAME);
		element.addEventListener('keydown', InlineEditor.onKeyDown);
		element.addEventListener('blur', InlineEditor.onBlur);
		element.addEventListener('input', InlineEditor.onTyping);
		element.addEventListener('paste', InlineEditor.onPaste);
		element.focus();
		InlineEditor.sendInput(item, toValue(text.nodeValue ?? '', text.nodeValue ?? ''));

		const range = InlineEditor.caretRangeAt(event.clientX, event.clientY);

		if (range && element.contains(range.startContainer)) {
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
		}
	}

	/** Chrome and Safari have caretRangeFromPoint, Firefox only caretPositionFromPoint */
	private static caretRangeAt(x: number, y: number) {
		if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);

		const position = document.caretPositionFromPoint?.(x, y);
		if (!position) return null;

		const range = document.createRange();
		range.setStart(position.offsetNode, position.offset);
		return range;
	}

	private static onKeyDown = (event: KeyboardEvent) => {
		// Keeps the site's own keyboard shortcuts from firing while typing
		event.stopPropagation();

		// Enter while an IME is composing confirms the candidate, not the edit. Safari reports the
		// confirming Enter with isComposing false, but keyCode 229.
		if (event.isComposing || event.keyCode === 229) return;

		// Single-line fields: a line break would be dropped on save anyway
		if (event.key === 'Enter') {
			event.preventDefault();
			InlineEditor.end(true);
		}

		if (event.key === 'Escape') {
			event.preventDefault();
			InlineEditor.end(false);
		}
	};

	private static onTyping = () => {
		if (InlineEditor.inputTimer !== null) return;

		InlineEditor.inputTimer = setTimeout(() => {
			InlineEditor.inputTimer = null;
			const editing = InlineEditor.editing;
			if (editing)
				InlineEditor.sendInput(editing.item, toValue(editing.item.element.textContent ?? '', editing.original));
		}, InlineEditor.INPUT_THROTTLE_MS);
	};

	private static sendInput(item: EditableElement, value: string | null) {
		const { collection, item: primaryKey, fields } = item.editConfig;
		if (primaryKey === null || !fields?.[0]) return;

		InlineEditor.onInput?.({ collection, item: primaryKey, field: fields[0], value });
	}

	/** Single-line fields: pasted line breaks become spaces, rather than breaks the saved text would drop */
	private static onPaste = (event: ClipboardEvent) => {
		const text = event.clipboardData?.getData('text/plain');
		if (text === undefined) return;

		event.preventDefault();
		const line = text.replace(/\s*[\r\n]+\s*/g, ' ');

		// insertText keeps the browser's undo history; the fallback is for browsers that dropped it
		if (document.execCommand?.('insertText', false, line)) return;

		const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
		if (!range) return;

		range.deleteContents();
		const node = document.createTextNode(line);
		range.insertNode(node);
		range.setStartAfter(node);
		range.collapse(true);
		InlineEditor.onTyping();
	};

	/**
	 * Switching windows blurs too, and shouldn't save half-typed text; the edit stays open instead. A click
	 * into the editor around the site also takes the frame's focus, so the editor ends the edit itself
	 * (`commit()` through the `commitInlineEdit` message).
	 */
	private static onBlur = () => {
		if (document.hasFocus()) InlineEditor.end(true);
	};

	/**
	 * Puts the site's original text node back with the new value. Typing can make the browser replace or
	 * split text nodes, and the site's framework only knows about the original one.
	 */
	private static end(commit: boolean) {
		const editing = InlineEditor.editing;
		if (!editing) return;
		InlineEditor.editing = null;

		InlineEditor.showEditButton(null);

		const { item, text, original } = editing;
		const { element } = item;
		const value = toValue(element.textContent ?? '', original);
		const previous = toValue(original, original);
		const { collection, item: primaryKey, fields } = item.editConfig;

		// Clearing the text cancels, since an empty element collapses and can't be clicked again
		const current = item.hasCurrentMarker();
		const save = current && commit && value.trim() !== '' && value !== previous && primaryKey !== null;

		element.removeEventListener('keydown', InlineEditor.onKeyDown);
		element.removeEventListener('blur', InlineEditor.onBlur);
		element.removeEventListener('input', InlineEditor.onTyping);
		element.removeEventListener('paste', InlineEditor.onPaste);
		if (InlineEditor.inputTimer !== null) clearTimeout(InlineEditor.inputTimer);
		InlineEditor.inputTimer = null;
		element.removeAttribute('contenteditable');
		element.classList.remove(InlineEditor.EDITING_CLASS_NAME);

		if (current) {
			element.replaceChildren(text);
			text.nodeValue = save ? withTemplateWhitespace(value, original) : original;
		}

		window.getSelection()?.removeAllRanges();

		// The commit goes first, so the editor knows to keep the live value up until it's saved
		if (save) {
			InlineEditor.onCommit?.({ key: item.key, collection, item: primaryKey, field: fields![0]!, value, previous });
		}

		InlineEditor.sendInput(item, null);
	}

	private static addStyles() {
		if (document.getElementById(InlineEditor.STYLE_ID)) return;

		const primary = new DirectusFrame().getTheme()?.primaryColor?.trim() || '#6644ff';

		const style = document.createElement('style');
		style.id = InlineEditor.STYLE_ID;

		style.textContent = `
			[${FIELD_READY_ATTRIBUTE}='text'] {
				cursor: text;
			}
			/* Only the innermost field under the pointer, not every field it's nested in */
			[${FIELD_READY_ATTRIBUTE}]:hover:not(:has([${FIELD_READY_ATTRIBUTE}]:hover)):not(.${InlineEditor.EDITING_CLASS_NAME}) {
				outline: 2px solid color-mix(in srgb, ${primary} 70%, transparent);
				outline-offset: 2px;
				border-radius: 2px;
			}
			.${InlineEditor.EDIT_BUTTON_CLASS_NAME}-container {
				pointer-events: none;
				position: fixed;
				inset: 0;
				z-index: var(--directus-visual-editing--overlay--z-index, 999999999);
			}
			.${InlineEditor.EDIT_BUTTON_CLASS_NAME} {
				all: unset;
				position: absolute;
				top: 0;
				left: 0;
				transform-origin: 0 0;
				display: flex;
				align-items: center;
				gap: 4px;
				height: 24px;
				padding: 0 8px 0 6px;
				border-radius: 4px;
				background: ${primary};
				color: #fff;
				font: 600 12px/1 system-ui, -apple-system, sans-serif;
				box-shadow: 0 4px 12px rgb(0 0 0 / 0.2);
				pointer-events: all;
				cursor: pointer;
			}
			.${InlineEditor.EDIT_BUTTON_CLASS_NAME}:focus-visible {
				outline: 2px solid #fff;
				outline-offset: -2px;
			}
			.${InlineEditor.EDITING_CLASS_NAME} {
				min-width: 2ch;
				min-height: 1lh;
				outline: 2px solid ${primary} !important;
				outline-offset: 2px;
				border-radius: 2px;
				cursor: text;
			}
		`;

		document.head.appendChild(style);
	}
}

const NBSP = String.fromCharCode(0xa0);

/**
 * The field value from the edited text. Templates often render the text with whitespace around it, which
 * isn't part of the value, so only that is dropped; spaces the user typed stay. Browsers insert typed
 * spaces as non-breaking ones where a normal space would collapse.
 */
export function toValue(text: string, original: string) {
	let value = original.includes(NBSP) ? text : text.replaceAll(NBSP, ' ');
	const [leading, trailing] = templateWhitespace(original);

	if (leading && value.startsWith(leading)) value = value.slice(leading.length);
	if (trailing && value.endsWith(trailing)) value = value.slice(0, -trailing.length);

	return value;
}

function withTemplateWhitespace(value: string, original: string) {
	const [leading, trailing] = templateWhitespace(original);
	return leading + value + trailing;
}

function templateWhitespace(original: string) {
	if (original.trim() === '') return ['', ''] as const;
	return [original.match(/^\s*/)![0], original.match(/\s*$/)![0]] as const;
}
