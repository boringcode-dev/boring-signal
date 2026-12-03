# Decision — 2026-12-03

Inputs: [results.md](results.md), the hard gates below, and the weighted model in the
[design doc](../../2026-12-03-performance-optimization-design.md).

## Winner: approach B — PR #93

`perf(b): esbuild asset build with content hashes` (branch `claude/b-build-step-a52f47` @ 33de92f).

## Hard gates

| Gate | A #94 | B #93 | C #96 | BA #95 |
|---|---|---|---|---|
| A11y / best-practices / SEO ≥ 95, no regression | 100 / 100 / 100 | 100 / 100 / 100 | 100 / 100 / 100 | 100 / 100 / 100 |
| Typecheck + tests + migrations (CI) | PASS | PASS | PASS | PASS |
| Zero console errors | PASS | PASS | PASS | PASS |
| Feature smoke test | PASS | PASS | PASS | PASS |

Cold-load console errors were zero for every candidate. Opening a preview triggers the
pre-existing `GET /api/saved` 404 ("not saved") on all candidates, so it is not a regression.
The B branch was independently re-driven in a browser: feed (12 cards), preview render (text,
images, SVG), search (filtered to one result), saved toggle (counter 2 → 3), and theme switch
(dark → light) all work. A/C/BA feature verification comes from each session's reported smoke
test plus green CI.

## Weighted ranking

Formula: 40% Lighthouse performance + LCP/TBT, 20% transferred bytes, 20% tab memory, 10% JS heap,
10% diff size/risk. All candidates score 100 performance and 0 TBT, so the 40% block resolves to
LCP (geometric mean of cold+warm, desktop+mobile). Subscores cap at 50% LCP/bytes improvement,
5% RSS improvement, and 10% heap improvement; risk is subjective (0–100, higher = smaller/lower
risk).

| Candidate | LCP GM ms | LCP Δ | Bytes Δ | RSS Δ | Heap Δ | LCP sub | Bytes sub | Mem sub | Heap sub | Risk sub | Weighted |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **B** | 370.3 | 25.5% | 31.9% | 0.46% | 2.7% | 51.1 | 63.7 | 9.2 | 27.2 | 85 | **46.25** |
| A | 370.9 | 25.4% | 31.3% | 0.49% | 2.9% | 50.9 | 62.5 | 9.8 | 28.7 | 70 | 44.68 |
| BA | 392.3 | 21.1% | 31.6% | 0.34% | 2.8% | 42.3 | 63.3 | 6.9 | 27.7 | 60 | 39.69 |
| C | 491.1 | 1.3% | 5.5% | 0.01% | 0.6% | 2.5 | 10.9 | 0.2 | 6.3 | 25 | 6.36 |

Baseline LCP geometric mean: 497.4 ms.

Risk scores: B 85 (16 files, +289/−29; no client behavior change; CI drift gate added);
A 70 (11 files, +377/−238; delegation changes event semantics; checked-in generated files with no
CI drift gate); BA 60 (18 files, +580/−176; pipeline and client changes combined); C 25 (110
files, +4,463/−4,267; replaces vendored Mermaid; highest runtime risk).

## Key evidence

| Metric (median) | Baseline | A | B | C | BA |
|---|---|---|---|---|---|
| Cold transfer | 85,486 B | 58,770 | **58,241** | 80,822 | 58,436 |
| app.js gzip | 53,852 B | 30,324 | **30,080** | 49,187 | 30,296 |
| Cold LCP desktop/mobile | 222 / 832 ms | 217 / 802 | **215 / 803** | 216 / 803 | 218 / 804 |
| Warm LCP desktop/mobile | 332 / 998 ms | **171 / 636** | **171 / 637** | 326 / 1,029 | 202 / 669 |
| Post-GC JS heap | 1.326 MB | 1.288 | 1.290 | 1.318 | 1.289 |
| Renderer RSS | 537,040 KB | 534,400 | 534,560 | 536,976 | 535,200 |

- B and A are effectively tied on deterministic metrics (bytes within 0.9%, warm LCP within 1 ms,
  heap within 0.2%). B wins on the 10% diff/risk block: a much smaller, non-behavioral diff with a
  CI drift gate. Equalizing risk leaves B ahead by about 0.1 points — the race is close.
- The warm-load win is driven by minification, not delegation: A and B both minify and both land at
  ~171/636–637 ms; C, which does not minify, stays at baseline (326/1,029). BA minifies but its
  combined service-worker layer lands at 202/669, about 30 ms worse than B alone.
- BA was the design doc's expected winner but is measurably slower on warm loads than B and A
  despite carrying both approaches. Its service-worker combination is the likely cause and should
  not be adopted as-is.
- Process-memory differences are within noise (<0.5%); the expected large tab-memory cut did not
  materialize on the home page.

## What the losing approaches contribute

- **A** — CSS pruning (the useful, low-risk part; included in the winning implementation).
  Event delegation (117 → 85 listeners at load) showed no measured home-load win and remains a
  separate experiment. Service-worker tuning's warm-load win is already matched by B, so the
  specific contributing change was not carried over.
- **C** — the tree-shaken, code-split Mermaid build (3.4 MB → 841 KB flowchart path, 29.5 KB
  entry) plus a 22.9 KB lazy preview chunk and an 8.6% smaller main bundle. Home loads never touch
  Mermaid, so it ranks last here, but it is the strongest preview-memory improvement and is
  included in the winning implementation.
- **BA** — proof that B and A's client work can coexist and pass every gate, but its warm LCP
  (202/669) is worse than B alone (171/637). A's delegation and CSS pruning should be ported
  selectively rather than through the combined service-worker layer.

## Shipping

The four experiment PRs are superseded. The winning implementation is rebuilt on its own branch as
B plus C's Mermaid split and A's CSS pruning; A's delegation and service-worker tuning are left
out because they did not show a measured win.
