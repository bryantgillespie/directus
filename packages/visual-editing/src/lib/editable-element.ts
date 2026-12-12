import observeRect from '@reach/observe-rect';
import { DirectusFrame } from './directus-frame.ts';
import { EditableList, isBlank } from './editable-list.ts';
import { EditableStore } from './editable-store.ts';
import { ListStore } from './list-store.ts';
import { OverlayElement } from './overlay-element.ts';
import type { EditableElementOptions, EditConfig, EditConfigStrict } from './types/index.ts';

export class EditableElement {
	private static readonly DATASET = 'directus';
	private static readonly DATA_ATTRIBUTE_VALID_KEYS: Array<keyof EditConfig> = ['collection', 'item', 'fields', 'mode'];

	private activated = false;
	private optionsWritable = true;
	private customClass: string | undefined = undefined;

	private readonly marker: string;
	readonly element: HTMLElement;
	readonly key: string; // A unique key to identify editable elements – not to be confused with the primary key
	readonly editConfig: EditConfigStrict;

	rectObserver?: { observe(): void; unobserve(): void } | undefined;
	overlayElement?: OverlayElement | undefined;

	rect?: DOMRect;
	/** Inside a block row, which has no field overlay */
	inRow = false;
	hover = false;
	disabled = false;
	onSaved: EditableElementOptions['onSaved'] = undefined;
	/** Set by the editor for single plain text fields, which can be edited in place */
	inline = false;

	/** Text shown before a preview replaced it, so a cancelled edit can restore it */
	private previewOriginal: string | null = null;
	/** The text the preview put in, to tell whether a re-render has replaced it since */
	private previewValue: string | null = null;

	private boundMouseenter?: ((e: MouseEvent) => void) | undefined;
	private boundMouseleave?: ((e: MouseEvent) => void) | undefined;

	constructor(element: HTMLElement) {
		this.element = element;
		this.key = crypto.randomUUID();
		this.marker = element.dataset[EditableElement.DATASET]!;
		this.editConfig = EditableElement.editAttrToObject(this.marker);

		if (isBlank(String(this.editConfig.item ?? ''))) {
			this.editConfig.item = element.dataset[EditableList.DRAFT_ITEM_DATASET] ?? this.editConfig.item;
		}
	}

	hasCurrentMarker() {
		return this.element.dataset[EditableElement.DATASET] === this.marker;
	}

	activate() {
		if (this.activated) return;
		this.activated = true;

		// Fields in blocks are edited through the block chrome, so they skip the overlay, its hover
		// listeners, and its per-frame position tracking entirely
		this.inRow = new DirectusFrame().isBlocksEnabled() && !!ListStore.rowElementFromTarget(this.element);
		if (this.inRow) return;

		this.boundMouseenter = this.onMouseenter.bind(this);
		this.boundMouseleave = this.onMouseleave.bind(this);
		this.element.addEventListener('mouseenter', this.boundMouseenter);
		this.element.addEventListener('mouseleave', this.boundMouseleave);

		this.rect = this.element.getBoundingClientRect();
		this.overlayElement = new OverlayElement();
		this.overlayElement.setCustomClass(this.customClass);
		this.overlayElement.updateRect(this.rect);
		this.overlayElement.editButton.addEventListener('click', this.edit.bind(this));
		this.overlayElement.aiButton?.addEventListener('click', this.onClickAddToContext.bind(this));

		// @ts-expect-error
		this.rectObserver = observeRect(this.element, this.onObserveRect.bind(this));
		this.rectObserver!.observe();
	}

	static query(elements: HTMLElement | HTMLElement[] | undefined | null) {
		if (!elements) return Array.from(document.querySelectorAll(`[data-${EditableElement.DATASET}]`)) as HTMLElement[];

		const elementsArray = Array.isArray(elements) ? elements : [elements];
		return elementsArray
			.filter((element) => element instanceof HTMLElement)
			.flatMap((element) => {
				if (element.dataset[EditableElement.DATASET] !== undefined) return element;
				const childrenElements = Array.from(element.querySelectorAll(`[data-${EditableElement.DATASET}]`));
				return childrenElements as HTMLElement[];
			})
			.filter((element) => element !== null);
	}

	static objectToEditAttr(editConfig: EditConfig): string {
		const dataAttr: string[] = [];

		for (const [key, value] of Object.entries(editConfig)) {
			if (!EditableElement.validEditConfigKey(key as keyof EditConfig)) continue;

			if (key === 'fields' && Array.isArray(value)) {
				dataAttr.push(`${key}:${value.join(',')}`);
			} else {
				dataAttr.push(`${key}:${value}`);
			}
		}

		return dataAttr.join(';');
	}

