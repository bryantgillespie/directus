import type { ListData, PaletteTargetData } from '@directus/visual-editing/types';
import { onBeforeUnmount, type Ref, ref } from 'vue';
import type EditingLayer from '@/modules/visual/components/editing-layer.vue';
import type { useBlockLists } from '@/modules/visual/composables/use-block-lists';

/**
 * Dragging a block type from the palette onto the site: the site reports where it would land, and the release
 * adds the block there. Shared by the visual editor and the item page's full-width preview.
 */
export function usePaletteDrag({
	blocks,
	editingLayer,
	dropNewBlock,
}: {
	blocks: ReturnType<typeof useBlockLists>;
	editingLayer: Readonly<Ref<InstanceType<typeof EditingLayer> | null>>;
	dropNewBlock: (list: ListData, collection: string, index: number) => void;
}) {
	let cancel: (() => void) | null = null;

	const paletteDrag = ref<{ label: string; x: number; y: number } | null>(null);
	let paletteTarget: PaletteTargetData = null;

	/** Sites from before the release got its own answer only report the spot as it changes */
	const PALETTE_DROP_TIMEOUT = 300;
	let paletteDropWaiter: ((target: PaletteTargetData) => void) | null = null;

	function onPaletteTarget(target: PaletteTargetData) {
		paletteTarget = target;
	}

	function onPaletteDrop(target: PaletteTargetData) {
		paletteDropWaiter?.(target);
	}

	function onPaletteDragStart(collection: string, event: PointerEvent) {
		cancel?.();

		const keys = blocks.lists.value
			.filter((list) => blocks.getCreatableCollections(list).includes(collection))
			.map((list) => list.key);

		paletteTarget = null;
		paletteDrag.value = { label: blocks.getTypeInfo(collection)?.name ?? collection, x: 0, y: 0 };

		let latest: { x: number; y: number } | null = null;
		let frame: number | null = null;

		// One ghost update and one message per frame, however fast the pointer reports
		const flush = () => {
			frame = null;
			if (!latest || !paletteDrag.value) return;

			paletteDrag.value = { ...paletteDrag.value, ...latest };
			// Off the site there's nowhere to drop, whatever the site last reported
			if (!editingLayer.value?.sendPaletteDrag({ ...latest, keys })) paletteTarget = null;
		};

		const onMove = (moveEvent: PointerEvent) => {
			if (moveEvent.pointerId !== event.pointerId) return;
			latest = { x: moveEvent.clientX, y: moveEvent.clientY };
			frame ??= requestAnimationFrame(flush);
		};

		const onKeyDown = (keyEvent: KeyboardEvent) => {
			if (keyEvent.key === 'Escape') finish(false);
		};

		const onCancel = () => finish(false);

		const finish = (commit: boolean) => {
			if (frame !== null) cancelAnimationFrame(frame);
			frame = null;

			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onCancel);
			window.removeEventListener('keydown', onKeyDown);
			cancel = null;
			paletteDrag.value = null;

			// The spot the site last reported is for an earlier position, so the release asks for its own
			const overSite = commit && !!latest && !!editingLayer.value?.sendPaletteDrag({ ...latest, keys, drop: true });

			if (overSite) {
				const timeout = setTimeout(() => onPaletteDrop(paletteTarget), PALETTE_DROP_TIMEOUT);

				paletteDropWaiter = (target) => {
					clearTimeout(timeout);
					cancel = null;
					paletteDropWaiter = null;
					editingLayer.value?.sendPaletteDrag(null);
					const list = target && blocks.lists.value.find((candidate) => candidate.key === target.key);
					if (target && list) dropNewBlock(list, collection, target.index);
				};

				cancel = () => onPaletteDrop(null);
				return;
			}

			editingLayer.value?.sendPaletteDrag(null);
		};

		const onUp = (upEvent: PointerEvent) => {
			if (upEvent.pointerId !== event.pointerId) return;
			latest = { x: upEvent.clientX, y: upEvent.clientY };
			finish(true);
		};

		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onCancel);
		window.addEventListener('keydown', onKeyDown);
		cancel = onCancel;
		onMove(event);
	}

	onBeforeUnmount(() => cancel?.());

	return { paletteDrag, onPaletteTarget, onPaletteDrop, onPaletteDragStart, cancelPaletteDrag: () => cancel?.() };
}
