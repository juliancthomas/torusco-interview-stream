# Notes

I completed **Tier 1** and both **Tier 2** parts (`detectGaps` and bounded `createStream`), and intentionally skipped **Tier 3** (`p95`) to stay within the 1-hour target. All three entry points share a single pure arrival-order filter, and unit tests verify every completed requirement—including bounded state under load.

## What I completed

- **Shared arrival-order filter (`src/filter.ts`):**
  - Implemented once and reused across `summarize`, `detectGaps`, and `createStream` without mutating input arrays or reading objects.
  - Drops non-finite timestamps (`NaN`, `±Infinity`) before recording `seq` so `maxAcceptedTs` can never become `NaN`.
  - Drops readings with `ts < maxAcceptedTs - maxLatenessMs` as too late (`ts === maxAcceptedTs - maxLatenessMs` is accepted).
  - Checks and records `(deviceId, seq)` before validating `value` on non-late readings, so an invalid first arrival (such as `null`) still blocks subsequent resends.
  - Advances `maxAcceptedTs` only on accepted readings, and sorts string IDs via plain UTF-16 code-unit comparison (`a < b ? -1 : a > b ? 1 : 0`) rather than `localeCompare`.
- **Tier 1 — window summaries (`src/summarize.ts`):**
  - Aggregates each device's accepted readings into tumbling windows (`Math.floor(ts / windowMs) * windowMs`) reporting `{ count, min, max, avg }` (`avg = sum / count`), sorted by `deviceId` then `windowStart`.
  - Preserves all public signatures and exports in `src/index.ts`, leaving `test/summarize.test.ts` untouched.
- **Tier 2 — gap detection (`src/gaps.ts`, `test/gaps.test.ts`):**
  - Copies and numerically sorts each device's accepted timestamps, emitting `{ deviceId, start, end }` whenever consecutive timestamps differ by strictly more than `gapMs` (sorted by `deviceId` then `start`).
  - Tests cover six edge cases:
    - Dropped readings inside outages.
    - Exact `gapMs` vs. `gapMs + 1` boundaries.
    - Identical timestamps with distinct `seq` values.
    - Single-reading devices.
    - UTF-16 `deviceId` sorting.
    - Input non-mutation.
- **Tier 2 — bounded streaming (`src/stream.ts`, `test/stream.test.ts`):**
  - Tracks per-device watermarks (`maxAcceptedTs`), constant-space window accumulators (`{ count, min, max, sum }`, summed in arrival order to match `summarize` well within `1e-9`), and a per-device `Map<number, number>` (`seq -> ts`) for deduplication.
  - Closes and emits a window from `push` once `maxAcceptedTs - maxLatenessMs >= windowStart + windowMs` for that device; quiet devices hold open windows until `end()`.
  - Throttles pruning to run at most once per `windowMs` of watermark progress via `prunedThrough`, deleting `seen` entries with `ts < cutoff`.
  - Measured across **109,954 generated readings over 10 devices**: `createInstrumentedStream(...).stateSize()` peaked at **633 remembered `seq` entries** and **20 open windows** (versus **106,701 `seq` entries** when pruning was disabled).
- **Filter unit tests (`test/filter.test.ts`):**
  - Covers `null`-then-valid-resend dropping both, non-finite timestamps, and `structuredClone` immutability checks across `summarize`, `detectGaps`, and `createStream`.

## What I skipped, and why

- **Tier 3 (`p95`):** Skipped intentionally to keep scope aligned with the 1-hour target and ensure Tier 1 and both parts of Tier 2 (including bounded-memory verification) are solid and well-tested.
- **Zero extra dependencies:** Kept Node.js 22.18+ direct type-stripping with erasable TypeScript syntax, `.ts` relative imports, and `import type`.

## Assumptions and limitations

- **Resends keep `(seq, ts)`:** Per the README, resent readings carry the original `seq` and `ts`. Pruning `seen` entries below `cutoff = maxAcceptedTs - maxLatenessMs` relies on this: any resend of a pruned entry has `ts < cutoff` and is rejected by the lateness check. If a resend arrived with a newer `ts` after pruning, it could be accepted again.
- **Per-device state bound:** Because pruning runs when `cutoff - prunedThrough >= windowMs`, `seen` retains entries down to roughly `cutoff - windowMs` (at most one extra window of `seq`s) in exchange for avoiding a full map scan on every reading. Total memory still scales with the number of distinct devices holding open windows (quiet devices remain buffered until `end()`).
- **Adversarial invalid-only stream:** If a device sends only invalid readings with ever-increasing timestamps, its `maxAcceptedTs` watermark never advances, so its `seen` map grows because the rules require remembering rejected `seq`s. The bound holds as long as accepted readings continue advancing the watermark.

## What I would do next with more time

- Add `p95` to `WindowSummary` (exact sorted reservoir for modest window sizes, or a fixed-memory sketch such as t-digest/DDSketch if window cardinality is unbounded) and update the summary tests to match.
- Replace `Map<seq, ts>` with window-aligned deduplication buckets so dedup sets are dropped in `O(1)` alongside closed windows rather than scanning the map once per `windowMs`.
- Add property-based fuzzing comparing `createStream` against `summarize` across randomized arrival permutations, clock skew, and duplicate bursts, plus a configurable cap or quarantine policy for invalid packets carrying far-future timestamps.