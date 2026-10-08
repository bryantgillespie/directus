import observeRect from '@reach/observe-rect';
import { DirectusFrame } from './directus-frame.ts';
import { EditableList } from './editable-list.ts';
import { EditableStore } from './editable-store.ts';
import { ListStore } from './list-store.ts';
import { OverlayManager } from './overlay-manager.ts';
import { type Axis, getAxis, getGaps, getOffsets, nearestGap, type Point } from './row-layout.ts';
import type { MoveRowData, RowLabelsData, RowRef } from './types/index.ts';

type Observer = { observe(): void; unobserve(): void };
type Tracked = { list: EditableList; row: HTMLElement; observer: Observer };

type Drag = {
	list: EditableList;
	row: HTMLElement;
	rowId: string;
	sourceIndex: number;
	axis: Axis;
	pointer: Point;
	targetIndex: number | null;
	previousOpacity: string;
	scrollFrame: number | null;
};

type Callbacks = {
	onMove: (data: MoveRowData) => void;
	onSelect: (data: RowRef) => void;
	onRemove: (data: RowRef) => void;
};

/**
 * Block-level chrome on the site, modeled on Puck: a tinted frame on hover, a solid frame on the selected
 * block, an action bar (drag grip, name, delete) docked in the block's corner, and Puck's "static" drag mode. While dragging the
 * order doesn't change, the list is outlined as the drop zone, and a line marks the drop spot. On drop
 * the rows animate into the new order with CSS transforms; the site's DOM is never moved directly, and
 * the transforms are cleared once its own re-render catches up with the saved order.
 */
export class BlockOverlay {
	private static readonly STYLE_ID = 'directus-visual-editing-block-overlay-style';
	private static readonly PREFIX = 'directus-visual-editing-block';
	private static readonly DRAGGING_CLASS_NAME = 'directus-visual-editing-dragging';
	private static readonly DRAG_THRESHOLD = 4;
	private static readonly AUTOSCROLL_EDGE = 64;
	private static readonly AUTOSCROLL_SPEED = 14;
	private static readonly SETTLE_TIMEOUT = 10000;
	private static readonly TRANSITION = 'transform 200ms cubic-bezier(0.2, 0, 0, 1)';

	private static started = false;
	private static callbacks: Callbacks | null = null;
	private static labels: RowLabelsData = {};

	private static els: {
		hover: HTMLElement;
		selection: HTMLElement;
		zone: HTMLElement;
		line: HTMLElement;
		ghost: HTMLElement;
		bar: HTMLElement;
		grip: HTMLButtonElement;
		label: HTMLElement;
		remove: HTMLButtonElement;
	} | null = null;

	private static hovered: Tracked | null = null;
	private static selected: Tracked | null = null;
	private static drag: Drag | null = null;
	private static pending = new Map<string, () => void>();

	static start(callbacks: Callbacks) {
		BlockOverlay.callbacks = callbacks;
		if (BlockOverlay.started) return;
		BlockOverlay.started = true;

		BlockOverlay.addStyles();
		BlockOverlay.createElements();

		document.addEventListener('pointermove', BlockOverlay.onPointerMove, { passive: true });
		document.documentElement.addEventListener('pointerleave', () => BlockOverlay.setHovered(null));
	}

	static setLabels(labels: RowLabelsData) {
		BlockOverlay.labels = labels ?? {};
		BlockOverlay.renderBar();
	}

	/** Hover coming from the editor's outline */
	static hover(data: RowRef | null) {
		if (BlockOverlay.drag) return;
		BlockOverlay.setHovered(data ? BlockOverlay.resolve(data) : null);
	}

