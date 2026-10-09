/** Layout math for dragging list rows on the site, kept free of DOM side effects so it's easy to test */

export type Axis = 'x' | 'y';
export type Point = { x: number; y: number };
export type Gap = { index: number; main: number; crossStart: number; crossEnd: number };

/** From where the first two rows sit when there are two, since the list's own CSS can mislead (wrappers, row-reverse) */
export function getAxis(element: HTMLElement, rects: DOMRect[] = []): Axis {
	if (rects.length >= 2) {
		const [a, b] = rects as [DOMRect, DOMRect];
		return Math.abs(b.left - a.left) > Math.abs(b.top - a.top) ? 'x' : 'y';
	}

	const style = getComputedStyle(element);

	if (style.display.includes('flex')) return style.flexDirection.startsWith('row') ? 'x' : 'y';

	if (style.display.includes('grid')) {
		return style.gridTemplateColumns.split(' ').filter(Boolean).length > 1 ? 'x' : 'y';
	}

	return 'y';
}

/**
 * Where each row (in current DOM order) has to move to show `newRows`. Vertical lists stack rows
 * by their heights and keep the original spacing; other layouts move rows into the slot they take
 * over, which assumes similarly sized rows (cards in a grid, items in a row).
 */
export function getOffsets(axis: Axis, rects: DOMRect[], ids: string[], newRows: string[]): Point[] {
	const offsets: Point[] = ids.map(() => ({ x: 0, y: 0 }));
	const order = newRows.map((id) => ids.indexOf(id));
	if (!rects.length || order.length !== ids.length || order.includes(-1)) return offsets;

	if (axis === 'y') {
		let cursor = rects[0]!.top;

		order.forEach((from, slot) => {
			const rect = rects[from]!;
			offsets[from] = { x: 0, y: cursor - rect.top };
			const spacing = slot < rects.length - 1 ? rects[slot + 1]!.top - rects[slot]!.bottom : 0;
			cursor += rect.height + spacing;
		});

		return offsets;
	}

	order.forEach((from, slot) => {
		offsets[from] = { x: rects[slot]!.left - rects[from]!.left, y: rects[slot]!.top - rects[from]!.top };
	});

	return offsets;
}

/**
 * Gaps a row can be dropped into, ported from Puck's nearest-gap: one between each pair of rows, plus
 * the outer edges. Where a layout wraps, both sides of the wrap get their own gap with the same index.
 */
export function getGaps(axis: Axis, rects: DOMRect[]): Gap[] {
	const start = (r: DOMRect) => (axis === 'y' ? r.top : r.left);
	const end = (r: DOMRect) => (axis === 'y' ? r.bottom : r.right);
	const crossStart = (r: DOMRect) => (axis === 'y' ? r.left : r.top);
	const crossEnd = (r: DOMRect) => (axis === 'y' ? r.right : r.bottom);

	const gaps: Gap[] = [];

	rects.forEach((rect, i) => {
		if (i === 0) {
			gaps.push({ index: 0, main: start(rect), crossStart: crossStart(rect), crossEnd: crossEnd(rect) });
		} else {
			const prev = rects[i - 1]!;

			if (end(prev) <= start(rect) + 1) {
				gaps.push({
					index: i,
					main: (end(prev) + start(rect)) / 2,
					crossStart: Math.min(crossStart(prev), crossStart(rect)),
					crossEnd: Math.max(crossEnd(prev), crossEnd(rect)),
				});
			} else {
				gaps.push({ index: i, main: end(prev), crossStart: crossStart(prev), crossEnd: crossEnd(prev) });
				gaps.push({ index: i, main: start(rect), crossStart: crossStart(rect), crossEnd: crossEnd(rect) });
			}
		}

		if (i === rects.length - 1) {
			gaps.push({ index: i + 1, main: end(rect), crossStart: crossStart(rect), crossEnd: crossEnd(rect) });
		}
	});

	return gaps;
}

/** A gap in the pointer's lane wins over a geometrically closer one in another lane */
export function nearestGap(axis: Axis, gaps: Gap[], pointer: Point): Gap | null {
	const main = axis === 'y' ? pointer.y : pointer.x;
	const cross = axis === 'y' ? pointer.x : pointer.y;

	const inLane = gaps.filter((gap) => cross >= gap.crossStart && cross <= gap.crossEnd);

	const distance = (gap: Gap) => {
		const crossDistance = cross < gap.crossStart ? gap.crossStart - cross : Math.max(0, cross - gap.crossEnd);
		return Math.hypot(gap.main - main, crossDistance);
	};

	const candidates = inLane.length ? inLane : gaps;
	return candidates.reduce<Gap | null>((best, gap) => (!best || distance(gap) < distance(best) ? gap : best), null);
}
