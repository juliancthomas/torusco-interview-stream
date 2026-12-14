import type { Config, Gap, Reading } from './types.ts';
import { acceptedByDevice, compareIds } from './filter.ts';

/**
 * Tier 2. Report every gap in each device's accepted readings.
 * See "Tier 2" in the README.
 */
export function detectGaps(readings: Reading[], config: Config): Gap[] {
  const out: Gap[] = [];
  for (const [deviceId, accepted] of acceptedByDevice(readings, config)) {
    // Sort a copy of the timestamps; the accepted list holds references to input readings.
    const ts = accepted.map((r) => r.ts).sort((a, b) => a - b);
    for (let i = 1; i < ts.length; i++) {
      if (ts[i] - ts[i - 1] > config.gapMs) out.push({ deviceId, start: ts[i - 1], end: ts[i] });
    }
  }
  return out.sort((a, b) => compareIds(a.deviceId, b.deviceId) || a.start - b.start);
}
