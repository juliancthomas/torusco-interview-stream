import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectGaps, type Config, type Reading } from '../src/index.ts';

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

test('no readings gives no gaps', () => {
  assert.deepEqual(detectGaps([], config), []);
});

test('a device with a single accepted reading has no gaps', () => {
  assert.deepEqual(detectGaps([r('a', 1_000, 1)], config), []);
});

test('a device whose only accepted reading is surrounded by dropped ones has no gaps', () => {
  assert.deepEqual(detectGaps([r('a', 1_000, null), r('a', 50_000, 1), r('a', 90_000, 999)], config), []);
});

test('a difference of exactly gapMs is not a gap; gapMs + 1 is', () => {
  assert.deepEqual(detectGaps([r('a', 0, 1), r('a', 10_000, 1)], config), []);
  assert.deepEqual(detectGaps([r('a', 0, 1), r('a', 10_001, 1)], config), [{ deviceId: 'a', start: 0, end: 10_001 }]);
});

test('gaps use ts order, not arrival order', () => {
  // Arrives 4 000, 0, 20 000, 15 000: sorted ts are 0, 4 000, 15 000, 20 000.
  const out = detectGaps([r('a', 4_000, 1), r('a', 0, 1), r('a', 20_000, 1), r('a', 15_000, 1)], config);
  assert.deepEqual(out, [{ deviceId: 'a', start: 4_000, end: 15_000 }]);
});

test('dropped readings inside an outage do not fill it', () => {
  const out = detectGaps(
    [
      r('a', 0, 1),
      r('a', 5_000, null), // invalid
      r('a', 7_000, 9_999), // out of range
      r('a', 8_000, null, 7), // invalid first copy...
      r('a', 8_000, 2, 7), // ...poisons its valid resend
      r('a', 20_000, 1),
      r('a', 12_000, 1), // too late: 8 000 behind 20 000
    ],
    config,
  );
  assert.deepEqual(out, [{ deviceId: 'a', start: 0, end: 20_000 }]);
});

test('identical timestamps with distinct seqs are both kept and make no zero-length gap', () => {
  const out = detectGaps([r('a', 0, 1, 1), r('a', 0, 2, 2), r('a', 30_000, 1, 3), r('a', 30_000, 2, 4)], config);
  assert.deepEqual(out, [{ deviceId: 'a', start: 0, end: 30_000 }]);
});

test('multiple gaps on one device are sorted by start', () => {
  const out = detectGaps([r('a', 140_000, 1), r('a', 100_000, 1), r('a', 120_000, 1)], {
    ...config,
    maxLatenessMs: 1_000_000,
  });
  assert.deepEqual(out, [
    { deviceId: 'a', start: 100_000, end: 120_000 },
    { deviceId: 'a', start: 120_000, end: 140_000 },
  ]);
});

test('deviceIds sort by UTF-16 code units, not locale order', () => {
  // Code units: 'Z' (0x5A) < 'a' (0x61) < 'f' (0x66) < 'é' (0xE9),
  // and the surrogate pair of '😀' (0xD83D…) < '～' (0xFF5E).
  // localeCompare would put 'a' before 'Z' and 'é' before 'f'.
  const ids = ['é', '～', 'f', 'a', '😀', 'Z'];
  const readings = ids.flatMap((id) => [r(id, 0, 1), r(id, 20_000, 1)]);
  assert.deepEqual(
    detectGaps(readings, config).map((g) => g.deviceId),
    ['Z', 'a', 'f', 'é', '😀', '～'],
  );
});

test('does not mutate the input', () => {
  const readings = [r('b', 20_000, 1), r('a', 0, null), r('b', 0, 1), r('a', 30_000, 2)];
  const before = structuredClone(readings);
  detectGaps(readings, config);
  assert.deepEqual(readings, before);
});
