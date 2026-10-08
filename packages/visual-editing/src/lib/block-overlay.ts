import observeRect from '@reach/observe-rect';
import { DirectusFrame } from './directus-frame.ts';
import { EditableList } from './editable-list.ts';
import { EditableStore } from './editable-store.ts';
import { ListStore } from './list-store.ts';
import { OverlayManager } from './overlay-manager.ts';
import { type Axis, type Gap, getAxis, getGaps, getOffsets, nearestGap, type Point } from './row-layout.ts';
import type { MoveRowData, PaletteDragData, PaletteTargetData, RowLabelsData, RowRef } from './types/index.ts';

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

type PaletteDrag = {
	keys: string[];
	pointer: Point;
	target: PaletteTargetData;
	scrollFrame: number | null;
};

type Callbacks = {
	onMove: (data: MoveRowData) => void;
	onSelect: (data: RowRef) => void;
	onRemove: (data: RowRef) => void;
	onDuplicate: (data: RowRef) => void;
	onPaletteTarget: (data: PaletteTargetData) => void;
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
		duplicate: HTMLButtonElement;
		remove: HTMLButtonElement;
	} | null = null;

	private static hovered: Tracked | null = null;
	private static selected: Tracked | null = null;
	private static drag: Drag | null = null;
	private static lastPointer: Point | null = null;
	private static barSize: { width: number; height: number } | null = null;
	private static scrollFrame: number | null = null;
	/** The row last hit-tested, which differs from `hovered` over the selected row */
	private static lastHitRow: HTMLElement | null = null;
	private static palette: PaletteDrag | null = null;
	private static pending = new Map<string, () => void>();

	static start(callbacks: Callbacks) {
		BlockOverlay.callbacks = callbacks;
		if (BlockOverlay.started) return;
		BlockOverlay.started = true;

		BlockOverlay.addStyles();
		BlockOverlay.createElements();

		document.addEventListener('pointermove', BlockOverlay.onPointerMove, { passive: true });
		document.addEventListener('scroll', BlockOverlay.onScroll, { capture: true, passive: true });
		document.documentElement.addEventListener('pointerleave', BlockOverlay.onPointerLeave);
	}

	static stop() {
		if (!BlockOverlay.started) return;
		BlockOverlay.started = false;

		BlockOverlay.endDrag(false);
		BlockOverlay.endPaletteDrag();
		BlockOverlay.pending.forEach((clear) => clear());
		if (BlockOverlay.scrollFrame !== null) cancelAnimationFrame(BlockOverlay.scrollFrame);
		BlockOverlay.scrollFrame = null;
		BlockOverlay.select(null);
		BlockOverlay.setHovered(null);
		document.removeEventListener('pointermove', BlockOverlay.onPointerMove);
		document.removeEventListener('scroll', BlockOverlay.onScroll, { capture: true });
		document.documentElement.removeEventListener('pointerleave', BlockOverlay.onPointerLeave);
		BlockOverlay.els?.bar.parentElement?.remove();
		document.getElementById(BlockOverlay.STYLE_ID)?.remove();
		BlockOverlay.els = null;
	}

	private static onPointerLeave = () => {
		BlockOverlay.lastPointer = null;
		BlockOverlay.setHovered(null);
	};

	/** Scrolling moves blocks under a still pointer without a pointermove */
	private static onScroll = () => {
		if (BlockOverlay.scrollFrame !== null) return;

		BlockOverlay.scrollFrame = requestAnimationFrame(() => {
			BlockOverlay.scrollFrame = null;
			BlockOverlay.rehitTest();
		});
	};

	private static rehitTest() {
		const pointer = BlockOverlay.lastPointer;
		if (!pointer || !BlockOverlay.els || BlockOverlay.drag || BlockOverlay.palette) return;

		const target = document.elementFromPoint(pointer.x, pointer.y);
		if (!target || BlockOverlay.els!.bar.contains(target)) return;

		const hit = ListStore.rowElementFromTarget(target);
		if ((hit?.row ?? null) !== BlockOverlay.lastHitRow) BlockOverlay.setHovered(hit);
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
		const current = BlockOverlay.selected;
		if (data && current?.row.isConnected && BlockOverlay.resolve(data)?.row === current.row) return;

		BlockOverlay.untrack(BlockOverlay.selected);
		BlockOverlay.selected = null;

		const hit = data ? BlockOverlay.resolve(data) : null;
		EditableStore.markInSelection(hit?.row ?? null);

		if (hit) {
			BlockOverlay.selected = BlockOverlay.track(hit, BlockOverlay.els!.selection);
			if (scroll) hit.row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
		} else {
			BlockOverlay.els!.selection.style.display = 'none';
		}

		BlockOverlay.renderBar();
	}

	static getSelectedRow() {
		return BlockOverlay.selected?.row ?? null;
	}

	/** Drops references to rows the site's re-render removed */
	static removeDetached() {
		if (BlockOverlay.hovered && !BlockOverlay.hovered.row.isConnected) BlockOverlay.setHovered(null);
		if (BlockOverlay.lastHitRow && !BlockOverlay.lastHitRow.isConnected) BlockOverlay.lastHitRow = null;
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
				requestAnimationFrame(() => {
					if (row.style.transition === 'none') row.style.transition = previous[i]!.transition;
				});
			});
		};

		// Mutation callbacks run before paint, so the swap from transforms to the real order doesn't flicker
		const observer = new MutationObserver(() => {
			if (list.getRows().map(EditableList.rowId).join() === newRows.join()) clear();
		});

		observer.observe(list.element, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['data-directus-row'],
		});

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
			if (BlockOverlay.barTarget()?.row === hit.row) BlockOverlay.positionBar(rect);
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
		BlockOverlay.lastPointer = { x: event.clientX, y: event.clientY };
		if (BlockOverlay.drag || !(event.target instanceof Element)) return;
		if (BlockOverlay.els!.bar.contains(event.target)) return;

		const hit = ListStore.rowElementFromTarget(event.target);
		if ((hit?.row ?? null) === BlockOverlay.lastHitRow) return;

		BlockOverlay.setHovered(hit);
	};

	private static setHovered(hit: { list: EditableList; row: HTMLElement } | null) {
		BlockOverlay.untrack(BlockOverlay.hovered);
		BlockOverlay.hovered = null;
		BlockOverlay.lastHitRow = hit?.row ?? null;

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

		if (!target || BlockOverlay.drag || BlockOverlay.palette) {
			bar.style.display = 'none';
			return;
		}

		const text = BlockOverlay.labels[target.list.key]?.[EditableList.rowId(target.row)] ?? '';
		const resized = bar.style.display === 'none' || label.textContent !== text;

		label.textContent = text;
		bar.classList.toggle(`${BlockOverlay.PREFIX}-bar-selected`, target === BlockOverlay.selected);
		bar.style.display = '';

		// The bar's size only changes with its label, so it's measured here rather than on every frame
		if (resized || !BlockOverlay.barSize) BlockOverlay.barSize = { width: bar.offsetWidth, height: bar.offsetHeight };

		BlockOverlay.positionBar();
	}

	/**
	 * Docks the bar flush above the block's top-right corner, like Puck, so it doesn't cover the block's
	 * content. With no gap the pointer goes straight from the block onto the bar. Moves inside the block
	 * near the top of the viewport, and leaves with the block when it scrolls away.
	 */
	private static positionBar(measured?: DOMRect) {
		const target = BlockOverlay.barTarget();
		const { bar } = BlockOverlay.els!;
		if (!target || bar.style.display === 'none' || !BlockOverlay.barSize) return;

		const rect = measured ?? target.row.getBoundingClientRect();
		const { width, height } = BlockOverlay.barSize;

		const top =
			rect.top - height >= 4
				? rect.top - height
				: Math.min(Math.max(4, rect.top + 4), rect.bottom - height - 4);

		const left = Math.max(4, rect.right - width);
		const offscreen = rect.bottom < height + 8 || rect.top > window.innerHeight;

		bar.style.visibility = offscreen ? 'hidden' : '';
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
			grip.removeEventListener('lostpointercapture', onPointerCancel);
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
		grip.addEventListener('lostpointercapture', onPointerCancel);
		document.addEventListener('keydown', onKeyDown);
	};

	private static onDuplicateClick = () => {
		const target = BlockOverlay.barTarget();
		if (!target) return;

		BlockOverlay.callbacks?.onDuplicate({ key: target.list.key, row: EditableList.rowId(target.row) });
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

		// All reads before any writes, so each move costs one layout
		const listRect = drag.list.element.getBoundingClientRect();
		const rects = drag.list.getRows().map((row) => row.getBoundingClientRect());
		const gap = nearestGap(drag.axis, getGaps(drag.axis, rects), drag.pointer);

		ghost.style.transform = `translate(${drag.pointer.x + 12}px, ${drag.pointer.y + 12}px)`;
		BlockOverlay.place(zone, listRect);

		// Dropping right before or after itself changes nothing, so don't show a line there
		if (!gap || gap.index === drag.sourceIndex || gap.index === drag.sourceIndex + 1) {
			drag.targetIndex = null;
			line.style.display = 'none';
			return;
		}

		drag.targetIndex = gap.index;
		BlockOverlay.drawLine(drag.axis, gap);
	}

	private static drawLine(axis: Axis, gap: Gap) {
		const { line } = BlockOverlay.els!;
		const length = gap.crossEnd - gap.crossStart;

		line.style.display = '';

		if (axis === 'y') {
			line.style.width = `${length}px`;
			line.style.height = '3px';
			line.style.transform = `translate(${gap.crossStart}px, ${gap.main - 1.5}px)`;
		} else {
			line.style.width = '3px';
			line.style.height = `${length}px`;
			line.style.transform = `translate(${gap.main - 1.5}px, ${gap.crossStart}px)`;
		}
	}

	/**
	 * A block type dragged from the editor's palette. The editor owns the pointer, since the drag starts
	 * outside the frame, and forwards its position here; null ends the drag. The landing spot goes back
	 * through onPaletteTarget.
	 */
	static paletteDrag(data: PaletteDragData) {
		if (!data) {
			BlockOverlay.endPaletteDrag();
			return;
		}

		if (!BlockOverlay.palette) {
			BlockOverlay.palette = { keys: data.keys, pointer: data, target: null, scrollFrame: null };
			document.documentElement.classList.add(BlockOverlay.DRAGGING_CLASS_NAME);
			BlockOverlay.setHovered(null);
			BlockOverlay.autoScroll();
		}

		BlockOverlay.palette.keys = data.keys;
		BlockOverlay.palette.pointer = { x: data.x, y: data.y };
		BlockOverlay.updatePaletteDrag();
	}

	private static updatePaletteDrag() {
		const palette = BlockOverlay.palette;
		if (!palette) return;

		const { zone, line } = BlockOverlay.els!;
		const list = BlockOverlay.paletteList(palette);

		if (!list) {
			zone.style.display = 'none';
			line.style.display = 'none';
			BlockOverlay.setPaletteTarget(null);
			return;
		}

		const listRect = list.element.getBoundingClientRect();
		zone.style.display = '';
		BlockOverlay.place(zone, listRect);

		const axis = getAxis(list.element);
		const rects = list.getRows().map((row) => row.getBoundingClientRect());

		const gap: Gap | null = rects.length
			? nearestGap(axis, getGaps(axis, rects), palette.pointer)
			: { index: 0, main: listRect.top + 2, crossStart: listRect.left, crossEnd: listRect.right };

		if (!gap) {
			line.style.display = 'none';
			BlockOverlay.setPaletteTarget(null);
			return;
		}

		BlockOverlay.drawLine(rects.length ? axis : 'y', gap);
		BlockOverlay.setPaletteTarget({ key: list.key, index: gap.index });
	}

	/** The innermost accepting list under the pointer, or the closest one */
	private static paletteList({ keys, pointer }: PaletteDrag) {
		const lists = ListStore.getItems().filter((list) => keys.includes(list.key) && list.element.isConnected);

		const scored = lists.map((list) => {
			const rect = list.element.getBoundingClientRect();
			const dx = Math.max(rect.left - pointer.x, 0, pointer.x - rect.right);
			const dy = Math.max(rect.top - pointer.y, 0, pointer.y - rect.bottom);
			return { list, distance: Math.hypot(dx, dy), area: rect.width * rect.height };
		});

		scored.sort((a, b) => a.distance - b.distance || a.area - b.area);
		return scored[0]?.list ?? null;
	}

	private static setPaletteTarget(target: PaletteTargetData) {
		const palette = BlockOverlay.palette!;
		if (palette.target?.key === target?.key && palette.target?.index === target?.index) return;

		palette.target = target;
		BlockOverlay.callbacks?.onPaletteTarget(target);
	}

	private static endPaletteDrag() {
		const palette = BlockOverlay.palette;
		if (!palette) return;

		BlockOverlay.palette = null;

		const { line, zone } = BlockOverlay.els!;
		if (palette.scrollFrame !== null) cancelAnimationFrame(palette.scrollFrame);
		document.documentElement.classList.remove(BlockOverlay.DRAGGING_CLASS_NAME);
		line.style.display = 'none';
		zone.style.display = 'none';
		BlockOverlay.renderBar();
	}

	private static autoScroll() {
		const drag = BlockOverlay.drag ?? BlockOverlay.palette;
		if (!drag) return;

		const { y } = drag.pointer;
		const edge = BlockOverlay.AUTOSCROLL_EDGE;
		let delta = 0;

		if (y < edge) delta = -BlockOverlay.AUTOSCROLL_SPEED * (1 - y / edge);
		else if (y > window.innerHeight - edge)
			delta = BlockOverlay.AUTOSCROLL_SPEED * (1 - (window.innerHeight - y) / edge);

		if (delta !== 0) {
			window.scrollBy(0, delta);
			if (BlockOverlay.drag) BlockOverlay.updateDrag();
			else BlockOverlay.updatePaletteDrag();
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

		const duplicate = document.createElement('button');
		duplicate.type = 'button';
		duplicate.className = `${p}-action`;
		duplicate.innerHTML = BlockOverlay.ICON_DUPLICATE;
		duplicate.addEventListener('click', BlockOverlay.onDuplicateClick);

		const remove = document.createElement('button');
		remove.type = 'button';
		remove.className = `${p}-action`;
		remove.innerHTML = BlockOverlay.ICON_DELETE;
		remove.addEventListener('click', BlockOverlay.onRemoveClick);

		const messages = new DirectusFrame().getMessages();
		grip.title = messages?.dragBlock ?? 'Drag to move';
		duplicate.title = messages?.duplicateBlock ?? 'Duplicate';
		duplicate.setAttribute('aria-label', duplicate.title);
		remove.title = messages?.deleteBlock ?? 'Delete';
		remove.setAttribute('aria-label', remove.title);

		bar.append(grip, duplicate, remove);
		container.append(zone, hover, selection, line, bar, ghost);
		OverlayManager.getGlobalOverlay().appendChild(container);

		BlockOverlay.els = { hover, selection, zone, line, ghost, bar, grip, label, duplicate, remove };
	}

	// Material Symbols "drag_indicator", "content_copy", and "delete"
	private static readonly ICON_GRIP = `<svg viewBox="0 -960 960 960" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M360-160q-33 0-56.5-23.5T280-240q0-33 23.5-56.5T360-320q33 0 56.5 23.5T440-240q0 33-23.5 56.5T360-160Zm240 0q-33 0-56.5-23.5T520-240q0-33 23.5-56.5T600-320q33 0 56.5 23.5T680-240q0 33-23.5 56.5T600-160ZM360-400q-33 0-56.5-23.5T280-480q0-33 23.5-56.5T360-560q33 0 56.5 23.5T440-480q0 33-23.5 56.5T360-400Zm240 0q-33 0-56.5-23.5T520-480q0-33 23.5-56.5T600-560q33 0 56.5 23.5T680-480q0 33-23.5 56.5T600-400ZM360-640q-33 0-56.5-23.5T280-720q0-33 23.5-56.5T360-800q33 0 56.5 23.5T440-720q0 33-23.5 56.5T360-640Zm240 0q-33 0-56.5-23.5T520-720q0-33 23.5-56.5T600-800q33 0 56.5 23.5T680-720q0 33-23.5 56.5T600-640Z"/></svg>`;
	private static readonly ICON_DUPLICATE = `<svg viewBox="0 -960 960 960" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M360-240q-33 0-56.5-23.5T280-320v-480q0-33 23.5-56.5T360-880h360q33 0 56.5 23.5T800-800v480q0 33-23.5 56.5T720-240H360Zm0-80h360v-480H360v480ZM200-80q-33 0-56.5-23.5T120-160v-560h80v560h440v80H200Zm160-240v-480 480Z"/></svg>`;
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
				outline: 2px solid ${tint(70)};
				outline-offset: -1px;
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
