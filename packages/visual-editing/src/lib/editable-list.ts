import type { EditableElementOptions, ListConfig, ListData } from './types/index.ts';

export class EditableList {
	static readonly LIST_SELECTOR = '[data-directus-list]';
	static readonly ROW_SELECTOR = '[data-directus-row]';
	private static readonly LIST_DATASET = 'directusList';
	private static readonly ROW_DATASET = 'directusRow';
	/** Set by the library on rows a draft created, which the site renders with an empty row marker */
	static readonly DRAFT_ROW_DATASET = 'directusDraftRow';
	/** Set by the library on markers inside those rows, whose item the site renders empty */
	static readonly DRAFT_ITEM_DATASET = 'directusDraftItem';
	private static readonly VALID_KEYS: Array<keyof ListConfig> = ['collection', 'item', 'field'];

	private readonly marker: string;
	readonly element: HTMLElement;
	readonly key: string;
	readonly config: ListConfig;

	onSaved: EditableElementOptions['onSaved'] = undefined;

	/** `key` should stay the same when the site re-mounts the list, so the editor keeps its selection */
	constructor(element: HTMLElement, key: string = crypto.randomUUID()) {
		this.element = element;
		this.key = key;
		this.marker = element.dataset[EditableList.LIST_DATASET]!;
		this.config = EditableList.listAttrToObject(this.marker);

		if (isBlank(String(this.config.item ?? ''))) {
			this.config.item = element.dataset[EditableList.DRAFT_ITEM_DATASET] ?? this.config.item;
		}
	}

	hasCurrentMarker() {
		return this.element.dataset[EditableList.LIST_DATASET] === this.marker;
	}

	/** Collection, item, and field, plus a count for the same list rendered more than once */
	static stableKey(config: ListConfig, takenKeys: string[]) {
		const base = `${config.collection}:${config.item}:${config.field}`;
		let index = 0;
		while (takenKeys.includes(`${base}#${index}`)) index++;
		return `${base}#${index}`;
	}

	static query(): HTMLElement[] {
		return Array.from(document.querySelectorAll(EditableList.LIST_SELECTOR));
	}

	static objectToListAttr(config: ListConfig): string {
		return EditableList.VALID_KEYS.map((key) => `${key}:${config[key]}`).join(';');
	}

	static listAttrToObject(str: string): ListConfig {
		const result: Record<string, string> = {};

		for (const pair of str.split(';')) {
			const index = pair.indexOf(':');
			if (index === -1) continue;

			const key = pair.slice(0, index).trim() as keyof ListConfig;
			if (!EditableList.VALID_KEYS.includes(key)) continue;

			result[key] = pair.slice(index + 1).trim();
		}

		return result as ListConfig;
	}

	/** The row's id, or the one assigned to a draft-created row; empty for a row with neither */
	static rowId(row: HTMLElement) {
		const id = row.dataset[EditableList.ROW_DATASET]!;
		return isBlank(id) ? (row.dataset[EditableList.DRAFT_ROW_DATASET] ?? '') : id;
	}

	/** Closest list that owns the given element, skipping the element itself */
	static closestList(element: Element) {
		return element.parentElement?.closest<HTMLElement>(EditableList.LIST_SELECTOR) ?? null;
	}

	/**
	 * A list with no item is still valid inside a row: it belongs to an item the row's block links to
	 * that doesn't exist yet (like a hero's button group), and the editor finds or creates it from the row.
	 */
	isValid() {
		if (!this.config.collection || !this.config.field) return false;
		return !isBlank(String(this.config.item ?? '')) || !!this.parentRow();
	}

	/** The row this list sits in, when that row has an id and belongs to the list just outside this one */
	private parentRow() {
		const parentList = EditableList.closestList(this.element);
		const parentRow = this.element.parentElement?.closest<HTMLElement>(EditableList.ROW_SELECTOR);
		if (!parentList || !parentRow || !EditableList.rowId(parentRow)) return null;
		return EditableList.closestList(parentRow) === parentList ? { list: parentList, row: parentRow } : null;
	}

	/** Every row marker in the list, including draft-created rows that have no id yet */
	getRowElements(): HTMLElement[] {
		return Array.from(this.element.querySelectorAll<HTMLElement>(EditableList.ROW_SELECTOR)).filter(
			(row) => EditableList.closestList(row) === this.element,
		);
	}

	/** Rows with an id; draft-created rows without one are left out of block editing */
	getRows(): HTMLElement[] {
		return this.getRowElements().filter((row) => EditableList.rowId(row) !== '');
	}

	getRow(id: string) {
		return this.getRows().find((row) => EditableList.rowId(row) === id);
	}

	toData(getKey: (element: HTMLElement) => string | undefined): ListData {
		const parent = this.parentRow();
		const parentKey = parent ? getKey(parent.list) : undefined;

		return {
			key: this.key,
			...this.config,
			rows: this.getRows().map(EditableList.rowId),
			parent: parent && parentKey ? { key: parentKey, row: EditableList.rowId(parent.row) } : null,
		};
	}
}

/** Sites render a missing id as an empty value or the string "null" */
export function isBlank(value: string | undefined) {
	return value === undefined || value.trim() === '' || value.trim() === 'null';
}
