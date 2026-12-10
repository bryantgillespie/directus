import { afterEach, describe, expect, it, vi } from 'vitest';
import { RectTracker } from './rect-tracker.ts';

function rect(top: number) {
	return { left: 0, top, width: 10, height: 10 } as DOMRect;
}

describe('RectTracker', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('measures on scroll and while polling, but not every frame while idle', () => {
		vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
		const element = document.createElement('div');
		let top = 0;
		const measure = vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => rect(top));
		const update = vi.fn();

		const unobserve = RectTracker.observe(element, update);
		expect(update).toHaveBeenCalledTimes(1);

		// Idle: frames go by without measuring
		measure.mockClear();
		vi.advanceTimersByTime(1000);
		expect(measure).not.toHaveBeenCalled();

		// A scroll measures once, and only reports a box that moved
		top = 5;
		window.dispatchEvent(new Event('scroll'));
		vi.advanceTimersByTime(20);
		expect(update).toHaveBeenCalledTimes(2);
		expect(update).toHaveBeenLastCalledWith(rect(5));

		// Polling measures every frame until stopped
		const stop = RectTracker.poll();
		measure.mockClear();
		vi.advanceTimersByTime(100);
		expect(measure.mock.calls.length).toBeGreaterThan(3);

		stop();
		vi.advanceTimersByTime(20);
		measure.mockClear();
		vi.advanceTimersByTime(1000);
		expect(measure).not.toHaveBeenCalled();

		unobserve();
		window.dispatchEvent(new Event('scroll'));
		vi.advanceTimersByTime(20);
		expect(measure).not.toHaveBeenCalled();
	});
});
