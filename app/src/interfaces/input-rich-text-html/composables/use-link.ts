import { isAllowedUri } from '@tiptap/extension-link';
import { type Editor, getMarkRange } from '@tiptap/vue-3';
import { computed, ComputedRef, Ref, ref } from 'vue';
import { activeImageType, IMAGE_NODE, isImageLinkActive } from '../extensions/image';
import { hasBlockedScheme } from '../extensions/link-scheme';

/** Why the editor would strip the url: a script scheme, or a scheme that is not a Tiptap default nor in `linkProtocols`. */
export type LinkUrlError = 'blocked' | 'not_allowed';

/** The item a link points to, kept on the `<a>` so the site can rebuild its address if the item's address changes. */
export type LinkedItem = { collection: string; key: string };

export type LinkSelection = {
	url: string | null;
	displayText: string | null;
	title: string | null;
	newTab: boolean;
	item?: LinkedItem | null;
};

/** A collection whose items links can point to, and the address pattern for an item, like `{{permalink}}`. */
export type LinkCollection = { collection: string; url: string };

export const LINK_COLLECTION_ATTRIBUTE = 'data-link-collection';
export const LINK_ITEM_ATTRIBUTE = 'data-link-item';

type UsableLink = {
	linkDrawerOpen: Ref<boolean>;
	linkSelection: Ref<LinkSelection>;
	isEditingLink: Ref<boolean>;
	/** The drawer targets a selected image (linked or not) instead of text. */
	targetsImage: Ref<boolean>;
	linkUrlError: ComputedRef<LinkUrlError | null>;
	isLinkSaveable: ComputedRef<boolean>;
	openLinkDrawer: () => void;
	closeLinkDrawer: () => void;
	saveLink: () => void;
	unlink: () => void;
};

const defaultLinkSelection = (): LinkSelection => ({
	url: null,
	displayText: null,
	title: null,
	newTab: true,
	item: null,
});

function linkedItemOf(data: Record<string, string> | null | undefined): LinkedItem | null {
	const collection = data?.[LINK_COLLECTION_ATTRIBUTE];
	const key = data?.[LINK_ITEM_ATTRIBUTE];
	return collection && key ? { collection, key } : null;
}

// the link's other data-* attributes stay as they were
function withLinkedItem(data: Record<string, string> | null, item: LinkedItem | null): Record<string, string> | null {
	const { [LINK_COLLECTION_ATTRIBUTE]: _collection, [LINK_ITEM_ATTRIBUTE]: _item, ...rest } = data ?? {};
	const next = item ? { ...rest, [LINK_COLLECTION_ATTRIBUTE]: item.collection, [LINK_ITEM_ATTRIBUTE]: item.key } : rest;
	return Object.keys(next).length > 0 ? next : null;
}

/** A text link (Link mark) or a linked image (node attribute) is under the selection. */
export function isAnyLinkActive(editor: Editor): boolean {
	return editor.isActive('link') || isImageLinkActive(editor);
}

/** Removes whichever kind of link is under the selection. */
export function unsetAnyLink(editor: Editor): void {
	if (isImageLinkActive(editor)) editor.chain().focus().unsetImageLink().run();
	else editor.chain().focus().extendMarkRange('link').unsetLink().run();
}

// tokens on an edited link are treated as author-set and preserved.
const SECURITY_REL = ['noopener', 'noreferrer'];

