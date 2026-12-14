import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStream, summarize, type Config, type Reading, type WindowSummary } from '../src/index.ts';
import { createInstrumentedStream } from '../src/stream.ts';
import { generate } from '../scripts/generate.ts';

const config: Config = {
  windowMs: 60_000,
  maxLatenessMs: 5_000,
  gapMs: 10_000,
  validRange: { min: -40, max: 125 },
};

let nextSeq = 1_000;
const r = (deviceId: string, ts: number, value: number | null, seq = nextSeq++): Reading => ({
  deviceId,
  ts,
  seq,
  value,
});

const byKey = (a: WindowSummary, b: WindowSummary) =>
  (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0) || a.windowStart - b.windowStart;

/** Every window the stream emits, from all `push` calls and `end`, sorted like `summarize`. */
function runStream(readings: Reading[], c: Config = config): WindowSummary[] {
  const s = createStream(c);
  const out: WindowSummary[] = [];
  for (const reading of readings) out.push(...s.push(reading));
  out.push(...s.end());
  return out.sort(byKey);
}

/** Same windows as `summarize`, each exactly once, averages within 1e-9. */
function assertParity(readings: Reading[], c: Config = config): void {
  const expected = summarize(readings, c);
  const actual = runStream(readings, c);
  const keys = actual.map((w) => `${w.deviceId}\u0000${w.windowStart}`);
  assert.equal(new Set(keys).size, keys.length, 'a window was emitted more than once');
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    const { avg: ea, ...e } = expected[i];
    const { avg: aa, ...a } = actual[i];
    assert.deepEqual(a, e);
    assert.ok(Math.abs(aa - ea) <= 1e-9, `avg ${aa} vs ${ea}`);
  }
}

test('parity with summarize on out-of-order, duplicate and invalid input', () => {
  assertParity([
    r('b', 61_000, 5),
    r('a', 10_000, 1),
    r('a', 6_000, 3), // out of order, accepted
    r('a', 5_000, 5), // exactly maxLatenessMs behind, accepted
    r('a', 4_999, 100), // too late
    r('a', 2_000, 7, 1),
    r('a', 2_000, 8, 1), // duplicate
    r('a', 3_000, NaN),
    r('a', 3_500, Infinity),
    r('a', 3_700, 126),
    r('b', 62_000, -40),
    r('a', 70_000, 4),
    r('a', 66_000, 9), // 4 000 behind, accepted
    r('b', 200_000, 125),
    r('a', 130_000, 0.1),
    r('a', 130_001, 0.2),
    r('a', 130_002, 0.7),
    r('b', 61_500, 1), // too late for b
  ]);
});

test('parity with summarize on the sample data', () => {
  const readings: Reading[] = JSON.parse(readFileSync(new URL('../data/sample.json', import.meta.url), 'utf8'));
  assertParity(readings);
});

test('parity with summarize on generated streams', () => {
  for (const seed of [1, 2, 3, 7, 42]) {
    assertParity(generate({ seed, devices: 5, minutes: 10 }));
  }
});

test('an invalid reading followed by a valid resend drops both', () => {
  const s = createStream(config);
  assert.deepEqual(s.push(r('a', 1_000, null, 7)), []);
  assert.deepEqual(s.push(r('a', 1_000, 5, 7)), []);
  assert.deepEqual(s.push(r('a', 2_000, 3)), []);
  assert.deepEqual(s.end(), [{ deviceId: 'a', windowStart: 0, count: 1, min: 3, max: 3, avg: 3 }]);
});

test('a window closes exactly when watermark - maxLatenessMs reaches its end', () => {
  const s = createStream(config);
  assert.deepEqual(s.push(r('a', 1_000, 1)), []);
  assert.deepEqual(s.push(r('a', 64_000, 2)), []);
  // ts === watermark - maxLatenessMs is still accepted into window 0.
  assert.deepEqual(s.push(r('a', 59_000, 3)), []);
  // 64 999 - 5 000 = 59 999 < 60 000: still open.
  assert.deepEqual(s.push(r('a', 64_999, 4)), []);
  // 65 000 - 5 000 = 60 000 >= 60 000: closes now.
  assert.deepEqual(s.push(r('a', 65_000, 5)), [{ deviceId: 'a', windowStart: 0, count: 2, min: 1, max: 3, avg: 2 }]);
  assert.deepEqual(s.end(), [{ deviceId: 'a', windowStart: 60_000, count: 3, min: 2, max: 5, avg: 11 / 3 }]);
});

test('a quiet device keeps its windows open until end(), whatever other devices do', () => {
  const s = createStream(config);
  const emitted: WindowSummary[] = [];
  emitted.push(...s.push(r('quiet', 1_000, 7)));
  for (let ts = 2_000; ts <= 600_000; ts += 1_000) emitted.push(...s.push(r('busy', ts, 1)));
  assert.ok(emitted.length > 0, 'busy device should have closed windows');
  assert.ok(emitted.every((w) => w.deviceId === 'busy'));
  assert.deepEqual(
    s.end().filter((w) => w.deviceId === 'quiet'),
    [{ deviceId: 'quiet', windowStart: 0, count: 1, min: 7, max: 7, avg: 7 }],
  );
});

test('rejected readings never emit anything', () => {
  const s = createStream(config);
  s.push(r('a', 100_000, 1));
  assert.deepEqual(s.push(r('a', 1_000, 1)), []); // too late
  assert.deepEqual(s.push(r('a', 200_000, null)), []); // invalid; must not advance the watermark
  assert.deepEqual(s.end(), [{ deviceId: 'a', windowStart: 60_000, count: 1, min: 1, max: 1, avg: 1 }]);
});

test('internal state stays bounded over 100 000+ generated readings', () => {
  const devices = 10;
  const readings = generate({ seed: 11, devices, minutes: 180 });
  assert.ok(readings.length >= 100_000, `only ${readings.length} readings`);

  const s = createInstrumentedStream(config);
  const emitted: WindowSummary[] = [];
  let maxWindows = 0;
  let maxSeen = 0;
  for (const reading of readings) {
    emitted.push(...s.push(reading));
    const { windows, seen } = s.stateSize();
    if (windows > maxWindows) maxWindows = windows;
    if (seen > maxSeen) maxSeen = seen;
  }

  // The generator sends about one reading per second per device. `seen` holds seqs with
  // ts >= cutoff - windowMs (pruning runs once per windowMs), so per device it holds at
  // most about (windowMs + maxLatenessMs) / 1 000 entries plus a little that arrived ahead.
  const perDeviceSeen = (config.windowMs * 2 + config.maxLatenessMs) / 1_000;
  assert.ok(maxSeen <= devices * perDeviceSeen, `seen peaked at ${maxSeen}`);
  // At most the current window and the one before it can be open for each device.
  assert.ok(maxWindows <= devices * 2, `windows peaked at ${maxWindows}`);
  // Nearly everything was emitted from push, not held until end().
  const rest = s.end();
  assert.ok(rest.length <= devices * 2);
  assert.equal(s.stateSize().windows, 0);

  const all = [...emitted, ...rest].sort(byKey);
  assert.deepEqual(
    all.map((w) => [w.deviceId, w.windowStart, w.count]),
    summarize(readings, config).map((w) => [w.deviceId, w.windowStart, w.count]),
  );
});