	static select(data: RowRef | null, scroll = true) {
		BlockOverlay.untrack(BlockOverlay.selected);
		BlockOverlay.selected = null;
		EditableStore.markInSelection(null);

		const hit = data ? BlockOverlay.resolve(data) : null;

		if (hit) {
			BlockOverlay.selected = BlockOverlay.track(hit, BlockOverlay.els!.selection);
			EditableStore.markInSelection(hit.row);
			if (scroll) hit.row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
		} else {
			BlockOverlay.els!.selection.style.display = 'none';
		}

		BlockOverlay.renderBar();
	}

	/** Drops references to rows the site's re-render removed */
	static removeDetached() {
		if (BlockOverlay.hovered && !BlockOverlay.hovered.row.isConnected) BlockOverlay.setHovered(null);
		if (BlockOverlay.selected && !BlockOverlay.selected.row.isConnected) BlockOverlay.select(null);
	}

	/** Shows a new order right away, e.g. after a drop or a reorder in the editor's outline */
	static applyOrder({ key, rows: newRows }: MoveRowData) {
		const list = ListStore.getItemByKey(key);
		if (!list) return;

		BlockOverlay.pending.get(key)?.();

		const rows = list.getRows();
		const ids = rows.map(EditableList.rowId);
		if (ids.join() === newRows.join()) return;

		const rects = rows.map((row) => row.getBoundingClientRect());
		const offsets = getOffsets(getAxis(list.element), rects, ids, newRows);
		const previous = rows.map((row) => ({ transform: row.style.transform, transition: row.style.transition }));

		rows.forEach((row, i) => {
			row.style.transition = BlockOverlay.TRANSITION;
			row.style.transform = `translate(${offsets[i]!.x}px, ${offsets[i]!.y}px)`;
		});

		const clear = () => {
			observer.disconnect();
			clearTimeout(timeout);
			BlockOverlay.pending.delete(key);

			rows.forEach((row, i) => {
				row.style.transition = 'none';
				row.style.transform = previous[i]!.transform;
				// Restore after the frame so clearing doesn't animate back
				requestAnimationFrame(() => (row.style.transition = previous[i]!.transition));
			});
		};

		// Mutation callbacks run before paint, so the swap from transforms to the real order doesn't flicker
		const observer = new MutationObserver(() => {
			if (list.getRows().map(EditableList.rowId).join() === newRows.join()) clear();
		});

		observer.observe(list.element, { childList: true, subtree: true });

		// If the save fails or the site never re-renders, fall back to the original order
		const timeout = setTimeout(clear, BlockOverlay.SETTLE_TIMEOUT);

		BlockOverlay.pending.set(key, clear);
	}

	private static resolve({ key, row }: RowRef) {
		const list = ListStore.getItemByKey(key);
		const element = list?.getRow(row);
		return list && element ? { list, row: element } : null;
	}

	private static track(hit: { list: EditableList; row: HTMLElement }, frame: HTMLElement): Tracked {
		const update = (rect: DOMRect) => {
			BlockOverlay.place(frame, rect);
			BlockOverlay.positionBar();
		};

		// @ts-expect-error
		const observer = observeRect(hit.row, update) as Observer;
		observer.observe();

		frame.style.display = '';
		update(hit.row.getBoundingClientRect());

		return { ...hit, observer };
	}

	private static untrack(tracked: Tracked | null) {
		tracked?.observer.unobserve();
	}

	private static onPointerMove = (event: PointerEvent) => {
		if (BlockOverlay.drag || !(event.target instanceof Element)) return;
		if (BlockOverlay.els!.bar.contains(event.target)) return;

		const hit = ListStore.rowElementFromTarget(event.target);
		if (hit?.row === BlockOverlay.hovered?.row) return;

		BlockOverlay.setHovered(hit);
	};

	private static setHovered(hit: { list: EditableList; row: HTMLElement } | null) {
		BlockOverlay.untrack(BlockOverlay.hovered);
		BlockOverlay.hovered = null;

		const { hover } = BlockOverlay.els!;

		// The selected block already has a frame; rows mid-animation are left alone
		if (!hit || hit.row === BlockOverlay.selected?.row || BlockOverlay.pending.has(hit.list.key)) {
			hover.style.display = 'none';
		} else {
			BlockOverlay.hovered = BlockOverlay.track(hit, hover);
		}

		BlockOverlay.renderBar();
	}

