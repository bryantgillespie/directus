import formatTitle from '@directus/format-title';
import type { DeepPartial, Field } from '@directus/types';
import type { JsonListChange } from '@directus/utils';
import { isPlainObject } from 'lodash-es';

/**
 * Lists inside a JSON field, like a page's blocks in a block builder field. The site names one by a path from the
 * field down through entry ids, e.g. `blocks` or `blocks.<block id>.buttons`, and a field in an entry the same
 * way, e.g. `blocks.<block id>.headline`.
 */

export type JsonEntryType = {
	/** Stands in for a collection wherever the editor names a block type, see `getJsonTypeKey` */
	key: string;
	/** The block type stored on each entry, or null for a plain list (a repeater) whose entries have none */
	type: string | null;
	name: string;
	icon: string;
	template: string | null;
	fields: Field[];
};

export type JsonListDefinition = { types: JsonEntryType[] };

type Step = { id: string; field: string };

const PREFIX = 'json:';

/** The root field and the steps down to the list: `blocks.a.buttons` is `blocks`, then entry `a`'s `buttons` */
export function parseJsonListPath(path: string): { root: string; steps: Step[] } {
	const [root, ...rest] = path.split('.');
	const steps: Step[] = [];

	for (let index = 0; index + 1 < rest.length; index += 2) steps.push({ id: rest[index]!, field: rest[index + 1]! });

	return { root: root!, steps };
}

/** A field of one entry: `blocks.a.headline` is field `headline` of row `a` in list `blocks` */
export function parseJsonFieldPath(path: string): { list: string; row: string; field: string } | null {
	const parts = path.split('.');
	if (parts.length < 3 || parts.length % 2 === 0) return null;

	return { list: parts.slice(0, -2).join('.'), row: parts[parts.length - 2]!, field: parts[parts.length - 1]! };
}

/** The list's change nested up to its root field, e.g. a button change inside its block's update */
export function nestJsonChange(path: string, change: JsonListChange): Record<string, JsonListChange> {
	const { root, steps } = parseJsonListPath(path);
	let nested: JsonListChange = change;

	for (const step of [...steps].reverse()) nested = { update: [{ id: step.id, [step.field]: nested }] };

	return { [root]: nested };
}

/** The entries of the list at `path` in the root field's value, or null when the path doesn't lead to one */
export function getJsonListValue(rootValue: unknown, path: string): Record<string, any>[] | null {
	const { steps } = parseJsonListPath(path);
	let list: unknown = rootValue;

	for (const step of steps) {
		const entry = Array.isArray(list) ? list.find((candidate) => String(candidate?.id) === step.id) : null;
		list = isPlainObject(entry) ? entry[step.field] : null;
	}

	return Array.isArray(list) ? list.filter(isPlainObject) : null;
}

export function isJsonTypeKey(key: string) {
	return key.startsWith(PREFIX);
}

/** `json:<collection>:<path without ids>:<type>`, e.g. `json:pages_json:blocks:hero` or `json:pages_json:blocks.buttons:` */
export function getJsonTypeKey(collection: string, path: string, type: string | null) {
	const { root, steps } = parseJsonListPath(path);
	return `${PREFIX}${collection}:${[root, ...steps.map((step) => step.field)].join('.')}:${type ?? ''}`;
}

/**
 * The entry types a list takes, from the root field's options: a block builder's block types, or a repeater's one
 * kind of entry. A list inside an entry is found through the entry's own type, so the value is needed too.
 */
export function getJsonListDefinition(
	collection: string,
	path: string,
	rootField: DeepPartial<Field> | null | undefined,
	rootValue: unknown,
): JsonListDefinition | null {
	const { root, steps } = parseJsonListPath(path);
	let types = typesOf(collection, root, rootField, rootField?.field ?? root);
	if (!types) return null;

	let list: unknown = rootValue;
	let current = root;

	for (const step of steps) {
		const entry = Array.isArray(list) ? list.find((candidate) => String(candidate?.id) === step.id) : null;
		if (!isPlainObject(entry)) return null;

		const entryType = types.find((candidate) => candidate.type === null || candidate.type === entry.type);
		const field = entryType?.fields.find((candidate) => candidate.field === step.field);
		if (!field) return null;

		current = `${current}.${step.id}.${step.field}`;
		types = typesOf(collection, current, field, step.field);
		if (!types) return null;

		list = entry[step.field];
	}

	return { types };
}

function typesOf(
	collection: string,
	path: string,
	field: DeepPartial<Field> | null | undefined,
	name: string | null,
): JsonEntryType[] | null {
	const options = field?.meta?.options as Record<string, any> | null | undefined;

	if (field?.meta?.interface === 'block-builder') {
		return ((options?.['blocks'] ?? []) as Record<string, any>[])
			.filter((type) => typeof type?.['type'] === 'string' && type['type'])
			.map((type) => ({
				key: getJsonTypeKey(collection, path, type['type']),
				type: type['type'],
				name: type['name'] || formatTitle(type['type']),
				icon: type['icon'] || 'crop_square',
				template: type['template'] ?? null,
				fields: withNames(type['fields']),
			}));
	}

	if (field?.meta?.interface === 'list') {
		const label = typeof options?.['addLabel'] === 'string' ? options['addLabel'].replace(/^Add\s+/i, '') : null;

		return [
			{
				key: getJsonTypeKey(collection, path, null),
				type: null,
				name: label || formatTitle(name ?? field.field ?? ''),
				icon: 'label',
				template: options?.['template'] ?? null,
				fields: withNames(options?.['fields']),
			},
		];
	}

	return null;
}

function withNames(fields: unknown): Field[] {
	if (!Array.isArray(fields)) return [];

	return fields
		.filter((field) => field?.field)
		.map((field) => ({ ...field, name: field.name ?? formatTitle(field.field) })) as Field[];
}
