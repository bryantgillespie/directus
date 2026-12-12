export class PageManager {
	private static debounceId: ReturnType<typeof setTimeout> | undefined;
	private static navigationInitialized = false;
	private static timeoutId: ReturnType<typeof setTimeout> | null = null;

	static stop() {
		clearTimeout(PageManager.debounceId);
		if (PageManager.timeoutId) clearTimeout(PageManager.timeoutId);
		PageManager.timeoutId = null;
		PageManager.navigationInitialized = false;
	}

	static onNavigation(callback: (data: { url: string; title: string }) => void) {
		if (PageManager.navigationInitialized) return;

		let lastUrl = '';
		let lastTitle = '';

		const observeNavigation = () => {
			const url = window.location.href;
			const title = document.title;
			const changesDetected = lastUrl !== url || lastTitle !== title;

			if (changesDetected) {
				clearTimeout(PageManager.debounceId);
				PageManager.debounceId = setTimeout(() => callback({ url, title }), 100);
				lastUrl = url;
				lastTitle = title;
			}

			PageManager.timeoutId = setTimeout(observeNavigation, changesDetected ? 50 : 200);
		};

		observeNavigation();

		PageManager.navigationInitialized = true;
	}
}
