import { VERSION_KEY_DRAFT } from '@directus/constants';
import type { ContentVersion, PrimaryKey } from '@directus/types';
import type { ListData } from '@directus/visual-editing/types';
import { uniqBy } from 'lodash-es';
import { computed, type Ref, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type EditingLayer from '@/modules/visual/components/editing-layer.vue';
import type { useBlockLists } from '@/modules/visual/composables/use-block-lists';
import { type BlockRoomState, useBlockPresence } from '@/modules/visual/composables/use-block-presence';

/**
 * Live collaboration for a page being built: who is where, others' typing shown on the site, and refreshes on
 * others' saves, through the page's rooms and a room per block on screen (see BuilderCollabRooms). Shared by the
 * visual editor and the item page's live preview, so both see each other.
 */
export function useBuilderCollab({
	blocks,
	rootList,
	version,
	fieldsTarget,
	editingLayer,
	sendPreview,
}: {
	blocks: ReturnType<typeof useBlockLists>;
	rootList: Readonly<Ref<ListData | null>>;
	version: Readonly<Ref<Pick<ContentVersion, 'key'> | null>>;
	fieldsTarget: Readonly<Ref<{ collection: string; primaryKey: PrimaryKey } | null>>;
	editingLayer: Readonly<Ref<InstanceType<typeof EditingLayer> | null>>;
	sendPreview: (data: { collection: string; item: PrimaryKey; changes: Record<string, any>; paths?: boolean }) => void;
}) {
	const { t } = useI18n();

	const panelItem = computed(() =>
		fieldsTarget.value ? `${fieldsTarget.value.collection}:${fieldsTarget.value.primaryKey}` : null,
	);

	const remoteSaves = ref(0);

	/** The page's draft, if it has one. Its blocks are edited apart from their published rooms. */
	const pageVersionId = ref<PrimaryKey | null>(null);
	/** The page's draft while the published page is open, so the editor can see who's in it */
	const draftVersionId = ref<PrimaryKey | null>(null);

	/**
	 * The draft block edits land in, for their typing to share its room: the open draft, or on a published view
	 * whose edits go to the draft, that draft. Published edits stay in the published rooms.
	 */
	const blockScope = computed(() => {
		if (pageVersionId.value) return pageVersionId.value;
		const root = rootList.value;
		return root && blocks.savesToDraft(root) ? draftVersionId.value : null;
	});

	/** A published view whose first edit creates the draft has no room yet that matches where typing would land */
	const blockRoomsOff = computed(() => {
		const root = rootList.value;
		return !!root && !pageVersionId.value && !draftVersionId.value && blocks.savesToDraft(root);
	});

	const pageState = shallowRef<BlockRoomState | null>(null);
	const otherPageState = shallowRef<BlockRoomState | null>(null);

	const presence = useBlockPresence({
		scope: () => blockScope.value,
		page: () => {
			const root = rootList.value;
			if (!root || blockRoomsOff.value) return null;
			const state = blockScope.value === pageVersionId.value ? pageState.value : otherPageState.value;
			return state ? { root, state } : null;
		},
		blocks,
		panelItem,
		sendPresence: (data) => editingLayer.value?.sendPresence(data),
		sendPreview,
		refreshCanvas: () => {
			const root = rootList.value;
			if (root)
				editingLayer.value?.sendSaved({ key: root.key, collection: root.collection, item: root.item, payload: {} });
			blocks.refreshAll(version.value ? fieldsTarget.value : null);
			remoteSaves.value++;
		},
	});

	watch(
		[rootList, version, blocks.saving, remoteSaves],
		async ([root, version], _, onCleanup) => {
			// A lookup that resolves after the page or version changed again is dropped
			let stale = false;
			onCleanup(() => (stale = true));

			const pageVersion = root && version ? await getPageVersionId(root, version.key) : null;
			if (stale) return;
			pageVersionId.value = pageVersion;

			const draftVersion =
				root && !version
					? ((await blocks.getVersionId(root.collection, root.item, VERSION_KEY_DRAFT, false)) ?? null)
					: null;

			if (stale) return;
			draftVersionId.value = draftVersion;
		},
		{ immediate: true },
	);

	/**
	 * An open draft that doesn't exist yet is created, so its typing has a room apart from the published page's
	 * from the start. Two editors can race to create it, so a failed create looks again.
	 */
	async function getPageVersionId(root: { collection: string; item: PrimaryKey }, key: string) {
		try {
			return (await blocks.getVersionId(root.collection, root.item, key, key === VERSION_KEY_DRAFT)) ?? null;
		} catch {
			return (await blocks.getVersionId(root.collection, root.item, key, false).catch(() => null)) ?? null;
		}
	}

	/** The page in the mode not open here: published while in a draft, the draft (if any) while published */
	const otherPageRoom = computed(() => {
		const root = rootList.value;
		if (!root) return null;
		if (pageVersionId.value) return { collection: root.collection, item: root.item, version: null, published: true };
		if (draftVersionId.value)
			return { collection: root.collection, item: root.item, version: draftVersionId.value, published: false };
		return null;
	});

	/** Everyone on the page in either mode. Both page rooms have everyone, since each editor joins both. */
	const headerUsers = computed(() =>
		uniqBy(
			[...presence.users.value, ...(pageState.value?.users ?? []), ...(otherPageState.value?.users ?? [])],
			'connection',
		),
	);

	/**
	 * Someone in the other mode's page room but none of our block rooms is in the other mode. Editors here join
	 * both page rooms, but block rooms only for their own mode; the content module joins just its own page room.
	 */
	const headerStatuses = computed(() => {
		if (!otherPageRoom.value || !presence.rooms.value.length) return {};

		const status = otherPageRoom.value.published ? t('collab_viewing_published') : t('collab_viewing_draft');
		const here = new Set(presence.users.value.map((user) => user.connection));

		return Object.fromEntries(
			(otherPageState.value?.users ?? [])
				.filter((user) => !here.has(user.connection))
				.map((user) => [user.connection, status]),
		);
	});

	/**
	 * Shows a save made elsewhere (the item form, the AI) in place, batched with others' saves. False when the site
	 * has no block lists to refresh through, so the caller reloads it instead.
	 */
	function refreshSite() {
		if (!rootList.value) return false;
		presence.onSaved();
		return true;
	}

	function onOtherPageSaved() {
		if (otherPageRoom.value?.published) presence.onSaved();
	}

	return {
		presence,
		pageVersionId,
		draftVersionId,
		blockScope,
		blockRoomsOff,
		otherPageRoom,
		headerUsers,
		setPageState: (state: BlockRoomState | null) => (pageState.value = state),
		setOtherPageState: (state: BlockRoomState | null) => (otherPageState.value = state),
		headerStatuses,
		onOtherPageSaved,
		refreshSite,
	};
}
