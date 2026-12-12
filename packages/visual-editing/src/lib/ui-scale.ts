/**
 * The editor zooms the whole site to fit its canvas. Controls drawn on the site (block bars, edit buttons,
 * presence tags) are scaled by 1/zoom, so they stay the editor's size at any zoom. CSS reads the same value
 * from `--directus-visual-editing--ui-scale`.
 */
export class UiScale {
	static readonly CSS_VAR = '--directus-visual-editing--ui-scale';
	static value = 1;

	/** Returns whether the scale changed */
	static set(zoom: number | undefined) {
		const value = zoom && zoom > 0 ? 1 / zoom : 1;
		if (value === UiScale.value) return false;

		UiScale.value = value;
		document.documentElement.style.setProperty(UiScale.CSS_VAR, String(value));
		return true;
	}
}
