import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { usePaletteDrag } from './use-palette-drag';

function startDrag() {
	const sendPaletteDrag = vi.fn((point) => point && point.x < 100);
	const dropNewBlock = vi.fn();

	const wrapper = mount(
		defineComponent({
			setup() {
				return usePaletteDrag({
					blocks: {
						lists: ref([{ key: 'blocks' }]),
						getCreatableCollections: () => ['hero'],
						getTypeInfo: () => null,
					} as any,
					editingLayer: ref({ sendPaletteDrag }) as any,
					dropNewBlock,
				});
			},
			render: () => null,
		}),
	);

	wrapper.vm.onPaletteDragStart('hero', new PointerEvent('pointerdown', { clientX: 50 }));
	wrapper.vm.onPaletteTarget({ key: 'blocks', index: 1 });
	return { wrapper, sendPaletteDrag, dropNewBlock };
}

describe('palette drop', () => {
	it('uses the release position when the last move was over the frame', () => {
		const { wrapper, sendPaletteDrag, dropNewBlock } = startDrag();
		window.dispatchEvent(new PointerEvent('pointerup', { clientX: 110 }));
		wrapper.vm.onPaletteDrop({ key: 'blocks', index: 1 });

		expect(sendPaletteDrag).toHaveBeenCalledWith({ x: 110, y: 0, keys: ['blocks'], drop: true });
		expect(dropNewBlock).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it('cancels a pending drop when the builder closes', () => {
		vi.useFakeTimers();

		try {
			const { wrapper, dropNewBlock } = startDrag();
			window.dispatchEvent(new PointerEvent('pointerup', { clientX: 60 }));
			wrapper.unmount();
			vi.runAllTimers();
			expect(dropNewBlock).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});