	/** The bar belongs to the hovered block, falling back to the selected one */
	private static barTarget() {
		return BlockOverlay.hovered ?? BlockOverlay.selected;
	}

	private static renderBar() {
		const { bar, label } = BlockOverlay.els!;
		const target = BlockOverlay.barTarget();

		if (!target || BlockOverlay.drag) {
			bar.style.display = 'none';
			return;
		}

		label.textContent = BlockOverlay.labels[target.list.key]?.[EditableList.rowId(target.row)] ?? '';
		bar.classList.toggle(`${BlockOverlay.PREFIX}-bar-selected`, target === BlockOverlay.selected);
		bar.style.display = '';
		BlockOverlay.positionBar();
	}

	/**
	 * Docks the bar inside the block's top-right corner. Puck puts it just above the block, but here the
	 * pointer would cross into the parent or previous block on the way up, which moves the bar away from
	 * under it. Inside, the pointer never leaves the block. Stays in view while a tall block is scrolled
	 * past its top edge.
	 */
	private static positionBar() {
		const target = BlockOverlay.barTarget();
		const { bar } = BlockOverlay.els!;
		if (!target || bar.style.display === 'none') return;

		const rect = target.row.getBoundingClientRect();
		const { offsetWidth: width, offsetHeight: height } = bar;

		const top = Math.max(4, Math.min(rect.top + 4, rect.bottom - height - 4));
		const left = Math.max(4, rect.right - width - 4);

		bar.style.transform = `translate(${left}px, ${top}px)`;
	}

	private static place(element: HTMLElement, rect: DOMRect) {
		element.style.width = `${rect.width}px`;
		element.style.height = `${rect.height}px`;
		element.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
	}

	private static onGripPointerDown = (event: PointerEvent) => {
		const target = BlockOverlay.barTarget();
		if (event.button !== 0 || !target) return;
		event.preventDefault();

		const { list, row } = target;
		const start = { x: event.clientX, y: event.clientY };
		const grip = BlockOverlay.els!.grip;
		let cancelled = false;

		grip.setPointerCapture(event.pointerId);

		const cleanup = () => {
			grip.removeEventListener('pointermove', onPointerMove);
			grip.removeEventListener('pointerup', onPointerUp);
			grip.removeEventListener('pointercancel', onPointerCancel);
			document.removeEventListener('keydown', onKeyDown);
		};

		const onPointerMove = (moveEvent: PointerEvent) => {
			if (cancelled) return;

			const pointer = { x: moveEvent.clientX, y: moveEvent.clientY };

			if (!BlockOverlay.drag) {
				if (Math.hypot(pointer.x - start.x, pointer.y - start.y) < BlockOverlay.DRAG_THRESHOLD) return;
				BlockOverlay.beginDrag(list, row, pointer);
			}

			BlockOverlay.drag!.pointer = pointer;
			BlockOverlay.updateDrag();
		};

		const onPointerUp = () => {
			cleanup();
			if (cancelled) return;

			if (BlockOverlay.drag) {
				BlockOverlay.endDrag(true);
				return;
			}

			// A press without a drag selects the block, same as clicking it in the outline
			const data = { key: list.key, row: EditableList.rowId(row) };
			BlockOverlay.select(data, false);
			BlockOverlay.callbacks?.onSelect(data);
		};

		const onPointerCancel = () => {
			cleanup();
			BlockOverlay.endDrag(false);
		};

		const onKeyDown = (keyEvent: KeyboardEvent) => {
			if (keyEvent.key !== 'Escape') return;
			cancelled = true;
			BlockOverlay.endDrag(false);
		};

		grip.addEventListener('pointermove', onPointerMove);
		grip.addEventListener('pointerup', onPointerUp);
		grip.addEventListener('pointercancel', onPointerCancel);
		document.addEventListener('keydown', onKeyDown);
	};

