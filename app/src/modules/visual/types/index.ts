import type {
	AddToContextData,
	CheckFieldAccessData,
	EditConfig,
	InlineEditData,
	InlineInputData,
	ListData,
	MoveRowData,
	PaletteTargetData,
	RowRef,
	SelectRowData,
} from '@directus/visual-editing/types';

export type NavigationData = { url: string; title: string };

export type EditData = { key: string; editConfig: EditConfig; rect: DOMRect };

export type ReceiveData =
	| { action: 'connect'; data: { pageLoad?: string } | null }
	| { action: 'edit'; data: EditData }
	| { action: 'navigation'; data: NavigationData }
	| { action: 'addToContext'; data: AddToContextData }
	| { action: 'checkFieldAccess'; data: CheckFieldAccessData[] }
	| { action: 'lists'; data: ListData[] }
	| { action: 'selectRow'; data: SelectRowData }
	| { action: 'moveRow'; data: MoveRowData }
	| { action: 'removeRow'; data: RowRef }
	| { action: 'duplicateRow'; data: RowRef }
	| { action: 'rowToContext'; data: RowRef }
	| { action: 'inlineEdit'; data: InlineEditData }
	| { action: 'inlineInput'; data: InlineInputData }
	| { action: 'paletteTarget'; data: PaletteTargetData }
	| { action: 'paletteDrop'; data: PaletteTargetData }
	| { action: null; data: null };
