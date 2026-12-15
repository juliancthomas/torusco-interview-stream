# Notes

I completed **Tier 1** and both parts of **Tier 2** (`detectGaps` and a bounded-memory `createStream`), and skipped **Tier 3**. All three entry points share one arrival-order filter, so the drop rules are written once.

## What I did

- **Shared filter (`src/filter.ts`).** `admit()` applies the rules per device in arrival order:
  1. Check and record `(deviceId, seq)` first. A first copy dropped for any reason (invalid or late) still blocks every later resend.
  2. Drop the reading as too late if `ts < maxAcceptedTs - maxLatenessMs`.
  3. Drop invalid values.

  Only accepted readings move `maxAcceptedTs`.
- **Tier 1 (`src/summarize.ts`).** Groups accepted readings into tumbling windows and sorts by `deviceId` (plain code-unit comparison), then `windowStart`. The window accumulator lives in `src/window.ts` and the stream uses the same code, so the two agree by construction.
- **Gaps (`src/gaps.ts`).** Sorts a copy of each device's accepted timestamps and reports steps strictly greater than `gapMs`.
- **Streaming (`src/stream.ts`).** Per device, the stream keeps:
  - the watermark,
  - one `{count, min, max, sum}` per open window,
  - a `seq → ts` map for deduplication.

  A window closes from `push` once `watermark - maxLatenessMs >= windowStart + windowMs`. From then on, any reading that could land in it is too late. A quiet device's windows stay open until `end()`.
- **Bounded memory.** Dedup entries with `ts` below `watermark - maxLatenessMs` are pruned: any resend of them would be too late anyway. Pruning runs at most once per `windowMs` of watermark progress. A test-only `createInstrumentedStream().stateSize()` hook measures state. Over 109,954 generated readings from 10 devices, state peaked at 640 remembered seqs and 20 open windows. With pruning disabled, it peaked at 106,701 seqs.
- **Tests.**
  - Stream parity with `summarize` on hand-built input, the sample data and five generated seeds.
  - Exact window-close timing and quiet devices.
  - A late or invalid first copy blocking its resend.
  - Input immutability across all three APIs.
  - Gap boundary cases.

## What I skipped, and why

- **Tier 3 (`p95`).** I chose to make Tier 1 and Tier 2 solid and to show the memory bound, rather than do Tier 3 in a rush.

## Assumptions and limitations

- **Resends keep the original `ts`, as the README states.** Pruning relies on this. A resend that arrives after its seq was pruned and carries a newer `ts` could be accepted again.
- **Non-finite `ts`.** A reading with a `NaN` or `±Infinity` `ts` is dropped before any other rule. The README doesn't cover this, but a `NaN` would poison the watermark.
- **What the bound depends on.**
  - The `seq` map holds roughly `windowMs + maxLatenessMs` of readings per device, because pruning is throttled to once per window. A large `windowMs` makes that window bigger.
  - Device entries are never evicted, so memory also grows with the number of distinct devices.
  - A device that sends only invalid readings never advances its watermark, so its `seq` map is never pruned. The rules require remembering rejected seqs, so I documented this rather than break the rule.

## How I used AI

I used Claude Code throughout (transcripts in `transcripts/`; project rules in `CLAUDE.md`), working **Explore → Plan → Implement → Verify → Commit**:

1. **Explore.** I had it read the README, types and existing tests and list the pinned edge cases, with no edits allowed.
2. **Plan.** In plan mode, I asked for a plan and then tightened four details myself:
   - the non-finite `ts` guard,
   - using `prunedThrough` to throttle pruning,
   - keeping `summarize.test.ts` untouched,
   - not committing generated data.
3. **Implement.** One tier at a time, running `npm test` after each.
4. **Verify.** I checked that the memory test can actually fail: with pruning switched off, it does.
5. **Commit.** One commit per step.


## Next, with more time

- **`p95`.** Exact (sort the window's values) for small windows, or a fixed-memory sketch (t-digest or DDSketch) if window sizes are unbounded.
- **Faster dedup expiry.** Store dedup seqs in buckets by window, so a bucket can be dropped in O(1) when its window closes instead of scanning the map.
- **Fuzz tests.** Property-based tests comparing `createStream` with `summarize` over random arrival orders and duplicate bursts.
- **Spam devices.** A cap on devices that send only invalid readings.