	private static onRemoveClick = () => {
		const target = BlockOverlay.barTarget();
		if (!target) return;

		// The editor asks for confirmation, since deletes are saved right away
		BlockOverlay.callbacks?.onRemove({ key: target.list.key, row: EditableList.rowId(target.row) });
	};

	private static beginDrag(list: EditableList, row: HTMLElement, pointer: Point) {
		const rowId = EditableList.rowId(row);
		const { ghost, zone, hover } = BlockOverlay.els!;

		BlockOverlay.drag = {
			list,
			row,
			rowId,
			sourceIndex: list.getRows().indexOf(row),
			axis: getAxis(list.element),
			pointer,
			targetIndex: null,
			previousOpacity: row.style.opacity,
			scrollFrame: null,
		};

		row.style.opacity = '0.35';
		document.documentElement.classList.add(BlockOverlay.DRAGGING_CLASS_NAME);

		BlockOverlay.untrack(BlockOverlay.hovered);
		BlockOverlay.hovered = null;
		hover.style.display = 'none';
		BlockOverlay.renderBar();

		ghost.textContent = BlockOverlay.labels[list.key]?.[rowId] || '';
		ghost.style.display = '';
		zone.style.display = '';

		BlockOverlay.autoScroll();
	}

	private static updateDrag() {
		const drag = BlockOverlay.drag;
		if (!drag) return;

		const { ghost, zone, line } = BlockOverlay.els!;

		ghost.style.transform = `translate(${drag.pointer.x + 12}px, ${drag.pointer.y + 12}px)`;
		BlockOverlay.place(zone, drag.list.element.getBoundingClientRect());

		const rects = drag.list.getRows().map((row) => row.getBoundingClientRect());
		const gap = nearestGap(drag.axis, getGaps(drag.axis, rects), drag.pointer);

		// Dropping right before or after itself changes nothing, so don't show a line there
		if (!gap || gap.index === drag.sourceIndex || gap.index === drag.sourceIndex + 1) {
			drag.targetIndex = null;
			line.style.display = 'none';
			return;
		}

		drag.targetIndex = gap.index;
		line.style.display = '';

		const length = gap.crossEnd - gap.crossStart;

		if (drag.axis === 'y') {
			line.style.width = `${length}px`;
			line.style.height = '3px';
			line.style.transform = `translate(${gap.crossStart}px, ${gap.main - 1.5}px)`;
		} else {
			line.style.width = '3px';
			line.style.height = `${length}px`;
			line.style.transform = `translate(${gap.main - 1.5}px, ${gap.crossStart}px)`;
		}
	}

	private static autoScroll() {
		const drag = BlockOverlay.drag;
		if (!drag) return;

		const { y } = drag.pointer;
		const edge = BlockOverlay.AUTOSCROLL_EDGE;
		let delta = 0;

		if (y < edge) delta = -BlockOverlay.AUTOSCROLL_SPEED * (1 - y / edge);
		else if (y > window.innerHeight - edge)
			delta = BlockOverlay.AUTOSCROLL_SPEED * (1 - (window.innerHeight - y) / edge);

		if (delta !== 0) {
			window.scrollBy(0, delta);
			BlockOverlay.updateDrag();
		}

		drag.scrollFrame = requestAnimationFrame(BlockOverlay.autoScroll);
	}

