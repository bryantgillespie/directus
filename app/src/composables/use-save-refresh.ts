import { debounce } from 'lodash-es';
import { onScopeDispose, watch } from 'vue';
import { useAiStore } from '@/ai/stores/use-ai';

/** The same save can arrive through several rooms and the AI tool result, in either order. */
export function useSaveRefresh(refresh: () => void) {
	const ai = useAiStore();
	const responding = () => ai.status === 'streaming' || ai.status === 'submitted';
	const settle = debounce(flush, 100);
	let timer: ReturnType<typeof setTimeout> | undefined;

	function cancel() {
		clearTimeout(timer);
		timer = undefined;
		settle.cancel();
	}

	function flush() {
		cancel();
		refresh();
	}

	function schedule() {
		if (!responding()) {
			settle();
			return;
		}

		// Long responses still show progress, even when tool results keep arriving.
		settle.cancel();
		timer ??= setTimeout(flush, 4000);
	}

	watch(
		responding,
		(busy) => {
			if (!busy && timer !== undefined) settle();
		},
		{ flush: 'sync' },
	);

	onScopeDispose(cancel);
	return { schedule, cancel };
}
