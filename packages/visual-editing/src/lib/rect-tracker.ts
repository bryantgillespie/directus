type Entry = { element: Element; update: (rect: DOMRect) => void; last: string };

/**
 * Follows elements' boxes for the overlays drawn over them. Instead of measuring every frame for as long
 * as something is tracked, it measures when a box can have moved: scrolling, resizing, size changes, CSS
 * transitions and animations, and page changes (`check()`). It measures every frame only while asked to,
 * e.g. during a drag, and for a moment after a transition or animation starts.
 */
export class RectTracker {
	/** How long a transition or animation keeps it measuring every frame, past its start */
	private static readonly MOTION_MS = 600;

	private static entries = new Set<Entry>();
	private static resizeObserver: ResizeObserver | null = null;
	private static frame: number | null = null;
	private static polling = 0;
	private static motionUntil = 0;

	static observe(element: Element, update: (rect: DOMRect) => void) {
		const entry: Entry = { element, update, last: '' };
		RectTracker.entries.add(entry);
		if (RectTracker.entries.size === 1) RectTracker.listen();
		RectTracker.resizeObserver?.observe(element);
		RectTracker.measure(entry);

		return () => {
			if (!RectTracker.entries.delete(entry)) return;

			if (![...RectTracker.entries].some((other) => other.element === element)) {
				RectTracker.resizeObserver?.unobserve(element);
			}

			if (RectTracker.entries.size === 0) RectTracker.unlisten();
		};
	}

	/** Measures every frame until the returned stop is called, e.g. for the length of a drag */
	static poll() {
		RectTracker.polling++;
		RectTracker.schedule();
		let stopped = false;

		return () => {
			if (stopped) return;
			stopped = true;
			RectTracker.polling--;
		};
	}

	/** Measures on the next frame, e.g. after the page changed */
	static check() {
		if (RectTracker.entries.size) RectTracker.schedule();
	}

	private static listen() {
		window.addEventListener('scroll', RectTracker.check, { capture: true, passive: true });
		window.addEventListener('resize', RectTracker.check, { passive: true });

		for (const type of ['transitionrun', 'animationstart'] as const) {
			document.addEventListener(type, RectTracker.onMotion, { capture: true, passive: true });
		}

		for (const type of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel'] as const) {
			document.addEventListener(type, RectTracker.check, { capture: true, passive: true });
		}

		if (typeof ResizeObserver !== 'undefined') {
			RectTracker.resizeObserver = new ResizeObserver(() => RectTracker.check());
			// Content growing or shrinking above a tracked element moves it without resizing it
			RectTracker.resizeObserver.observe(document.documentElement);
		}
	}

	private static unlisten() {
		window.removeEventListener('scroll', RectTracker.check, { capture: true });
		window.removeEventListener('resize', RectTracker.check);

		for (const type of ['transitionrun', 'animationstart'] as const) {
			document.removeEventListener(type, RectTracker.onMotion, { capture: true });
		}

		for (const type of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel'] as const) {
			document.removeEventListener(type, RectTracker.check, { capture: true });
		}

		RectTracker.resizeObserver?.disconnect();
		RectTracker.resizeObserver = null;

		if (RectTracker.frame !== null) cancelAnimationFrame(RectTracker.frame);
		RectTracker.frame = null;
	}

	private static onMotion = () => {
		RectTracker.motionUntil = performance.now() + RectTracker.MOTION_MS;
		RectTracker.check();
	};

	private static schedule() {
		RectTracker.frame ??= requestAnimationFrame(RectTracker.tick);
	}

	private static tick = () => {
		RectTracker.frame = null;
		RectTracker.entries.forEach(RectTracker.measure);

		const moving = RectTracker.polling > 0 || performance.now() < RectTracker.motionUntil;
		if (moving && RectTracker.entries.size) RectTracker.schedule();
	};

	private static measure(entry: Entry) {
		const rect = entry.element.getBoundingClientRect();
		const key = `${rect.left},${rect.top},${rect.width},${rect.height}`;
		if (key === entry.last) return;

		entry.last = key;
		entry.update(rect);
	}
}