	private static endDrag(commit: boolean) {
		const drag = BlockOverlay.drag;
		if (!drag) return;

		BlockOverlay.drag = null;

		const { line, ghost, zone } = BlockOverlay.els!;

		if (drag.scrollFrame !== null) cancelAnimationFrame(drag.scrollFrame);
		drag.row.style.opacity = drag.previousOpacity;
		document.documentElement.classList.remove(BlockOverlay.DRAGGING_CLASS_NAME);
		line.style.display = 'none';
		ghost.style.display = 'none';
		zone.style.display = 'none';

		const data = { key: drag.list.key, row: drag.rowId };

		if (commit && drag.targetIndex !== null) {
			const rows = drag.list.getRows().map(EditableList.rowId);
			rows.splice(drag.sourceIndex, 1);
			rows.splice(drag.targetIndex > drag.sourceIndex ? drag.targetIndex - 1 : drag.targetIndex, 0, drag.rowId);

			const move = { key: drag.list.key, rows };
			BlockOverlay.applyOrder(move);
			BlockOverlay.callbacks?.onMove(move);
		}

		// Like Puck, the dragged block ends up selected
		BlockOverlay.select(data, false);
		BlockOverlay.callbacks?.onSelect(data);
	}

	private static createElements() {
		const p = BlockOverlay.PREFIX;

		const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string) => {
			const element = document.createElement(tag);
			element.className = className;
			element.style.display = 'none';
			return element;
		};

		const container = document.createElement('div');
		container.className = `${p}-container`;

		const hover = make('div', `${p}-frame ${p}-hover`);
		const selection = make('div', `${p}-frame ${p}-selection`);
		const zone = make('div', `${p}-zone`);
		const line = make('div', `${p}-line`);
		const ghost = make('div', `${p}-ghost`);
		const bar = make('div', `${p}-bar`);

		const grip = document.createElement('button');
		grip.type = 'button';
		grip.className = `${p}-grip`;
		grip.innerHTML = BlockOverlay.ICON_GRIP;
		grip.addEventListener('pointerdown', BlockOverlay.onGripPointerDown);

		const label = document.createElement('span');
		label.className = `${p}-label`;
		grip.appendChild(label);

		const remove = document.createElement('button');
		remove.type = 'button';
		remove.className = `${p}-action`;
		remove.innerHTML = BlockOverlay.ICON_DELETE;
		remove.addEventListener('click', BlockOverlay.onRemoveClick);

		const messages = new DirectusFrame().getMessages();
		grip.title = messages?.dragBlock ?? 'Drag to move';
		remove.title = messages?.deleteBlock ?? 'Delete';
		remove.setAttribute('aria-label', remove.title);

		bar.append(grip, remove);
		container.append(zone, hover, selection, line, bar, ghost);
		OverlayManager.getGlobalOverlay().appendChild(container);

