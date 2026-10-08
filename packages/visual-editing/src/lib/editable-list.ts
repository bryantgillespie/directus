import type { EditableElementOptions, ListConfig, ListData } from './types/index.ts';

export class EditableList {
	static readonly LIST_SELECTOR = '[data-directus-list]';
	static readonly ROW_SELECTOR = '[data-directus-row]';
	private static readonly LIST_DATASET = 'directusList';
	private static readonly ROW_DATASET = 'directusRow';
	private static readonly VALID_KEYS: Array<keyof ListConfig> = ['collection', 'item', 'field'];

	readonly element: HTMLElement;
	readonly key: string;
	readonly config: ListConfig;

	onSaved: EditableElementOptions['onSaved'] = undefined;

	/** `key` should stay the same when the site re-mounts the list, so the editor keeps its selection */
	constructor(element: HTMLElement, key: string = crypto.randomUUID()) {
		this.element = element;
		this.key = key;
		this.config = EditableList.listAttrToObject(element.dataset[EditableList.LIST_DATASET]!);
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

	static rowId(row: HTMLElement) {
		return row.dataset[EditableList.ROW_DATASET]!;
	}

	/** Closest list that owns the given element, skipping the element itself */
	static closestList(element: Element) {
		return element.parentElement?.closest<HTMLElement>(EditableList.LIST_SELECTOR) ?? null;
	}

	isValid() {
		return !!this.config.collection && !!this.config.item && !!this.config.field;
	}

	getRows(): HTMLElement[] {
		return Array.from(this.element.querySelectorAll<HTMLElement>(EditableList.ROW_SELECTOR)).filter(
			(row) => EditableList.closestList(row) === this.element,
		);
	}

	getRow(id: string) {
		return this.getRows().find((row) => EditableList.rowId(row) === id);
	}

	toData(getKey: (element: HTMLElement) => string | undefined): ListData {
		const parentList = EditableList.closestList(this.element);
		const parentRow = this.element.parentElement?.closest<HTMLElement>(EditableList.ROW_SELECTOR);
		const parentKey = parentList ? getKey(parentList) : undefined;

		return {
			key: this.key,
			...this.config,
			rows: this.getRows().map(EditableList.rowId),
			parent:
				parentKey && parentRow && EditableList.closestList(parentRow) === parentList
					? { key: parentKey, row: EditableList.rowId(parentRow) }
					: null,
		};
	}
}
