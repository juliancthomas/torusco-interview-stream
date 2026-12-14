import type { Config, Reading } from './types.ts';

/** Per-device arrival-order state shared by `summarize`, `detectGaps` and the stream. */
export type DeviceFilter = {
  /** Newest `ts` accepted so far for this device (`-Infinity` before the first one). */
  maxAcceptedTs: number;
  /** Every recorded `seq` for this device, mapped to its `ts`. */
  seen: Map<number, number>;
};

export function newDeviceFilter(): DeviceFilter {
  return { maxAcceptedTs: -Infinity, seen: new Map() };
}

/**
 * Decide whether `r` is accepted, updating `f`. Call in arrival order.
 * Never mutates `r`.
 */
export function admit(f: DeviceFilter, r: Reading, c: Config): boolean {
  // A non-finite ts could poison the watermark (NaN) or never be prunable; drop it.
  if (!Number.isFinite(r.ts)) return false;

  // Too late. Not recorded: a resend has the same ts and the watermark only rises,
  // so the resend would be too late as well.
  if (r.ts < f.maxAcceptedTs - c.maxLatenessMs) return false;

  // Duplicate (deviceId, seq). Recorded before the validity check so that an invalid
  // first copy still blocks every later resend.
  if (f.seen.has(r.seq)) return false;
  f.seen.set(r.seq, r.ts);

  const v = r.value;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < c.validRange.min || v > c.validRange.max) {
    return false;
  }

  if (r.ts > f.maxAcceptedTs) f.maxAcceptedTs = r.ts;
  return true;
}

/** Forget seqs whose ts is below `cutoff`; any resend of them would be too late anyway. */
export function pruneSeen(f: DeviceFilter, cutoff: number): void {
  for (const [seq, ts] of f.seen) {
    if (ts < cutoff) f.seen.delete(seq);
  }
}

/** Plain UTF-16 code-unit order, never `localeCompare`. */
export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Accepted readings per device, each list in arrival order. Input is not mutated. */
export function acceptedByDevice(readings: readonly Reading[], c: Config): Map<string, Reading[]> {
  const filters = new Map<string, DeviceFilter>();
  const out = new Map<string, Reading[]>();
  for (const r of readings) {
    let f = filters.get(r.deviceId);
    if (f === undefined) {
      f = newDeviceFilter();
      filters.set(r.deviceId, f);
    }
    if (!admit(f, r, c)) continue;
    let list = out.get(r.deviceId);
    if (list === undefined) {
      list = [];
      out.set(r.deviceId, list);
    }
    list.push(r);
  }
  return out;
}
