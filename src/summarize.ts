import type { Config, Reading, WindowSummary } from './types.ts';
import { acceptedByDevice, compareIds } from './filter.ts';
import { addToWindow, toSummary, type Acc } from './window.ts';

/**
 * Tier 1. Clean `readings` (given in arrival order) and summarize each
 * device's accepted readings per window. See "Rules" in the README.
 */
export function summarize(readings: Reading[], config: Config): WindowSummary[] {
  const out: WindowSummary[] = [];
  for (const [deviceId, accepted] of acceptedByDevice(readings, config)) {
    const windows = new Map<number, Acc>();
    // admit() guarantees a finite number for every accepted reading.
    for (const r of accepted) addToWindow(windows, config.windowMs, r.ts, r.value as number);
    for (const [windowStart, w] of windows) out.push(toSummary(deviceId, windowStart, w));
  }
  return out.sort((a, b) => compareIds(a.deviceId, b.deviceId) || a.windowStart - b.windowStart);
}
