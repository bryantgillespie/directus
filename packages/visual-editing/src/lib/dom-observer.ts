/**
 * Watches the page for added, removed, or changed `data-directus*` elements so overlays and lists
 * stay in sync after the site's framework re-renders.
 */
export class DomObserver {
	private static observer: MutationObserver | null = null;

	static start(onChange: () => void) {
		if (DomObserver.observer) return;

		let timeoutId: ReturnType<typeof setTimeout>;

		// The global overlay lives outside <body>, so its own updates don't trigger this
		DomObserver.observer = new MutationObserver(() => {
			clearTimeout(timeoutId);
			timeoutId = setTimeout(onChange, 50);
		});

		DomObserver.observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['data-directus', 'data-directus-list', 'data-directus-row'],
		});
	}

	static stop() {
		DomObserver.observer?.disconnect();
		DomObserver.observer = null;
	}
}
