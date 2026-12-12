import { DirectusFrame } from './directus-frame.ts';
import { EditableList } from './editable-list.ts';
import { EditableStore } from './editable-store.ts';
import { ListStore } from './list-store.ts';
import { OverlayManager } from './overlay-manager.ts';
import { RectTracker } from './rect-tracker.ts';
import { type Axis, type Gap, getAxis, getGaps, getOffsets, nearestGap, type Point } from './row-layout.ts';
import type { MoveRowData, PaletteDragData, PaletteTargetData, RowLabelsData, RowRef } from './types/index.ts';
import { UiScale } from './ui-scale.ts';

type Tracked = { list: EditableList; row: HTMLElement; unobserve: () => void };

type Drag = {
	list: EditableList;
	row: HTMLElement;
	rowId: string;
	axis: Axis;
	pointer: Point;
	/** Gap index among the visible rows, in the order they show */
	targetIndex: number | null;
	previousOpacity: string;
	scroller: HTMLElement | null;
	scrollFrame: number | null;
	stopPolling: () => void;
};

type PaletteDrag = {
	keys: string[];
	pointer: Point;
	target: PaletteTargetData;
	listKey: string | null;
	scroller: HTMLElement | null;
	scrollFrame: number | null;
	stopPolling: () => void;
};

/** A drop the site hasn't re-rendered yet, shown with transforms */
type PendingOrder = { rows: string[]; element: HTMLElement; clear: () => void };