		BlockOverlay.els = { hover, selection, zone, line, ghost, bar, grip, label, remove };
	}

	// Material Symbols "drag_indicator" and "delete"
	private static readonly ICON_GRIP = `<svg viewBox="0 -960 960 960" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M360-160q-33 0-56.5-23.5T280-240q0-33 23.5-56.5T360-320q33 0 56.5 23.5T440-240q0 33-23.5 56.5T360-160Zm240 0q-33 0-56.5-23.5T520-240q0-33 23.5-56.5T600-320q33 0 56.5 23.5T680-240q0 33-23.5 56.5T600-160ZM360-400q-33 0-56.5-23.5T280-480q0-33 23.5-56.5T360-560q33 0 56.5 23.5T440-480q0 33-23.5 56.5T360-400Zm240 0q-33 0-56.5-23.5T520-480q0-33 23.5-56.5T600-560q33 0 56.5 23.5T680-480q0 33-23.5 56.5T600-400ZM360-640q-33 0-56.5-23.5T280-720q0-33 23.5-56.5T360-800q33 0 56.5 23.5T440-720q0 33-23.5 56.5T360-640Zm240 0q-33 0-56.5-23.5T520-720q0-33 23.5-56.5T600-800q33 0 56.5 23.5T680-720q0 33-23.5 56.5T600-640Z"/></svg>`;
	private static readonly ICON_DELETE = `<svg viewBox="0 -960 960 960" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M280-120q-33 0-56.5-23.5T200-200v-520h-40v-80h200v-40h240v40h200v80h-40v520q0 33-23.5 56.5T680-120H280Zm400-600H280v520h400v-520ZM360-280h80v-360h-80v360Zm160 0h80v-360h-80v360ZM280-720v520-520Z"/></svg>`;

	private static addStyles() {
		if (document.getElementById(BlockOverlay.STYLE_ID)) return;

		const theme = new DirectusFrame().getTheme();
		const primary = theme?.primaryColor?.trim() || '#6644ff';
		const radius = theme?.borderRadius?.trim() || '6px';
		const tint = (amount: number) => `color-mix(in srgb, ${primary} ${amount}%, transparent)`;
		const p = BlockOverlay.PREFIX;

		const style = document.createElement('style');
		style.id = BlockOverlay.STYLE_ID;

		style.textContent = `
			.${p}-container {
				pointer-events: none;
				position: fixed;
				inset: 0;
				z-index: var(--directus-visual-editing--overlay--z-index, 999999999);
			}
			.${p}-frame,
			.${p}-zone,
			.${p}-line,
			.${p}-ghost,
			.${p}-bar {
				position: absolute;
				top: 0;
				left: 0;
				box-sizing: border-box;
			}
			.${p}-hover {
				background: ${tint(8)};
				outline: 1px solid ${tint(45)};
			}
			.${p}-selection {
				outline: 2px solid ${primary};
				outline-offset: -1px;
			}
			.${p}-zone {
				outline: 1px dashed ${tint(40)};
			}
			.${p}-line {
				border-radius: 2px;
				background: ${primary};
				box-shadow: 0 0 0 2px rgb(255 255 255 / 0.9);
			}
			.${p}-bar {
				display: flex;
				align-items: stretch;
				height: 28px;
				border-radius: ${radius};
				background: #172940;
				color: #fff;
				box-shadow: 0 4px 12px rgb(0 0 0 / 0.2);
				pointer-events: all;
				overflow: hidden;
			}
			.${p}-bar.${p}-bar-selected {
				background: ${primary};
			}
			.${p}-grip,
			.${p}-action {
				all: unset;
				display: flex;
				align-items: center;
				gap: 6px;
				padding: 0 8px;
				color: inherit;
				font: 600 12px/1 system-ui, -apple-system, sans-serif;
				white-space: nowrap;
				cursor: pointer;
				touch-action: none;
			}
			.${p}-grip {
				cursor: grab;
				padding-left: 6px;
			}
			.${p}-action {
				border-left: 1px solid rgb(255 255 255 / 0.2);
			}
			.${p}-grip:hover,
			.${p}-action:hover {
				background: rgb(255 255 255 / 0.15);
			}
			.${p}-grip:focus-visible,
			.${p}-action:focus-visible {
				outline: 2px solid #fff;
				outline-offset: -2px;
			}
			.${p}-label:empty {
				display: none;
			}
			.${p}-ghost {
				padding: 6px 10px;
				border-radius: ${radius};
				background: #172940;
				color: #fff;
				font: 600 12px/1 system-ui, -apple-system, sans-serif;
				white-space: nowrap;
				box-shadow: 0 8px 24px rgb(0 0 0 / 0.25);
			}
			.${p}-ghost:empty::before {
				content: '';
				display: block;
				width: 16px;
				height: 12px;
			}
			.${BlockOverlay.DRAGGING_CLASS_NAME},
			.${BlockOverlay.DRAGGING_CLASS_NAME} * {
				cursor: grabbing !important;
				user-select: none !important;
			}
			/* Like Puck, only the drop zone, line, and ghost show while dragging */
			.${BlockOverlay.DRAGGING_CLASS_NAME} .${OverlayManager.CONTAINER_RECT_CLASS_NAME},
			.${BlockOverlay.DRAGGING_CLASS_NAME} .${p}-selection {
				display: none !important;
			}
		`;

		document.head.appendChild(style);
	}
}
