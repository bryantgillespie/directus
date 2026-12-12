/**
 * Watches the page for added, removed, or changed `data-directus*` elements so overlays and lists
 * stay in sync after the site's framework re-renders.
 */
export class DomObserver {
	private static timeoutId: ReturnType<typeof setTimeout> | undefined;
	private static observer: MutationObserver | null = null;

	static start(onChange: () => void) {
		if (DomObserver.observer) return;

		// Throttled rather than debounced, so a site that never stops changing (carousels, tickers) still
		// gets synced. The global overlay lives outside <body>, so its own updates don't trigger this.
		DomObserver.observer = new MutationObserver((records) => {
			if (DomObserver.timeoutId !== undefined || !records.some(DomObserver.isRelevant)) return;

			DomObserver.timeoutId = setTimeout(() => {
				DomObserver.timeoutId = undefined;
				onChange();
			}, 50);
		});

		DomObserver.observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['data-directus', 'data-directus-list', 'data-directus-row'],
		});
	}

	static isActive() {
		return DomObserver.observer !== null;
	}

	private static readonly MARKERS = '[data-directus],[data-directus-list],[data-directus-row]';

	/** Attribute records are already filtered; added or removed nodes only matter when they carry markers */
	private static isRelevant(record: MutationRecord) {
		if (record.type === 'attributes') return true;

		const touchesMarkers = (node: Node) =>
			node instanceof Element && (node.matches(DomObserver.MARKERS) || !!node.querySelector(DomObserver.MARKERS));

		return Array.from(record.addedNodes).some(touchesMarkers) || Array.from(record.removedNodes).some(touchesMarkers);
	}

	static stop() {
		clearTimeout(DomObserver.timeoutId);
		DomObserver.timeoutId = undefined;
		DomObserver.observer?.disconnect();
		DomObserver.observer = null;
	}
}
