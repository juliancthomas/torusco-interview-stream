import type { Config, Reading, WindowSummary } from './types.ts';
import { acceptedByDevice, compareIds } from './filter.ts';

/**
 * Tier 1. Clean `readings` (given in arrival order) and summarize each
 * device's accepted readings per window. See "Rules" in the README.
 */
export function summarize(readings: Reading[], config: Config): WindowSummary[] {
  const out: WindowSummary[] = [];
  for (const [deviceId, accepted] of acceptedByDevice(readings, config)) {
    const windows = new Map<number, { count: number; min: number; max: number; sum: number }>();
    for (const r of accepted) {
      const value = r.value as number; // admit() guarantees a finite number
      const windowStart = Math.floor(r.ts / config.windowMs) * config.windowMs;
      const w = windows.get(windowStart);
      if (w === undefined) {
        windows.set(windowStart, { count: 1, min: value, max: value, sum: value });
      } else {
        w.count++;
        if (value < w.min) w.min = value;
        if (value > w.max) w.max = value;
        w.sum += value;
      }
    }
    for (const [windowStart, w] of windows) {
      out.push({ deviceId, windowStart, count: w.count, min: w.min, max: w.max, avg: w.sum / w.count });
    }
  }
  return out.sort((a, b) => compareIds(a.deviceId, b.deviceId) || a.windowStart - b.windowStart);
}
