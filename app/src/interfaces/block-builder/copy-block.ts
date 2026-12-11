import { isObject } from '@directus/utils';
import type { Block } from './types';

/**
 * A copy of a block with new ids for it and for the entries of the lists inside it, like a hero's buttons. An id in
 * a plain object stays, since that's a link to an item elsewhere, like `{ collection: 'testimonials', id }`.
 */
export function copyBlock(block: Block): Block {
	return { ...(renew(structuredClone(block), true) as Block), id: crypto.randomUUID() };
}

function renew(value: unknown, isEntry: boolean): unknown {
	if (Array.isArray(value)) return value.map((entry) => renew(entry, true));
	if (!isObject(value)) return value;

	const result: Record<string, unknown> = {};

	for (const [key, nested] of Object.entries(value)) result[key] = renew(nested, false);

	if (isEntry && 'id' in result) result['id'] = crypto.randomUUID();

	return result;
}
