import type { WindowSummary } from './types.ts';

/** Constant-space accumulator for one window. `avg = sum / count`. */
export type Acc = { count: number; min: number; max: number; sum: number };

/**
 * Add `value` at `ts` to its tumbling window in `windows` (keyed by `windowStart`).
 * `summarize` and the stream both use this, in arrival order, so their sums match exactly.
 */
export function addToWindow(windows: Map<number, Acc>, windowMs: number, ts: number, value: number): void {
  const windowStart = Math.floor(ts / windowMs) * windowMs;
  const w = windows.get(windowStart);
  if (w === undefined) {
    windows.set(windowStart, { count: 1, min: value, max: value, sum: value });
    return;
  }
  w.count++;
  if (value < w.min) w.min = value;
  if (value > w.max) w.max = value;
  w.sum += value;
}

export function toSummary(deviceId: string, windowStart: number, w: Acc): WindowSummary {
  return { deviceId, windowStart, count: w.count, min: w.min, max: w.max, avg: w.sum / w.count };
}
