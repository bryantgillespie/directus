import { describe, expect, test } from 'vitest';
import { assignSorts } from './assign-sorts';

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
