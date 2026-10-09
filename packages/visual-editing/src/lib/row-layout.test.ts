import { describe, expect, it } from 'vitest';
import { getAxis, getGaps, getOffsets, nearestGap } from './row-layout.ts';

function rect(left: number, top: number, width: number, height: number) {
	return new DOMRect(left, top, width, height);
}

describe('getGaps / nearestGap', () => {
	const stack = [rect(0, 0, 100, 50), rect(0, 60, 100, 50), rect(0, 120, 100, 50)];

	it('puts gaps at the outer edges and between rows of a vertical list', () => {
		expect(getGaps('y', stack).map((gap) => [gap.index, gap.main])).toEqual([
			[0, 0],
			[1, 55],
			[2, 115],
			[3, 170],
		]);
	});

	it('picks the gap nearest the pointer', () => {
		const gaps = getGaps('y', stack);
		expect(nearestGap('y', gaps, { x: 50, y: 100 })?.index).toBe(2);
		expect(nearestGap('y', gaps, { x: 50, y: 300 })?.index).toBe(3);
	});

	it('splits a wrapping grid into separate gaps per lane', () => {
		// Two columns, two rows
		const grid = [rect(0, 0, 100, 100), rect(120, 0, 100, 100), rect(0, 120, 100, 100), rect(120, 120, 100, 100)];
		const gaps = getGaps('x', grid);

		// Both sides of the wrap get index 2
		expect(gaps.filter((gap) => gap.index === 2)).toHaveLength(2);

		// A pointer in the second lane, left edge, targets the start of that lane
		expect(nearestGap('x', gaps, { x: 5, y: 170 })?.index).toBe(2);

		// Between the two cards of the first lane
		expect(nearestGap('x', gaps, { x: 110, y: 50 })?.index).toBe(1);
	});
});

describe('getOffsets', () => {
	it('stacks rows of different heights in a vertical list, keeping the spacing', () => {
		const rects = [rect(0, 0, 100, 50), rect(0, 60, 100, 100)];
		const offsets = getOffsets('y', rects, ['a', 'b'], ['b', 'a']);

		// b moves to the top; a goes below b plus the 10px gap
		expect(offsets).toEqual([
			{ x: 0, y: 110 },
			{ x: 0, y: -60 },
		]);
	});

	it('returns no movement when the ids changed since the order was made', () => {
		const rects = [rect(0, 0, 100, 50), rect(0, 60, 100, 50)];

		expect(getOffsets('y', rects, ['a', 'b'], ['b', 'c'])).toEqual([
			{ x: 0, y: 0 },
			{ x: 0, y: 0 },
		]);
	});

	it('moves rows into the slot they take over in other layouts', () => {
		const rects = [rect(0, 0, 100, 100), rect(120, 0, 100, 100)];
		const offsets = getOffsets('x', rects, ['a', 'b'], ['b', 'a']);

		expect(offsets).toEqual([
			{ x: 120, y: 0 },
			{ x: -120, y: 0 },
		]);
	});
});

describe('getAxis', () => {
	const element = document.createElement('div');

	it('reads the axis from where the first two rows sit', () => {
		expect(getAxis(element, [rect(0, 0, 100, 100), rect(120, 0, 100, 100)])).toBe('x');
		expect(getAxis(element, [rect(0, 0, 100, 50), rect(0, 60, 100, 50)])).toBe('y');
	});

	it('falls back to the list styles with fewer than two rows', () => {
		element.style.display = 'flex';
		element.style.flexDirection = 'row';
		document.body.appendChild(element);
		expect(getAxis(element, [rect(0, 0, 100, 50)])).toBe('x');
		element.remove();
	});
});
