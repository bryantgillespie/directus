/**
 * Sort values for a list's rows in order. Rows with a fixed sort keep it (draft-created rows with integer
 * keys, which have no id to update them by); the others count up from 1, then step down below a fixed row
 * that follows too closely, so values stay unique and in order. Without fixed rows this is 1..n. Two fixed
 * rows with too little room between them for the rows in between can't be kept apart.
 */
export function assignSorts(fixed: (number | null)[]): number[] {
	const sorts: number[] = [];

	for (const [index, sort] of fixed.entries()) {
		sorts.push(sort ?? (index === 0 ? 1 : sorts[index - 1]! + 1));
	}

	for (let index = fixed.length - 2; index >= 0; index--) {
		if (fixed[index] == null) sorts[index] = Math.min(sorts[index]!, sorts[index + 1]! - 1);
	}

	return sorts;
}
