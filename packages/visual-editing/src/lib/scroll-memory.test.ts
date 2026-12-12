import { afterEach, expect, it, vi } from 'vitest';
import { ScrollMemory } from './scroll-memory.ts';

afterEach(() => {
	ScrollMemory.stop();
	sessionStorage.removeItem('directus-visual-editing:scroll');
	vi.restoreAllMocks();
});

it.each(['stop', 'navigate'])('skips late scroll restoration after %s', (action) => {
	vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
	const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

	sessionStorage.setItem(
		'directus-visual-editing:scroll',
		JSON.stringify({ path: location.pathname, y: 500, at: Date.now() }),
	);

	ScrollMemory.start();
	expect(scroll).toHaveBeenCalledOnce();
	if (action === 'stop') ScrollMemory.stop();
	else vi.spyOn(location, 'pathname', 'get').mockReturnValue('/next');
	window.dispatchEvent(new Event('load'));
	expect(scroll).toHaveBeenCalledOnce();
});
