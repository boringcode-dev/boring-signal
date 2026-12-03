# Performance bake-off — 2026-12-03

Four performance approaches for signal. were implemented in parallel, benchmarked against
`main`, and ranked using the criteria in the
[design doc](../../2026-12-03-performance-optimization-design.md).

## Result

**Winner: approach B — esbuild asset build with content hashes**
([PR #93](https://github.com/boringcode-dev/boring-signal/pull/93)).

B and A are effectively tied on measured performance; B wins on the smaller, non-behavioral
diff and its CI drift gate. B's cold transfer drops from 85,486 B to 58,241 B (−31.9%), app.js
gzip from 53,852 B to 30,080 B (−44.1%), warm LCP from 332/998 ms to 171/637 ms
(desktop/mobile), and post-GC JS heap by 2.7%, with every Lighthouse category at 100.

| Rank | Approach | PR | LCP GM | LCP Δ | Bytes Δ | Heap Δ | Weighted |
|---|---|---|---|---|---|---|---|
| 1 | B — build step | [#93](https://github.com/boringcode-dev/boring-signal/pull/93) | 370.3 ms | 25.5% | 31.9% | 2.7% | 46.25 |
| 2 | A — no-build client pass | [#94](https://github.com/boringcode-dev/boring-signal/pull/94) | 370.9 ms | 25.4% | 31.3% | 2.9% | 44.68 |
| 3 | BA — build + client | [#95](https://github.com/boringcode-dev/boring-signal/pull/95) | 392.3 ms | 21.1% | 31.6% | 2.8% | 39.69 |
| 4 | C — deep rework | [#96](https://github.com/boringcode-dev/boring-signal/pull/96) | 491.1 ms | 1.3% | 5.5% | 0.6% | 6.36 |

Full data: [results.md](results.md). Gates, weighting, and loser contributions:
[decision.md](decision.md).

## What ships

The four experiment PRs are closed. The winning implementation is rebuilt on its own branch as
B plus the enhancements worth keeping from C and A:

- B's esbuild content-hashed asset pipeline, manifest-driven worker and service worker, and CI
  drift gate.
- C's tree-shaken, code-split Mermaid and lazy preview bundle (3.4 MB → 841 KB for the flowchart
  path; 22.9 KB lazy chunk).
- A's dead-CSS pruning.

A's event delegation and service-worker tuning are not included: the bake-off measured no
home-load win from delegation, and the combined BA branch was ~30 ms slower on warm LCP than B
alone. Both remain candidates for a separate, measured change.

## Method at a glance

- Fresh worktree per candidate, `npm ci`, identical seeded D1 snapshot, `wrangler dev --local`.
- Cold = fresh browser profile/context (no service worker, empty HTTP cache); warm = persistent
  profile after a warm-up load. Three runs per condition; medians reported.
- Lighthouse (performance, accessibility, best practices, SEO) with desktop and mobile
  emulation; LCP/TBT/CLS from its trace-derived audits. Transferred bytes from
  `PerformanceResourceTiming` and Lighthouse `total-byte-weight`. Post-GC JS heap via CDP
  `HeapProfiler.collectGarbage` + `Runtime.getHeapUsage`; renderer/process memory from Chrome
  process-tree RSS.
- Local `wrangler dev` numbers are relative, for candidate-vs-candidate comparison only.