export function useLink(editor: Ref<Editor>, linkProtocols: string[] = []): UsableLink {
	const linkDrawerOpen = ref(false);
	const isEditingLink = ref(false);
	const targetsImage = ref(false);
	const linkSelection = ref<LinkSelection>(defaultLinkSelection());
	// the link's text when the drawer opened, so saveLink knows whether the display text changed
	const originalText = ref('');
	// the link's rel when the drawer opened, so saveLink can preserve author tokens (nofollow, etc.)
	const originalRel = ref('');
	// the link's data-* attributes when the drawer opened, so saveLink keeps the ones it does not own
	const originalData = ref<Record<string, string> | null>(null);

	const linkUrlError = computed<LinkUrlError | null>(() => {
		const { url } = linkSelection.value;
		if (!url || isAllowedUri(url, linkProtocols)) return null;
		return hasBlockedScheme(url) ? 'blocked' : 'not_allowed';
	});

	const isLinkSaveable = computed(() => Boolean(linkSelection.value.url) && !linkUrlError.value);

	return {
		linkDrawerOpen,
		linkSelection,
		isEditingLink,
		targetsImage,
		linkUrlError,
		isLinkSaveable,
		openLinkDrawer,
		closeLinkDrawer,
		saveLink,
		unlink,
	};

	// inside an existing link: prefill from its attributes; otherwise seed from the selection (URL → url field, else display text)
	function openLinkDrawer() {
		linkDrawerOpen.value = true;
		const imageType = activeImageType(editor.value);
		targetsImage.value = imageType !== null;

		// a block image holds its link and tooltip on the node; an inline image has the Link mark
		if (imageType !== null) {
			const attrs = editor.value.getAttributes(imageType === IMAGE_NODE ? IMAGE_NODE : 'link');
			isEditingLink.value = Boolean(attrs.href);
			originalText.value = '';
			originalRel.value = attrs.rel ?? '';

			linkSelection.value = {
				url: attrs.href ?? null,
				displayText: null,
				title: attrs.title ?? null,
				newTab: isEditingLink.value ? attrs.target === '_blank' : true,
				item: null,
			};

			return;
		}

		isEditingLink.value = editor.value.isActive('link');

		if (isEditingLink.value) {
			const attrs = editor.value.getAttributes('link');
			const text = linkText();
			originalText.value = text;
			originalRel.value = attrs.rel ?? '';
			originalData.value = attrs.dataAttributes ?? null;

			linkSelection.value = {
				url: attrs.href ?? null,
				displayText: text || null,
				title: attrs.title ?? null,
				newTab: attrs.target === '_blank',
				item: linkedItemOf(attrs.dataAttributes),
			};

			return;
		}

		const selectedText = selectionText();
		originalText.value = selectedText;
		originalRel.value = '';
		originalData.value = null;
		linkSelection.value = defaultLinkSelection();

		if (isUrl(selectedText)) {
			linkSelection.value.url = selectedText;
		} else {
			linkSelection.value.displayText = selectedText || null;
		}
	}

	function closeLinkDrawer() {
		linkSelection.value = defaultLinkSelection();
		isEditingLink.value = false;
		targetsImage.value = false;
		originalText.value = '';
		originalRel.value = '';
		originalData.value = null;
		linkDrawerOpen.value = false;
	}

	function saveLink() {
		if (!isLinkSaveable.value) return;

		const { url, displayText, title, newTab, item } = linkSelection.value;
		const href = url!;
		const text = displayText || href;
		const rel = buildRel(newTab);
		const attrs = { href, target: newTab ? '_blank' : null, rel, title: title || null };

		if (targetsImage.value) {
			const chain = editor.value.chain().focus();

			if (editor.value.isActive(IMAGE_NODE)) chain.setImageLink(attrs);
			else chain.extendMarkRange('link').setLink(attrs);

			chain.run();
			closeLinkDrawer();
			return;
		}

		// only text links carry the linked item: a linked image renders its data-* attributes on the <img>
		const textAttrs = { ...attrs, dataAttributes: withLinkedItem(originalData.value, item ?? null) };
		const chain = editor.value.chain().focus();
		if (isEditingLink.value) chain.extendMarkRange('link');

		// unchanged display text: re-mark the existing range (preserves nested formatting); changed: replace it
		if (text === originalText.value && originalText.value !== '') {
			chain.setLink(textAttrs).run();
		} else {
			chain.insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: textAttrs }] }).run();
		}

		closeLinkDrawer();
	}

	function unlink() {
		unsetAnyLink(editor.value);
		closeLinkDrawer();
	}

	// preserve author tokens (nofollow etc.); null when none remain so we don't emit an empty rel
	function buildRel(newTab: boolean): string | null {
		const authorTokens = originalRel.value.split(/\s+/).filter((token) => token && !SECURITY_REL.includes(token));
		const tokens = newTab ? [...SECURITY_REL, ...authorTokens] : authorTokens;
		return tokens.length ? tokens.join(' ') : null;
	}

	// Full text of the link under the cursor, regardless of where in it the selection sits.
	function linkText(): string {
		const { state } = editor.value;
		const range = getMarkRange(state.selection.$from, state.schema.marks.link!);
		if (!range) return '';
		return state.doc.textBetween(range.from, range.to);
	}

	function selectionText(): string {
		const { from, to } = editor.value.state.selection;
		return editor.value.state.doc.textBetween(from, to);
	}

	function isUrl(value: string): boolean {
		if (!value) return false;

		try {
			new URL(value);
			return true;
		} catch {
			return false;
		}
	}
}
