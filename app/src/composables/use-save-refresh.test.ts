import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope, nextTick, reactive } from 'vue';
import { useSaveRefresh } from './use-save-refresh';

const ai = reactive({ status: 'ready' });
vi.mock('@/ai/stores/use-ai', () => ({ useAiStore: () => ai }));

beforeEach(() => {
	vi.useFakeTimers();
	ai.status = 'ready';
});

afterEach(() => {
	vi.useRealTimers();
});

function setup() {
	const scope = effectScope();
	const refresh = vi.fn();
	const { schedule, cancel } = scope.run(() => useSaveRefresh(refresh))!;
	return { scope, refresh, schedule, cancel };
}

it('combines room and tool notifications for one save', () => {
	const { schedule, refresh, scope } = setup();
	schedule();
	vi.advanceTimersByTime(80);
	schedule();
	vi.advanceTimersByTime(100);
	expect(refresh).toHaveBeenCalledTimes(1);
	scope.stop();
});

it('flushes three writes together when the response ends', async () => {
	ai.status = 'submitted';
	const { schedule, refresh, scope } = setup();
	schedule();
	ai.status = 'streaming';
	vi.advanceTimersByTime(1500);
	schedule();
	vi.advanceTimersByTime(1500);
	schedule();
	expect(refresh).not.toHaveBeenCalled();
	ai.status = 'ready';
	await nextTick();
	vi.runAllTimers();
	expect(refresh).toHaveBeenCalledTimes(1);
	scope.stop();
});

it('bounds the wait and drops pending work on navigation or unmount', () => {
	ai.status = 'streaming';
	const { schedule, refresh, cancel, scope } = setup();
	schedule();
	vi.advanceTimersByTime(3500);
	schedule();
	vi.advanceTimersByTime(500);
	expect(refresh).toHaveBeenCalledTimes(1);
	schedule();
	cancel();
	vi.runAllTimers();
	schedule();
	scope.stop();
	vi.runAllTimers();
	expect(refresh).toHaveBeenCalledTimes(1);
});
