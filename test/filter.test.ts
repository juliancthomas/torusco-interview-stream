// Cross-cutting filter tests: rules shared by `summarize`, `detectGaps` and `createStream`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStream,
  detectGaps,
  summarize,
  type Config,
  type Reading,
  type WindowSummary,
} from '../src/index.ts';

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

/** Every window the stream emits, from all `push` calls and `end`, sorted like `summarize`. */
function runStream(readings: Reading[], c: Config = config): WindowSummary[] {
  const s = createStream(c);
  const out: WindowSummary[] = [];
  for (const reading of readings) out.push(...s.push(reading));
  out.push(...s.end());
  return out.sort(
    (a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0) || a.windowStart - b.windowStart,
  );
}

test('null followed by a valid resend of the same seq drops both (all three APIs)', () => {
  const readings = [
    r('a', 0, 10, 1),
    r('a', 1_000, null, 2),
    r('a', 1_000, 50, 2), // resend of the rejected seq 2: still a duplicate
    r('a', 2_000, 20, 3),
  ];

  const expected = [{ deviceId: 'a', windowStart: 0, count: 2, min: 10, max: 20, avg: 15 }];
  assert.deepEqual(summarize(readings, config), expected);
  assert.deepEqual(runStream(readings), expected);

  // With gapMs = 1_500, the 0 -> 2_000 step is a gap only if seq 2 was dropped.
  assert.deepEqual(detectGaps(readings, { ...config, gapMs: 1_500 }), [
    { deviceId: 'a', start: 0, end: 2_000 },
  ]);
});

test('NaN and ±Infinity values followed by a valid resend drop both', () => {
  const readings = [
    r('a', 0, NaN, 1),
    r('a', 0, 1, 1),
    r('a', 100, Infinity, 2),
    r('a', 100, 2, 2),
    r('a', 200, -Infinity, 3),
    r('a', 200, 3, 3),
    r('a', 300, 4, 4),
  ];
  const expected = [{ deviceId: 'a', windowStart: 0, count: 1, min: 4, max: 4, avg: 4 }];
  assert.deepEqual(summarize(readings, config), expected);
  assert.deepEqual(runStream(readings), expected);
});

test('a too-late first copy still blocks a later resend of the same seq', () => {
  const readings = [
    r('a', 10_000, 1, 1),
    r('a', 1_000, 2, 2), // too late (9 000 behind 10 000), but seq 2 has now arrived
    r('a', 9_000, 3, 2), // same seq, within lateness: still a duplicate
    r('a', 11_000, 4, 3),
  ];
  const expected = [{ deviceId: 'a', windowStart: 0, count: 2, min: 1, max: 4, avg: 2.5 }];
  assert.deepEqual(summarize(readings, config), expected);
  assert.deepEqual(runStream(readings), expected);
});

test('summarize, detectGaps and createStream never mutate the input', () => {
  const readings: Reading[] = [
    r('b', 70_000, 30, 1),
    r('a', 0, 10, 1),
    r('a', 0, 99, 1), // duplicate
    r('a', 5_000, null, 2), // invalid
    r('a', 5_000, 11, 2), // resend of invalid
    r('a', 30_000, 200, 3), // out of range
    r('a', 65_000, 12, 4),
    r('a', 50_000, 13, 5), // too late (65_000 - 5_000 = 60_000)
    r('a', 60_000, 14, 6), // exactly on the lateness boundary: accepted
    r('a', 200_000, 15, 7), // gap and window close
    r('b', 10_000, 31, 2), // b is late
    r('a', NaN, 16, 8), // non-finite ts
    r('a', Infinity, 17, 9),
    r('b', -Infinity, 32, 3),
    r('b', 71_000, NaN, 4),
    r('b', 72_000, -Infinity, 5),
  ];
  const snapshot = structuredClone(readings);
  const refs = [...readings];

  summarize(readings, config);
  assert.deepEqual(readings, snapshot, 'summarize mutated the input');

  detectGaps(readings, config);
  assert.deepEqual(readings, snapshot, 'detectGaps mutated the input');

  const s = createStream(config);
  for (const reading of readings) s.push(reading);
  s.end();
  assert.deepEqual(readings, snapshot, 'createStream mutated the input');

  // Same array, same objects, same order.
  assert.equal(readings.length, refs.length);
  readings.forEach((reading, i) => assert.equal(reading, refs[i], `element ${i} was replaced`));
});

test('readings with non-finite ts are dropped and do not move the watermark', () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    const readings = [
      r('a', 10_000, 10, 1),
      r('a', bad, 50, 2),
      // If `bad` had been accepted, Infinity would make this too late and NaN could poison the
      // watermark; -Infinity would land in a -Infinity window.
      r('a', 20_000, 20, 3),
      r('a', 15_500, 30, 4), // within lateness of 20_000, so accepted only if the watermark is 20_000
    ];
    const expected = [{ deviceId: 'a', windowStart: 0, count: 3, min: 10, max: 30, avg: 20 }];
    assert.deepEqual(summarize(readings, config), expected, `summarize, ts=${bad}`);
    assert.deepEqual(runStream(readings), expected, `createStream, ts=${bad}`);
    assert.deepEqual(detectGaps(readings, { ...config, gapMs: 5_000 }), [
      { deviceId: 'a', start: 10_000, end: 15_500 },
    ], `detectGaps, ts=${bad}`);
  }
});

test('a later reading with a finite ts still closes windows after non-finite ones', () => {
  const s = createStream(config);
  assert.deepEqual(s.push(r('a', 1_000, 5, 1)), []);
  assert.deepEqual(s.push(r('a', NaN, 6, 2)), []);
  assert.deepEqual(s.push(r('a', Infinity, 7, 3)), []);
  assert.deepEqual(s.push(r('a', 65_000, 8, 4)), [
    { deviceId: 'a', windowStart: 0, count: 1, min: 5, max: 5, avg: 5 },
  ]);
  assert.deepEqual(s.end(), [{ deviceId: 'a', windowStart: 60_000, count: 1, min: 8, max: 8, avg: 8 }]);
});
