const STORAGE_KEY = 'directus-visual-editing:scroll';
/** Long enough for the editor to load the page again, short enough that opening it later starts at the top */
const MAX_AGE = 30_000;

let restoreOnLoad: (() => void) | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Keeps the scroll position when the editor loads the same page again, e.g. on its draft after the first edit
 * to the published page, or from the refresh button. Browsers open a changed URL at the top.
 */
export class ScrollMemory {
	static start() {
		ScrollMemory.restore();
		window.addEventListener('scroll', ScrollMemory.onScroll, { passive: true });
		window.addEventListener('pagehide', ScrollMemory.save);
	}

	static stop() {
		if (restoreOnLoad) window.removeEventListener('load', restoreOnLoad);
		restoreOnLoad = undefined;
		clearTimeout(saveTimer);
		window.removeEventListener('scroll', ScrollMemory.onScroll);
		window.removeEventListener('pagehide', ScrollMemory.save);
	}

	private static onScroll() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(ScrollMemory.save, 100);
	}

	private static save() {
		try {
			sessionStorage.setItem(
				STORAGE_KEY,
				JSON.stringify({ path: location.pathname, y: window.scrollY, at: Date.now() }),
			);
		} catch {
			// Storage can be blocked, e.g. for third-party frames; the page then opens at the top as before
		}
	}

	private static restore() {
		let saved: { path?: unknown; y?: unknown; at?: unknown } | null;

		try {
			saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
		} catch {
			return;
		}

		if (!saved || saved.path !== location.pathname || typeof saved.y !== 'number' || typeof saved.at !== 'number')
			return;

		if (Date.now() - saved.at > MAX_AGE || saved.y <= 0) return;

		const y = saved.y;
		window.scrollTo(0, y);

		// Images still loading can leave the page too short to reach it yet
		if (document.readyState !== 'complete') {
			const reached = window.scrollY;

			restoreOnLoad = () => {
				restoreOnLoad = undefined;
				if (location.pathname === saved.path && window.scrollY === reached) window.scrollTo(0, y);
			};

			window.addEventListener('load', restoreOnLoad, { once: true });
		}
	}
}
