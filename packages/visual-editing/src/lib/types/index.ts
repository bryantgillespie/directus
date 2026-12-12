import type {
	EditConfig as DirectusEditConfig,
	ReceiveAction as DirectusReceiveAction,
	SendAction as DirectusSendAction,
	Previews,
	SavedData,
} from './directus.ts';

export type {
	SavedData,
	HighlightElementData,
	ConfirmData,
	CheckFieldAccessData,
	VisualEditingTheme,
	VisualEditingMessages,
	ListConfig,
	ListData,
	SelectRowData,
	PreviewData,
	Previews,
	InlineEditData,
	PaletteDragData,
	PaletteTargetData,
	MoveRowData,
	RowRef,
	RowLabelsData,
	ListCapabilities,
	ListCapabilitiesData,
	DraftRowsData,
	InlineInputData,
	PresenceAvatar,
	PresenceUser,
	PresenceData,
	PresenceMessage,
} from './directus.ts';

export type EditConfigStrict = DirectusEditConfig;

export type EditConfig = Omit<EditConfigStrict, 'fields'> & { fields?: EditConfigStrict['fields'] | string };

export type SendAction = DirectusReceiveAction;
export type ReceiveAction = DirectusSendAction;

export type ReceiveData = { action: ReceiveAction | null; data: unknown };

export type EditableElementOptions = {
	customClass?: string | undefined;
	/** Replaces text patching. Gets every unsaved value so far each time one changes; see withPreviews. */
	onPreview?: ((previews: Previews) => void) | undefined;
	onSaved?: ((data: Omit<SavedData, 'key'>) => void) | undefined;
};