type Callbacks = {
	onMove: (data: MoveRowData) => void;
	onSelect: (data: RowRef | null) => void;
	onRemove: (data: RowRef) => void;
	onDuplicate: (data: RowRef) => void;
	/** Puts the block into the AI assistant's context; the button shows only when the editor has AI */
	onAddToContext?: (data: RowRef) => void;
	onPaletteTarget: (data: PaletteTargetData) => void;
	/** The spot for the release's position, so the editor doesn't drop at one reported a frame earlier */
	onPaletteDrop?: (data: PaletteTargetData) => void;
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
	private static readonly HOVER_HOLD_MS = 200;
	/** How far outside its list a dragged block can go and still drop */
	private static readonly DROP_MARGIN = 48;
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
		ai: HTMLButtonElement;
		duplicate: HTMLButtonElement;
		remove: HTMLButtonElement;
	} | null = null;

	private static hovered: Tracked | null = null;
	private static selected: Tracked | null = null;
	private static cleanupGrip: (() => void) | null = null;
	private static drag: Drag | null = null;
	private static lastPointer: Point | null = null;
	private static barSize: { width: number; height: number } | null = null;
	/** What the bar showed when last measured, since its size only changes with it */
	private static barContent = '';
	private static scrollFrame: number | null = null;
	/** The row last hit-tested, which differs from `hovered` over the selected row */
	private static lastHitRow: HTMLElement | null = null;
	private static palette: PaletteDrag | null = null;
	/** Where the pointer last was inside the bar's block, the tip of the safe triangle up to the bar */
	private static barApex: Point | null = null;
	private static guardTimer: ReturnType<typeof setTimeout> | null = null;
	private static pending = new Map<string, PendingOrder>();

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
		BlockOverlay.cleanupGrip?.();

		BlockOverlay.endDrag(false);
		BlockOverlay.endPaletteDrag();
		BlockOverlay.pending.forEach((entry) => entry.clear());
		if (BlockOverlay.scrollFrame !== null) cancelAnimationFrame(BlockOverlay.scrollFrame);
		BlockOverlay.scrollFrame = null;
		BlockOverlay.clearGuard();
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
		if (BlockOverlay.els) BlockOverlay.renderBar();
	}

	/** Keeps the bar the editor's size after its zoom changed (see UiScale) */
	static rescale() {
		BlockOverlay.positionBar();
	}

	/** Drops chrome from blocks in lists the editor can't edit */
	static refreshCapabilities() {
		if (!BlockOverlay.els) return;

		const { hovered, selected } = BlockOverlay;
		if (hovered && !ListStore.getCapabilities(hovered.list)) BlockOverlay.setHovered(null);
		if (selected && !ListStore.getCapabilities(selected.list)) BlockOverlay.select(null);
		BlockOverlay.renderBar();
	}

	/** Hover coming from the editor's outline */
	static hover(data: RowRef | null) {
		if (!BlockOverlay.els || BlockOverlay.drag) return;
		BlockOverlay.setHovered(data ? BlockOverlay.resolve(data) : null);
	}

	static select(data: RowRef | null, scroll = true) {
		if (!BlockOverlay.els) return;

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

	/**
	 * Drops references to rows the site's re-render removed. A selected row the site re-mounted stays
	 * selected; one that's gone is deselected in the editor too. Runs after lists are re-registered.
	 */
	static removeDetached() {
		if (!BlockOverlay.els) return;

		BlockOverlay.pending.forEach((entry) => {
			if (!entry.element.isConnected) entry.clear();
		});

		if (BlockOverlay.hovered && !BlockOverlay.hovered.row.isConnected) BlockOverlay.setHovered(null);
		if (BlockOverlay.lastHitRow && !BlockOverlay.lastHitRow.isConnected) BlockOverlay.lastHitRow = null;

		const selected = BlockOverlay.selected;

		if (selected && !selected.row.isConnected) {
			const data = { key: selected.list.key, row: EditableList.rowId(selected.row) };
			const remounted = BlockOverlay.resolve(data);

			BlockOverlay.select(remounted ? data : null, false);
			if (!remounted) BlockOverlay.callbacks?.onSelect(null);
		}
	}

	/** Shows a new order right away, e.g. after a drop or a reorder in the editor's outline */
	static applyOrder({ key, rows: newRows }: MoveRowData) {
		const list = ListStore.getItemByKey(key);
		if (!list) return;

		BlockOverlay.pending.get(key)?.clear();

		const rows = list.getRows();
		const ids = rows.map(EditableList.rowId);
		if (ids.join() === newRows.join()) return;

		// The site re-rendered with different rows since the order was made, so there's nothing to animate
		if (ids.length !== newRows.length || newRows.some((id) => !ids.includes(id))) return;

		// Rows the site hides have no box, and would throw off where the others land
		const measured = rows
			.map((row) => ({ row, rect: row.getBoundingClientRect() }))
			.filter(({ rect }) => rect.width > 0 || rect.height > 0);

		const shown = measured.map(({ row }) => row);
		const shownIds = shown.map(EditableList.rowId);
		const rects = measured.map(({ rect }) => rect);

		const offsets = getOffsets(
			getAxis(list.element, rects),
			rects,
			shownIds,
			newRows.filter((id) => shownIds.includes(id)),
		);

		const previous = shown.map((row) => ({ transform: row.style.transform, transition: row.style.transition }));

		shown.forEach((row, i) => {
			row.style.transition = BlockOverlay.TRANSITION;
			row.style.transform = `translate(${offsets[i]!.x}px, ${offsets[i]!.y}px)`;
		});

		const clear = () => {
			observer.disconnect();
			clearTimeout(timeout);
			BlockOverlay.pending.delete(key);

			shown.forEach((row, i) => {
				row.style.transition = 'none';
				row.style.transform = previous[i]!.transform;

				// Restore after the frame so clearing doesn't animate back
				requestAnimationFrame(() => {
					if (row.style.transition === 'none') row.style.transition = previous[i]!.transition;
				});
			});
		};

		// Mutation callbacks run before paint, so the swap from transforms to the real order doesn't flicker.
		// Any other change to the rows (a collaborator's move or insert) means the dropped order won't show
		// as such, so the transforms go rather than leave rows drawn out of place.
		const dropped = ids.join();

		const observer = new MutationObserver(() => {
			const current = list.getRows().map(EditableList.rowId).join();
			if (current !== dropped) clear();
		});

		observer.observe(list.element, {
			childList: true,
			subtree: true,
			attributes: true,
			// New draft rows only get their id once the library stamps them
			attributeFilter: ['data-directus-row', 'data-directus-draft-row'],
		});

		// If the save fails or the site never re-renders, fall back to the original order
		const timeout = setTimeout(clear, BlockOverlay.SETTLE_TIMEOUT);

		BlockOverlay.pending.set(key, { rows: newRows, element: list.element, clear });
	}

	private static resolve({ key, row }: RowRef) {
		const list = ListStore.getItemByKey(key);
		if (!list || !ListStore.getCapabilities(list)) return null;

		const element = list.getRow(row);
		return element ? { list, row: element } : null;
	}

	/** Rows in the order they show, which is the dropped order while the site hasn't re-rendered yet */
	private static orderedRows(list: EditableList) {
		const rows = list.getRows();
		const order = BlockOverlay.pending.get(list.key)?.rows;
		if (!order) return rows;

		const byId = new Map(rows.map((row) => [EditableList.rowId(row), row]));
		const ordered = order.flatMap((id) => byId.get(id) ?? []);
		return ordered.length === rows.length ? ordered : rows;
	}

	/** All row ids in order, plus the rows the site shows (not display: none) with their rects */
	private static layout(list: EditableList) {
		const rows = BlockOverlay.orderedRows(list);

		const visible = rows
			.map((row) => ({ row, rect: row.getBoundingClientRect() }))
			.filter(({ rect }) => rect.width > 0 || rect.height > 0);

		return {
			ids: rows.map(EditableList.rowId),
			visibleIds: visible.map(({ row }) => EditableList.rowId(row)),
			rects: visible.map(({ rect }) => rect),
		};
	}

	private static track(hit: { list: EditableList; row: HTMLElement }, frame: HTMLElement): Tracked {
		const update = (rect: DOMRect) => {
			BlockOverlay.place(frame, rect);
			if (BlockOverlay.barTarget()?.row === hit.row) BlockOverlay.positionBar(rect);
		};

		frame.style.display = '';
		const unobserve = RectTracker.observe(hit.row, update);

		return { ...hit, unobserve };
	}

	private static untrack(tracked: Tracked | null) {
		tracked?.unobserve();
	}

	private static onPointerMove = (event: PointerEvent) => {
		const point = { x: event.clientX, y: event.clientY };
		BlockOverlay.lastPointer = point;
		if (BlockOverlay.drag || !(event.target instanceof Element)) return;
		if (BlockOverlay.els!.bar.contains(event.target)) return;

		const hit = ListStore.rowElementFromTarget(event.target);
		const row = hit?.row ?? null;
		if (row && row === BlockOverlay.barTarget()?.row) BlockOverlay.barApex = point;
		if (row === BlockOverlay.lastHitRow) return;

		if (BlockOverlay.isHeadingToBar(point)) {
			BlockOverlay.holdHover();
			return;
		}

		BlockOverlay.setHovered(hit);
	};

	/**
	 * The bar sits over the block above, so a diagonal move from a block up to its bar crosses that
	 * neighbor. While the pointer is inside the triangle between where it left the block and the bar's
	 * top edge, the hover stays put (the menu-aim pattern).
	 */
	private static isHeadingToBar(point: Point) {
		const apex = BlockOverlay.barApex;
		const { bar } = BlockOverlay.els!;
		if (!apex || bar.style.display === 'none' || bar.style.visibility === 'hidden') return false;

		const { left, right, top } = bar.getBoundingClientRect();
		return isInTriangle(point, apex, { x: left, y: top }, { x: right, y: top });
	}

	/** Drops the hold once the pointer rests outside the bar, so a pause on the neighbor still hovers it */
	private static holdHover() {
		if (BlockOverlay.guardTimer !== null) clearTimeout(BlockOverlay.guardTimer);

		BlockOverlay.guardTimer = setTimeout(() => {
			BlockOverlay.guardTimer = null;
			BlockOverlay.barApex = null;
			BlockOverlay.rehitTest();
		}, BlockOverlay.HOVER_HOLD_MS);
	}

	private static clearGuard() {
		if (BlockOverlay.guardTimer !== null) clearTimeout(BlockOverlay.guardTimer);
		BlockOverlay.guardTimer = null;
		BlockOverlay.barApex = null;
	}

	private static setHovered(hit: { list: EditableList; row: HTMLElement } | null) {
		BlockOverlay.clearGuard();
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
		const { bar, label, ai, duplicate, remove } = BlockOverlay.els!;
		const target = BlockOverlay.barTarget();

		if (!target || BlockOverlay.drag || BlockOverlay.palette) {
			bar.style.display = 'none';
			return;
		}

		const text = BlockOverlay.labels[target.list.key]?.[EditableList.rowId(target.row)] ?? '';
		const capabilities = ListStore.getCapabilities(target.list);
		const showAi = Boolean(BlockOverlay.callbacks?.onAddToContext && new DirectusFrame().isAiEnabled());
		const content = JSON.stringify([text, capabilities, showAi]);
		const resized = bar.style.display === 'none' || BlockOverlay.barContent !== content;

		label.textContent = text;
		bar.classList.toggle(`${BlockOverlay.PREFIX}-bar-selected`, target === BlockOverlay.selected);
		bar.classList.toggle(`${BlockOverlay.PREFIX}-bar-static`, !capabilities?.move);
		ai.style.display = showAi ? '' : 'none';
		duplicate.style.display = capabilities?.duplicate ? '' : 'none';
		remove.style.display = capabilities?.remove ? '' : 'none';
		bar.style.display = '';

		// The bar's size only changes with what it shows, so it's measured here rather than on every frame
		if (resized || !BlockOverlay.barSize) {
			BlockOverlay.barContent = content;
			BlockOverlay.barSize = { width: bar.offsetWidth, height: bar.offsetHeight };
		}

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
		const scale = UiScale.value;
		const width = BlockOverlay.barSize.width * scale;
		const height = BlockOverlay.barSize.height * scale;
		const gap = 4 * scale;

		const top =
			rect.top - height >= gap
				? rect.top - height
				: Math.min(Math.max(gap, rect.top + gap), rect.bottom - height - gap);

		const left = Math.max(gap, Math.min(rect.right - width, window.innerWidth - width - gap));
		const offscreen = rect.bottom < height + 2 * gap || rect.top > window.innerHeight;

		bar.style.visibility = offscreen ? 'hidden' : '';
		bar.style.transform = `translate(${left}px, ${top}px) scale(${scale})`;
	}

	private static place(element: HTMLElement, rect: DOMRect) {
		element.style.width = `${rect.width}px`;
		element.style.height = `${rect.height}px`;
		element.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
	}

	private static onGripPointerDown = (event: PointerEvent) => {
		const target = BlockOverlay.barTarget();
		if (event.button !== 0 || !target || BlockOverlay.cleanupGrip) return;
		event.preventDefault();

		const { list, row } = target;
		const start = { x: event.clientX, y: event.clientY };
		const grip = BlockOverlay.els!.grip;
		const canMove = !!ListStore.getCapabilities(list)?.move;
		let cancelled = false;

		grip.setPointerCapture(event.pointerId);

		const cleanup = () => {
			BlockOverlay.cleanupGrip = null;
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
				if (!canMove || Math.hypot(pointer.x - start.x, pointer.y - start.y) < BlockOverlay.DRAG_THRESHOLD) return;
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

		BlockOverlay.cleanupGrip = cleanup;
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

	private static onAiClick = () => {
		const target = BlockOverlay.barTarget();
		if (!target) return;

		BlockOverlay.callbacks?.onAddToContext?.({ key: target.list.key, row: EditableList.rowId(target.row) });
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
			axis: getAxis(list.element, BlockOverlay.layout(list).rects),
			pointer,
			targetIndex: null,
			previousOpacity: row.style.opacity,
			scroller: scrollParent(list.element),
			scrollFrame: null,
			stopPolling: RectTracker.poll(),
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
		const { visibleIds, rects } = BlockOverlay.layout(drag.list);
		const sourceIndex = visibleIds.indexOf(drag.rowId);

		// Dragged well away from its list, a release cancels instead of dropping at the nearest spot
		const outside = distanceOutside(listRect, drag.pointer) > BlockOverlay.DROP_MARGIN;
		const gap = outside || sourceIndex === -1 ? null : nearestGap(drag.axis, getGaps(drag.axis, rects), drag.pointer);

		const scale = UiScale.value;
		ghost.style.transform = `translate(${drag.pointer.x + 12 * scale}px, ${drag.pointer.y + 12 * scale}px) scale(${scale})`;
		BlockOverlay.place(zone, listRect);

		// Dropping right before or after itself changes nothing, so don't show a line there
		if (!gap || gap.index === sourceIndex || gap.index === sourceIndex + 1) {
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
	/** A drag is in flight, which a re-render would pull its rows out from under */
	static get dragging() {
		return !!BlockOverlay.drag || !!BlockOverlay.palette;
	}

	static paletteDrag(data: PaletteDragData) {
		if (!BlockOverlay.els) return;

		if (!data) {
			BlockOverlay.endPaletteDrag();
			return;
		}

		if (!BlockOverlay.palette) {
			BlockOverlay.palette = {
				keys: data.keys,
				pointer: data,
				target: null,
				listKey: null,
				scroller: null,
				scrollFrame: null,
				stopPolling: RectTracker.poll(),
			};

			document.documentElement.classList.add(BlockOverlay.DRAGGING_CLASS_NAME);
			BlockOverlay.setHovered(null);
			BlockOverlay.autoScroll();
		}

		BlockOverlay.palette.keys = data.keys;
		BlockOverlay.palette.pointer = { x: data.x, y: data.y };
		BlockOverlay.updatePaletteDrag();

		if (data.drop) {
			BlockOverlay.callbacks?.onPaletteDrop?.(BlockOverlay.palette.target);
			BlockOverlay.endPaletteDrag();
		}
	}

	private static updatePaletteDrag() {
		const palette = BlockOverlay.palette;
		if (!palette) return;

		const { zone, line } = BlockOverlay.els!;
		const { x, y } = palette.pointer;

		// Back over the editor's panels, outside the frame, a release adds nothing
		const inFrame = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
		const list = inFrame ? BlockOverlay.paletteList(palette) : null;

		if (list?.key !== palette.listKey) {
			palette.listKey = list?.key ?? null;
			palette.scroller = list ? scrollParent(list.element) : null;
		}

		if (!list) {
			zone.style.display = 'none';
			line.style.display = 'none';
			BlockOverlay.setPaletteTarget(null);
			return;
		}

		const listRect = list.element.getBoundingClientRect();
		zone.style.display = '';
		BlockOverlay.place(zone, listRect);

		const { ids, visibleIds, rects } = BlockOverlay.layout(list);
		const axis = getAxis(list.element, rects);

		const gap: Gap | null = rects.length
			? nearestGap(axis, getGaps(axis, rects), palette.pointer)
			: { index: 0, main: listRect.top + 2, crossStart: listRect.left, crossEnd: listRect.right };

		if (!gap) {
			line.style.display = 'none';
			BlockOverlay.setPaletteTarget(null);
			return;
		}

		BlockOverlay.drawLine(rects.length ? axis : 'y', gap);
		BlockOverlay.setPaletteTarget({ key: list.key, index: toFullIndex(ids, visibleIds, gap.index) });
	}

	/** The innermost accepting list under the pointer, or the closest one */
	private static paletteList({ keys, pointer }: PaletteDrag) {
		const lists = ListStore.getItems().filter((list) => keys.includes(list.key) && list.element.isConnected);

		// Lists the site hides (e.g. a mobile-only copy) have no size and can't take a drop
		const scored = lists
			.map((list) => {
				const rect = list.element.getBoundingClientRect();
				return { list, distance: distanceOutside(rect, pointer), area: rect.width * rect.height };
			})
			.filter(({ area }) => area > 0);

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

		BlockOverlay.setPaletteTarget(null);
		BlockOverlay.palette = null;

		const { line, zone } = BlockOverlay.els!;
		if (palette.scrollFrame !== null) cancelAnimationFrame(palette.scrollFrame);
		palette.stopPolling();
		document.documentElement.classList.remove(BlockOverlay.DRAGGING_CLASS_NAME);
		line.style.display = 'none';
		zone.style.display = 'none';
		BlockOverlay.renderBar();
	}

	private static autoScroll() {
		const drag = BlockOverlay.drag ?? BlockOverlay.palette;
		if (!drag) return;

		const { x, y } = drag.pointer;
		const edge = BlockOverlay.AUTOSCROLL_EDGE;
		const scrollerRect = drag.scroller?.getBoundingClientRect();
		const top = Math.max(0, scrollerRect?.top ?? 0);
		const bottom = Math.min(window.innerHeight, scrollerRect?.bottom ?? window.innerHeight);
		// A palette drag over the editor's panels, outside the frame, shouldn't scroll the page
		const outsideFrame = !!BlockOverlay.palette && (x < 0 || x > window.innerWidth || y < 0 || y > window.innerHeight);
		let delta = 0;

		if (outsideFrame) delta = 0;
		else if (y < top + edge) delta = -BlockOverlay.AUTOSCROLL_SPEED * Math.min(1, 1 - (y - top) / edge);
		else if (y > bottom - edge) delta = BlockOverlay.AUTOSCROLL_SPEED * Math.min(1, 1 - (bottom - y) / edge);

		if (delta !== 0) {
			(drag.scroller ?? window).scrollBy(0, delta);
			if (BlockOverlay.drag) BlockOverlay.updateDrag();
			else BlockOverlay.updatePaletteDrag();
		}

		drag.scrollFrame = requestAnimationFrame(BlockOverlay.autoScroll);
	}

	private static endDrag(commit: boolean) {
		const drag = BlockOverlay.drag;
		if (!drag) return;

		if (commit) BlockOverlay.updateDrag();
		BlockOverlay.drag = null;

		const { line, ghost, zone } = BlockOverlay.els!;

		if (drag.scrollFrame !== null) cancelAnimationFrame(drag.scrollFrame);
		drag.stopPolling();
		drag.row.style.opacity = drag.previousOpacity;
		document.documentElement.classList.remove(BlockOverlay.DRAGGING_CLASS_NAME);
		line.style.display = 'none';
		ghost.style.display = 'none';
		zone.style.display = 'none';

		const data = { key: drag.list.key, row: drag.rowId };

		// Built from the rows as they are now, by id, since the site may have re-rendered mid-drag
		if (commit && drag.targetIndex !== null) {
			const { ids, visibleIds } = BlockOverlay.layout(drag.list);
			const source = ids.indexOf(drag.rowId);
			const target = toFullIndex(ids, visibleIds, drag.targetIndex);

			if (source !== -1) {
				const rows = ids.filter((id) => id !== drag.rowId);
				rows.splice(target > source ? target - 1 : target, 0, drag.rowId);

				const move = { key: drag.list.key, rows };
				BlockOverlay.applyOrder(move);
				BlockOverlay.callbacks?.onMove(move);
			}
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

		const ai = document.createElement('button');
		ai.type = 'button';
		ai.className = `${p}-action`;
		ai.innerHTML = BlockOverlay.ICON_AI;
		ai.addEventListener('click', BlockOverlay.onAiClick);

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
		ai.title = messages?.addToContext ?? 'Add to AI context';
		ai.setAttribute('aria-label', ai.title);
		duplicate.title = messages?.duplicateBlock ?? 'Duplicate';
		duplicate.setAttribute('aria-label', duplicate.title);
		remove.title = messages?.deleteBlock ?? 'Delete';
		remove.setAttribute('aria-label', remove.title);

		bar.append(grip, ai, duplicate, remove);
		container.append(zone, hover, selection, line, bar, ghost);
		OverlayManager.getGlobalOverlay().appendChild(container);

		BlockOverlay.els = { hover, selection, zone, line, ghost, bar, grip, label, ai, duplicate, remove };
	}

	// Material Symbols "drag_indicator", "content_copy", and "delete"
	private static readonly ICON_GRIP = `<svg viewBox="0 -960 960 960" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M360-160q-33 0-56.5-23.5T280-240q0-33 23.5-56.5T360-320q33 0 56.5 23.5T440-240q0 33-23.5 56.5T360-160Zm240 0q-33 0-56.5-23.5T520-240q0-33 23.5-56.5T600-320q33 0 56.5 23.5T680-240q0 33-23.5 56.5T600-160ZM360-400q-33 0-56.5-23.5T280-480q0-33 23.5-56.5T360-560q33 0 56.5 23.5T440-480q0 33-23.5 56.5T360-400Zm240 0q-33 0-56.5-23.5T520-480q0-33 23.5-56.5T600-560q33 0 56.5 23.5T680-480q0 33-23.5 56.5T600-400ZM360-640q-33 0-56.5-23.5T280-720q0-33 23.5-56.5T360-800q33 0 56.5 23.5T440-720q0 33-23.5 56.5T360-640Zm240 0q-33 0-56.5-23.5T520-720q0-33 23.5-56.5T600-800q33 0 56.5 23.5T680-720q0 33-23.5 56.5T600-640Z"/></svg>`;
	private static readonly ICON_AI = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M10 14.175L11 12l2.175-1L11 10l-1-2.175L9 10l-2.175 1L9 12l1 2.175ZM10 19l-2.5-5.5L2 11l5.5-2.5L10 3l2.5 5.5L18 11l-5.5 2.5L10 19Zm8 2l-1.25-2.75L14 17l2.75-1.25L18 13l1.25 2.75L22 17l-2.75 1.25L18 21Zm-8-10Z"/></svg>`;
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
				transform-origin: 0 0;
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
			.${p}-label {
				max-width: 200px;
				overflow: hidden;
				text-overflow: ellipsis;
			}
			.${p}-label:empty {
				display: none;
			}
			.${p}-bar-static .${p}-grip {
				cursor: default;
			}
			.${p}-bar-static .${p}-grip svg {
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

function isInTriangle(p: Point, a: Point, b: Point, c: Point) {
	const side = (from: Point, to: Point) => (to.x - from.x) * (p.y - from.y) - (to.y - from.y) * (p.x - from.x);
	const ab = side(a, b);
	const bc = side(b, c);
	const ca = side(c, a);

	return (ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0);
}

/** How far a point is outside a rect, 0 when inside */
function distanceOutside(rect: DOMRect, point: Point) {
	const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
	const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
	return Math.hypot(dx, dy);
}

/** Turns a gap among the visible rows into an index in the full list, hidden rows included */
function toFullIndex(ids: string[], visibleIds: string[], index: number) {
	if (!visibleIds.length) return ids.length;
	if (index < visibleIds.length) return ids.indexOf(visibleIds[index]!);
	return ids.indexOf(visibleIds[visibleIds.length - 1]!) + 1;
}

function scrollParent(element: HTMLElement) {
	for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
		const { overflowY } = getComputedStyle(parent);
		if (/auto|scroll|overlay/.test(overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
	}

	return null;
}
