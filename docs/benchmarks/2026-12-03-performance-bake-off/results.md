# Benchmark results — 2026-12-03

Baseline: `main` @ b465105 (the [design doc](../../2026-12-03-performance-optimization-design.md)
commit). Candidates: the heads of PRs
[#94 (A)](https://github.com/boringcode-dev/boring-signal/pull/94),
[#93 (B)](https://github.com/boringcode-dev/boring-signal/pull/93),
[#96 (C)](https://github.com/boringcode-dev/boring-signal/pull/96), and
[#95 (BA)](https://github.com/boringcode-dev/boring-signal/pull/95).

Setup: a fresh worktree per candidate, `npm ci`, one identical local D1 snapshot (20 Hacker News,
16 GitHub, 50 Hugging Face items; 12 cards rendered), `wrangler dev --local` on 127.0.0.1:8788
restarted per candidate with the edge cache flushed.

## Cold load (median of 3, fresh browser profile/context)

| Candidate | Transfer B | app.js gzip B | app.js raw B | LCP ms (observer) | CLS | Post-GC JS heap B | Heap snapshot B | Renderer RSS KB | Chrome tree KB | Console errors |
|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 85,486 | 53,852 | 233,090 | 72 | 0.00012 | 1,325,852 | 5,230,883 | 537,040 | 948,400 | 0 |
| A | 58,770 | 30,324 | 98,159 | 72 | 0.00012 | 1,287,772 | 4,769,193 | 534,400 | 944,688 | 0 |
| B | 58,241 | 30,080 | 97,305 | 56 | 0.00012 | 1,289,828 | 4,718,118 | 534,560 | 946,272 | 0 |
| C | 80,822 | 49,187 | 212,959 | 52 | 0.00012 | 1,317,564 | 5,180,818 | 536,976 | 950,176 | 0 |
| BA | 58,436 | 30,296 | 98,107 | 52 | 0.00012 | 1,289,180 | 4,814,077 | 535,200 | 947,376 | 0 |

The heap-snapshot column is a single post-GC snapshot per candidate, summed `self_size`; it is
noisier than the CDP heap column and not numerically comparable to it.

## Lighthouse — cold (fresh profile; median of 3)

| Candidate | Perf | A11y | BP | SEO | LCP desktop | LCP mobile | TBT desktop | TBT mobile | CLS desktop | CLS mobile | Bytes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 100 | 100 | 100 | 100 | 222 | 832 | 0 | 0 | 0.001 | 0.003 | 101,356 |
| A | 100 | 100 | 100 | 100 | 217 | 802 | 0 | 0 | 0.001 | 0.003 | 74,625 |
| B | 100 | 100 | 100 | 100 | 215 | 803 | 0 | 0 | 0.001 | 0.003 | 74,101 |
| C | 100 | 100 | 100 | 100 | 216 | 803 | 0 | 0 | 0.001 | 0.003 | 96,692 |
| BA | 100 | 100 | 100 | 100 | 218 | 804 | 0 | 0 | 0.001 | 0.003 | 74,295 |

## Lighthouse — warm (persistent profile, no storage reset; median of 3)

| Candidate | Perf | A11y | BP | SEO | LCP desktop | LCP mobile | TBT desktop | TBT mobile | CLS desktop | CLS mobile | Cached bytes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 100 | 100 | 100 | 100 | 332 | 998 | 0 | 14 | 0.000 | 0.003 | 1,110 |
| A | 100 | 100 | 100 | 100 | 171 | 636 | 0 | 0 | 0.001 | 0.003 | 1,110 |
| B | 100 | 100 | 100 | 100 | 171 | 637 | 0 | 0 | 0.001 | 0.003 | 1,110 |
| C | 100 | 100 | 100 | 100 | 326 | 1,029 | 0 | 0 | 0.000 | 0.003 | 1,110 |
| BA | 100 | 100 | 100 | 100 | 202 | 669 | 0 | 0 | 0.001 | 0.003 | 1,110 |

## Method notes

- The Chrome DevTools MCP Lighthouse build omits the performance category, so performance scores
  and LCP/TBT/CLS came from `npx lighthouse@latest` (the same Lighthouse engine), with
  `--preset=desktop` and default mobile emulation. The MCP audit cross-checked
  accessibility/best-practices/SEO at 100/100/100 on the baseline. LCP/TBT/CLS are Lighthouse's
  trace-derived audit values (three runs per condition, median).
- Cold = fresh browser profile (Lighthouse) or fresh incognito-style context (Playwright), with no
  service worker on first load and an empty HTTP cache. Warm = persistent profile with
  `--disable-storage-reset` after a warm-up run, so the service worker and HTTP cache are active.
- Transferred bytes: Playwright `PerformanceResourceTiming.transferSize` (gzip on the wire) plus
  Lighthouse `total-byte-weight`; the two use different accounting and are not directly comparable.
- JS heap: CDP `HeapProfiler.collectGarbage` then `Runtime.getHeapUsage`, idle 5 s after load,
  three runs, median. Process memory: renderer and whole-tree RSS summed from the Chrome process
  tree, three fresh-browser samples, median. `SystemInfo.getProcessInfo` was unavailable because
  the MCP browser runs with `--remote-debugging-pipe`.
- Console errors: zero in every cold run. Opening a preview issues `GET /api/saved?url=…`, which
  returns 404 when the article is not saved; the browser logs that as a console error on every
  candidate, so it is pre-existing rather than a regression.
- Local dev numbers are relative (`wrangler dev --local`), not production scores.