	private static editAttrToObject(str: string) {
		const pairs = str.split(';');
		const result: Record<string, any> = {};

		pairs.forEach((pair) => {
			const keyValue = pair.split(':');
			if (keyValue[0] === undefined || keyValue?.[1] === undefined) return;

			const key = keyValue[0].trim() as keyof EditConfig;
			if (!EditableElement.validEditConfigKey(key)) return;

			const value = keyValue[1];

			if (key === 'fields') {
				result['fields'] = value.split(',').map((field) => field.trim());
				return;
			}

			result[key] = value.trim();
		});

		return result as EditConfigStrict;
	}

	private static validEditConfigKey(key: keyof EditConfig) {
		return EditableElement.DATA_ATTRIBUTE_VALID_KEYS.includes(key);
	}

	applyOptions({ customClass, onSaved }: EditableElementOptions, elementsSpecified = false) {
		if (!this.optionsWritable) return;
		if (elementsSpecified) this.optionsWritable = false;
		if (onSaved !== undefined) this.onSaved = onSaved;

		if (this.overlayElement) this.overlayElement.setCustomClass(customClass);
		else this.customClass = customClass;
	}

	/**
	 * Shows an unsaved value in place. Only plain text leaves are touched, and the existing text node
	 * is updated rather than replaced so the site's framework keeps control of it.
	 */
	preview(value: unknown) {
		const textNode = this.getTextNode();
		if (!textNode) return;

		if (value === undefined) {
			// A re-render since (e.g. with a collaborator's saved value) shows something newer than the original
			if (this.previewOriginal !== null && textNode.nodeValue === this.previewValue) {
				textNode.nodeValue = this.previewOriginal;
			}

			this.previewOriginal = null;
			this.previewValue = null;
			return;
		}

		if (typeof value !== 'string' && typeof value !== 'number') return;

		if (this.previewOriginal === null) this.previewOriginal = textNode.nodeValue ?? '';
		this.previewValue = String(value);
		textNode.nodeValue = this.previewValue;
	}

	/** Keeps the previewed text when the save lands, since the site's re-render will show the same value */
	clearPreview() {
		this.previewOriginal = null;
		this.previewValue = null;
	}

	getTextNode() {
		const nodes = this.element.childNodes;
		if (nodes.length !== 1 || nodes[0]!.nodeType !== Node.TEXT_NODE) return null;
		return nodes[0] as Text;
	}

	removeHoverListener() {
		if (!this.boundMouseenter) return;
		this.element.removeEventListener('mouseenter', this.boundMouseenter);
		this.element.removeEventListener('mouseleave', this.boundMouseleave!);
		this.boundMouseenter = undefined;
		this.boundMouseleave = undefined;
	}

	/**
	 * Matches the overlay to whether the field's block has block chrome, which can change once the editor's
	 * capabilities arrive, e.g. after the site navigates and a field activated before them
	 */
	refreshInRow() {
		if (!this.activated) return;

		const inRow = new DirectusFrame().isBlocksEnabled() && !!ListStore.rowElementFromTarget(this.element);
		if (inRow === this.inRow) return;

		if (inRow) {
			this.rectObserver?.unobserve();
			this.rectObserver = undefined;
			this.overlayElement?.remove();
			this.overlayElement = undefined;
			this.removeHoverListener();
		}

		this.activated = false;
		this.activate();
	}

	/** Whether the editor allowed editing this element */
	isActive() {
		return this.activated && !this.disabled;
	}

	/** Asks the editor to open its edit popover for this element */
	edit() {
		this.rect = this.element.getBoundingClientRect();
		new DirectusFrame().send('edit', { key: this.key, editConfig: this.editConfig, rect: this.rect });
	}

	private onClickAddToContext(event: MouseEvent) {
		event.stopPropagation();
		this.rect = this.element.getBoundingClientRect();
		new DirectusFrame().send('addToContext', { key: this.key, editConfig: this.editConfig, rect: this.rect });
	}

	private onMouseenter(event: MouseEvent) {
		this.toggleItemHover(true, event);
	}

	private onMouseleave(event: MouseEvent) {
		this.toggleItemHover(false, event);
	}

	private toggleItemHover(hover: boolean, event: MouseEvent) {
		if (this.element !== event.currentTarget || this.hover === hover) return;

		this.hover = hover;
		this.setParentsHover();
		this.overlayElement?.toggleHover(hover);
	}

	private setParentsHover() {
		const hoveredItems = EditableStore.getHoveredItems();

		hoveredItems.forEach((hoveredItem) => {
			const otherElements = hoveredItems.filter((item) => item.element !== hoveredItem.element);
			const isParentElement = otherElements.some((el) => hoveredItem.element.contains(el.element));

			hoveredItem.overlayElement?.toggleParentHover(isParentElement);
		});
	}

	private onObserveRect(rect: DOMRect) {
		if (this.disabled) return;
		this.rect = rect;
		this.overlayElement?.updateRect(rect);
	}
}
