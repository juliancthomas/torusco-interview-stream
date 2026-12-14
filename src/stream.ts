import type { Config, Reading, WindowSummary } from './types.ts';
import { admit, compareIds, newDeviceFilter, pruneSeen, type DeviceFilter } from './filter.ts';

export type Stream = {
  /** Accept one reading, in arrival order. Returns any windows that just became final. */
  push(reading: Reading): WindowSummary[];
  /** The input is over. Returns every window still open. */
  end(): WindowSummary[];
};

/** Constant-space accumulator for one window. `avg = sum / count`, summed in arrival order like `summarize`. */
type Acc = { count: number; min: number; max: number; sum: number };

type DeviceState = {
  filter: DeviceFilter;
  /** Open windows by `windowStart`. */
  windows: Map<number, Acc>;
  /** Cutoff at the last `pruneSeen`; pruning runs at most once per `windowMs` of progress. */
  prunedThrough: number;
};

/** Internal sizes, for tests that check memory stays bounded. */
export type StreamStateSize = { devices: number; windows: number; seen: number };

/**
 * Tier 2. A streaming version of `summarize` that holds bounded memory.
 * See "Tier 2" in the README.
 */
export function createStream(config: Config): Stream {
  const { push, end } = createInstrumentedStream(config);
  return { push, end };
}

/** `createStream` plus a `stateSize()` hook. Not exported from `src/index.ts`. */
export function createInstrumentedStream(config: Config): Stream & { stateSize(): StreamStateSize } {
  const { windowMs, maxLatenessMs } = config;
  let devices = new Map<string, DeviceState>();

  const summary = (deviceId: string, windowStart: number, w: Acc): WindowSummary => ({
    deviceId,
    windowStart,
    count: w.count,
    min: w.min,
    max: w.max,
    avg: w.sum / w.count,
  });

  return {
    push(r) {
      let d = devices.get(r.deviceId);
      if (d === undefined) {
        d = { filter: newDeviceFilter(), windows: new Map(), prunedThrough: -Infinity };
        devices.set(r.deviceId, d);
      }

      const before = d.filter.maxAcceptedTs;
      if (!admit(d.filter, r, config)) return [];

      const value = r.value as number; // admit() guarantees a finite number
      const windowStart = Math.floor(r.ts / windowMs) * windowMs;
      const w = d.windows.get(windowStart);
      if (w === undefined) {
        d.windows.set(windowStart, { count: 1, min: value, max: value, sum: value });
      } else {
        w.count++;
        if (value < w.min) w.min = value;
        if (value > w.max) w.max = value;
        w.sum += value;
      }

      if (d.filter.maxAcceptedTs === before) return [];

      // The watermark advanced. Any later reading for this device with ts < cutoff is
      // too late, so a window whose end is <= cutoff can never change again.
      const cutoff = d.filter.maxAcceptedTs - maxLatenessMs;
      const closed: WindowSummary[] = [];
      for (const [start, acc] of d.windows) {
        if (start + windowMs <= cutoff) {
          closed.push(summary(r.deviceId, start, acc));
          d.windows.delete(start);
        }
      }
      if (cutoff - d.prunedThrough >= windowMs) {
        pruneSeen(d.filter, cutoff);
        d.prunedThrough = cutoff;
      }
      return closed.sort((a, b) => a.windowStart - b.windowStart);
    },

    end() {
      const out: WindowSummary[] = [];
      for (const [deviceId, d] of devices) {
        for (const [start, acc] of d.windows) out.push(summary(deviceId, start, acc));
      }
      devices = new Map();
      return out.sort((a, b) => compareIds(a.deviceId, b.deviceId) || a.windowStart - b.windowStart);
    },

    stateSize() {
      let windows = 0;
      let seen = 0;
      for (const d of devices.values()) {
        windows += d.windows.size;
        seen += d.filter.seen.size;
      }
      return { devices: devices.size, windows, seen };
    },
  };
}
