import type { PrimaryKey } from '@directus/types';

export type EditConfig = {
	collection: string;
	item: PrimaryKey | null;
	fields?: string[];
	mode?: 'drawer' | 'modal' | 'popover';
};

export type SavedData = {
	key: string;
	collection: EditConfig['collection'];
	item: EditConfig['item'];
	payload: Record<string, unknown>;
};

export type CheckFieldAccessData = {
	key: string;
	collection: EditConfig['collection'];
	item: EditConfig['item'];
	fields: string[];
};

export type AddToContextData = {
	key: string;
	editConfig: EditConfig;
	rect?: DOMRect;
};

export type HighlightElementData = {
	key?: string | null;
	collection?: string;
	item?: PrimaryKey;
	fields?: string[];
};

export type ConfirmData = {
	aiEnabled: boolean;
	/** The editor supports block editing. Older editors leave it out and get the classic overlays only */
	blocks?: boolean;
	theme?: VisualEditingTheme;
	messages?: VisualEditingMessages;
};

export type VisualEditingTheme = {
	primaryColor: string | undefined;
	primaryAccentColor: string | undefined;
	borderRadius: string | undefined;
	buttonSize: string | undefined;
	focusRingWidth: string | undefined;
	focusRingOffset: string | undefined;
};

export type VisualEditingMessages = {
	edit: string;
	addToContext: string;
	dragBlock?: string;
	duplicateBlock?: string;
	deleteBlock?: string;
};

export type ListConfig = {
	collection: string;
	item: PrimaryKey;
	field: string;
};

/** A sorted relational field rendered on the page, with its row primary keys in DOM order */
export type ListData = ListConfig & {
	key: string;
	rows: string[];
	parent: { key: string; row: string } | null;
};

/** Unsaved field values from the open edit form, for showing changes before they're saved */
export type PreviewData = {
	collection: string;
	item: PrimaryKey;
	changes: Record<string, unknown>;
	/** Where the item sits in the site's data, when the editor knows: e.g. a card under its group's `cards` */
	parent?: { field: string; item: PrimaryKey } | undefined;
};

/**
 * Unsaved values by `collection:item`, with where each item sits when known. JSON fields use paths with
 * row ids, e.g. `blocks.<row id>.headline`.
 */
export type Previews = Record<string, Pick<PreviewData, 'changes' | 'parent'>>;

export type RowRef = { key: string; row: string };

/** Pointer position, in the site's viewport, of a block type dragged from the editor's palette */
export type PaletteDragData = {
	x: number;
	y: number;
	keys: string[];
	/** The release: the site answers with `paletteDrop` and the spot for this final position */
	drop?: boolean;
} | null;

/** Where a block dragged from the palette would land */
export type PaletteTargetData = { key: string; index: number } | null;

/** A plain text field edited in place on the site */
export type InlineEditData = {
	key: string;
	collection: string;
	item: PrimaryKey;
	field: string;
	value: string;
	/**
	 * The text the edit started from, so the editor can tell when the site showed something other than the stored
	 * value. Left out by earlier versions of this library.
	 */
	previous?: string;
};

export type SelectRowData = RowRef | null;

/** A plain text field being edited in place: its live value while typing, or null once the edit ends */
export type InlineInputData = {
	collection: string;
	item: PrimaryKey;
	field: string;
	value: string | null;
};

/** Someone else editing alongside, on a block as a whole (field null) or one of its fields */
export type PresenceUser = {
	name: string;
	color: string;
	field: string | null;
	fieldName: string | null;
	/** Drawn like the editor's own avatar: the image, or the initial on its background */
	avatar: PresenceAvatar;
};

export type PresenceAvatar = {
	/** A data URL, since the site can't load the editor's assets with its login */
	image: string | null;
	initial: string | null;
	background: string;
	foreground: string;
	font: string;
};

/** Who else is on each block, by list key and row id */
export type PresenceData = Record<string, Record<string, PresenceUser[]>>;

/** The editor's zoom on the site comes along, so the tags can stay the size they are in the editor */
export type PresenceMessage = { scale: number; blocks: PresenceData };

/** A list's rows in their new order */
export type MoveRowData = { key: string; rows: string[] };

/** Row labels per list key, for the drag handle on the site */
export type RowLabelsData = Record<string, Record<string, string>>;

export type ListCapabilities = { move: boolean; duplicate: boolean; remove: boolean };

/** What the editor can do with each list, by list key. Lists left out get no block chrome */
export type ListCapabilitiesData = Record<string, ListCapabilities>;

/**
 * Rows a draft created, which the site renders with an empty row marker since draft reads leave them
 * without an id. By list key: the list's full row order (including rows the site doesn't render) and,
 * for each created row id in it, the item behind the row.
 */
export type DraftRowsData = Record<
	string,
	{ order: string[]; created: Record<string, { collection: string; item: string }> }
>;

export type ReceiveAction =
	| 'connect'
	| 'checkFieldAccess'
	| 'edit'
	| 'navigation'
	| 'addToContext'
	| 'lists'
	| 'selectRow'
	| 'moveRow'
	| 'removeRow'
	| 'duplicateRow'
	| 'rowToContext'
	| 'inlineEdit'
	| 'inlineInput'
	| 'paletteTarget'
	| 'paletteDrop';

export type SendAction =
	| 'confirm'
	| 'activateElements'
	| 'showEditableElements'
	| 'saved'
	| 'highlightElement'
	| 'selectRow'
	| 'preview'
	| 'rowLabels'
	| 'rowOrder'
	| 'hoverRow'
	| 'inlineElements'
	| 'paletteDrag'
	| 'listCapabilities'
	| 'draftRows'
	| 'presence'
	| 'commitInlineEdit';
