# Reading Stream — Project Constraints

## Runtime & TypeScript Rules
- Target Node.js 22.18+ direct type-stripping (no build step, no `tsc` emit).
- Use only erasable TypeScript syntax: no `enum`, no `namespace`, no constructor parameter properties.
- Include `.ts` extensions on all relative imports and use `import type` for type-only imports.
- Zero external dependencies and zero network calls.
- Preserve existing exports and function signatures in `src/index.ts`.

## Verification
- Run `npm test` after every behavioral change (`npm test` executes every `test/**/*.test.ts`).
- Use `npm start` to inspect output on `data/sample.json`, and `node scripts/generate.ts --seed 7 --devices 5 --minutes 10` for larger synthetic streams.

## Domain Invariants
- Never mutate input arrays or reading objects.
- Process readings in arrival order per device:
  1. Drop invalid values (`null`, `NaN`, `±Infinity`, or outside inclusive `validRange`).
  2. Drop duplicate `(deviceId, seq)` pairs even if the earlier reading was rejected (for example, `null` followed by a valid resend drops both).
  3. Drop readings with `ts < maxAcceptedTs - maxLatenessMs` (`ts === maxAcceptedTs - maxLatenessMs` is accepted).
- Only accepted readings advance a device's `maxAcceptedTs` watermark.
- Tumbling window start is `Math.floor(ts / windowMs) * windowMs`.
- Sort string keys (`deviceId`) by plain UTF-16 code-unit comparison (`a < b ? -1 : a > b ? 1 : 0`), never `localeCompare`.

## Tier-Specific Requirements
- `src/summarize.ts`: one `WindowSummary` (`count`, `min`, `max`, `avg`) per `(deviceId, windowStart)` with at least one accepted reading, sorted by `deviceId`, then `windowStart`.
- `src/gaps.ts`: per device, sort accepted readings by `ts`; emit `{ deviceId, start, end }` only when consecutive `ts` values differ by strictly more than `gapMs`, sorted by `deviceId`, then `start`.
- `src/stream.ts`: close and emit a window from `push` as soon as `watermark - maxLatenessMs >= windowStart + windowMs` for that device; keep quiet devices' windows open until `end`. Match `summarize` averages within `1e-9` and keep per-device state bounded by pruning closed windows and expired dedup entries below `watermark - maxLatenessMs`.