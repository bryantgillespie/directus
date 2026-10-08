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
};

export type RowRef = { key: string; row: string };

export type SelectRowData = RowRef | null;

/** A list's rows in their new order */
export type MoveRowData = { key: string; rows: string[] };

/** Row labels per list key, for the drag handle on the site */
export type RowLabelsData = Record<string, Record<string, string>>;

export type ReceiveAction =
	| 'connect'
	| 'checkFieldAccess'
	| 'edit'
	| 'navigation'
	| 'addToContext'
	| 'lists'
	| 'selectRow'
	| 'moveRow'
	| 'removeRow';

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
	| 'hoverRow';
