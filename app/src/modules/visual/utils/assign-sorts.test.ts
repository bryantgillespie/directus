import { describe, expect, test } from 'vitest';
import { assignSorts, insertPosition } from './assign-sorts';

describe('assignSorts', () => {
	test('numbers rows from 1 when none are fixed', () => {
		expect(assignSorts([null, null, null])).toEqual([1, 2, 3]);
	});

	test('keeps fixed rows and numbers the others around them', () => {
		expect(assignSorts([null, 5, null])).toEqual([1, 5, 6]);
	});

	test('steps rows down below a fixed row that follows too closely', () => {
		expect(assignSorts([null, null, null, 2])).toEqual([-1, 0, 1, 2]);
	});

	test('numbers rows after a fixed row from its sort', () => {
		expect(assignSorts([null, 1, null, null])).toEqual([0, 1, 2, 3]);
	});
});

describe('insertPosition', () => {
	test('goes before the visible row it was dropped in front of, past hidden rows before it', () => {
		expect(insertPosition(['a', 'h', 'b'], ['a', 'b'], 1)).toBe(2);
	});

	test('goes after the last visible row when dropped at the end', () => {
		expect(insertPosition(['a', 'b', 'h'], ['a', 'b'], 2)).toBe(2);
	});

	test('skips an anchor removed since the site rendered', () => {
		expect(insertPosition(['a', 'c'], ['a', 'b', 'c'], 1)).toBe(1);
	});

	test('lands after the row before when every later row is gone', () => {
		expect(insertPosition(['a', 'h'], ['a', 'b'], 1)).toBe(1);
	});

	test('starts an empty list at the top', () => {
		expect(insertPosition([{ sort: 1 }], [], 0)).toBe(0);
	});
});
