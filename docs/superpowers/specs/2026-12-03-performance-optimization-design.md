# Performance Optimization Bake-off — Design

Date: 2026-12-03 · Status: approved for execution · Owner: Phat Pham

## Intent

signal. (Cloudflare Workers SSR feed reader for Hacker News, GitHub Trending, Hugging Face Papers) should be as fast and light as possible: smaller bundles, lazier loading, faster rendering, better caching, a 100 in Lighthouse, and lower Chrome memory (today a tab costs >100 MB).

Four candidate approaches are implemented **in parallel**, each in its own worktree and PR, then benchmarked against a baseline. The winner is merged; the losers are closed. This doc is the single source of truth for all sessions involved.

## Goals

- Cut bytes shipped to the browser (JS, CSS, HTML) and main-thread work on load.
- Reach 100 across Lighthouse categories (performance, accessibility, best practices, SEO) — measured on desktop and mobile emulation.
- Reduce Chrome tab memory (JS heap + process footprint) measurably.
- Keep every existing feature working (previews, mermaid diagrams, saved articles, personalization, offline shell, notifications).

## Non-goals

- No changes to D1 schema, `core/sources/*`, refresh orchestration, or Workers Free CPU budgeting.
- No server-side SSR re-architecture (inlined CSS + `defer` app.js stays).
- No CDN or third-party hosting of JS/CSS (CSP and reliability require self-hosting).
- No changes to `SIGNAL_CSP_REPORT_ONLY` / Trusted Types rollout state.

## Anti-goals

- A PR that wins the benchmark but breaks a feature, the typecheck, tests, or migrations smoke.
- A "win" that only exists under wrangler dev and regresses on the edge (e.g., assuming uncompressed transfer, assuming manifest files exist).
- Losing experiment PRs left open forever: losers get closed with a comment pointing at the winner.

## Baseline facts (2026-12-03, commit `0e03818`)

| Asset | Size | Notes |
|---|---|---|
| `web-static/static/app.js` | 228 KB unminified, 6,893 lines, 115 `addEventListener` | classic script, `defer`, Trusted Types aware |
| `web-static/static/style.css` | 80 KB | inlined into every SSR HTML page via `loadInlineAsset(env, "/static/style.css")` (ASSETS binding); HTML is `private, no-store` so browsers refetch it (Cloudflare compresses it, but 80 KB of CSS rules still parse into CSSOM) |
| `web-static/static/mermaid.min.js` | 3.4 MB | already lazy-loaded only when a preview with diagrams is opened |
| `web-static/static/purify.min.js` | 32 KB | lazy-loaded with previews |
| `web-static/static/notifications.js` | small | `defer` on `/notifications` only |
| `web-static/service-worker.js` | 226 lines | precaches shell + navigation preload + items/saved caches |

Already in place (do not redo): CSS + theme-init inlined (no render-blocking requests), edge caching via Cache API (home 5 min, items until next refresh), `_headers` gives `/static/*` `Cache-Control: public, max-age=31536000, immutable` with manual `?v=` stamps, page renders only 12 item cards, service worker precache + navigation preload.

Likely RAM drivers: unminified 228 KB JS parse/bytecode, 80 KB CSSOM, per-element listeners (115), service worker process + caches. Expect a meaningful cut (~30–50 MB) rather than a dramatic one — Chrome's tab + SW floor is high.

## Constraints (all approaches)

- `core/` must stay free of `cloudflare:*` and `node:*` imports; only Web Standard APIs. Platform logic lives in `platforms/cloudflare/` behind `core/ports.ts`. SSR data must be passed into `core/render.ts` as plain data — render.ts must not read bindings or manifests itself.
- Style: 2-space indent, double quotes, semicolons, narrow diffs, Conventional Commits. No formatter/linter configured.
- `npm install`, `npm run db:migrate:local`, `npm run dev` (127.0.0.1:8788), `npm run typecheck`, `npm test` must all keep working.
- CSP: external scripts are `'self'`; new script files must live under `web-static/` and be served same-origin. Hash-locked inline theme-init stays inline.
- D1 has no app-level transactions; don't touch repository code beyond what an approach needs.
- Experiment PRs do **not** update README/docs (four writers would conflict). The winning PR updates README, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/RUNBOOK.md` per the docs policy, plus `AGENTS.md` if regeneration steps change.

---

## Approach A — No-build client pass

Philosophy: zero pipeline change. Everything checked in, single files, manual `?v=` stamps stay.

**Scope**

1. **Minify app.js** once with esbuild (`esbuild app.js --minify`) into a checked-in `web-static/static/app.min.js`; keep `app.js` as the readable source of truth. Point `core/render.ts` (the `/static/app.js?v=146` script tag) and the service worker's `CORE_ASSETS` at the minified file, bump the `?v=` stamp and `SHELL_CACHE` version. If `notifications.js` is worth it (small), minify it too.
2. **CSS**: first prune dead rules from `style.css` (unused selectors, duplicated theme blocks — verify with a quick coverage pass in devtools), then minify into a checked-in `web-static/static/style.min.css` and switch the three `loadInlineAsset(env, "/static/style.css")` call sites in `platforms/cloudflare/src/index.ts` to it. Keep `style.css` as source of truth. Add a one-line note to `AGENTS.md` that both generated files are regenerated with esbuild (exact commands) after source edits.
3. **Event delegation**: replace the 115 per-element `addEventListener` calls in `app.js` with a small number of delegated listeners (e.g., one click handler on the grid/document dispatching on `data-*` attributes, one change handler for the config inputs). Keep behavior identical (previews, saved, density, theme, shortcuts, toasts).
4. **Service worker tuning**: keep precache minimal; add stale-while-revalidate for `static/` requests so cached assets never block; ensure the items cache doesn't grow unbounded. Bump cache versions.
5. **Lighthouse floors**: run a Lighthouse audit against the dev server (desktop + mobile) and fix what the audit finds that is cheap and safe: alt text, aria-labels, contrast, meta tags, headings. Record before/after scores in the PR body.

**Files**: `web-static/static/app.js`, new `app.min.js`, `web-static/static/style.css`, new `style.min.css`, `core/render.ts`, `platforms/cloudflare/src/index.ts`, `web-static/service-worker.js`, `AGENTS.md` (regen note only).

**Done criteria**: typecheck + tests + migrations smoke pass; dev-server smoke test in a browser (feed loads, preview opens, mermaid still renders, saved + theme + search work); PR against main titled `perf(a): no-build client pass — minify, prune, delegate` with before/after numbers (bytes per asset, listener count, Lighthouse deltas). Do not merge.

**Risks**: checked-in generated files can drift — mitigated by the AGENTS.md regen note; delegation can subtly change event semantics (e.g., non-bubbling events) — test each interaction.

---

## Approach B — Tiny build step (esbuild, hashed assets)

Philosophy: add the smallest possible build step so assets are minified and content-hashed, and the worker/SW consume a manifest. No other tooling.

**Scope**

1. Add `esbuild` as a devDependency (explicit, pinned) and `scripts/build-assets.mjs`:
   - Minify `app.js`, `notifications.js`, `style.css`, `theme-init.js` → `web-static/static/<name>-<contenthash>.js|css`.
   - Emit `web-static/static/manifest.json`: `{ "app.js": "app-<hash>.js", "notifications.js": ..., "style.css": ..., "theme-init.js": ... }`.
   - Leave `mermaid.min.js` / `purify.min.js` as-is (already minified, lazy).
   - npm scripts: `build:assets` (regenerate), `check:assets` (run build then fail if `git diff` shows changes — drift gate for CI).
2. **Worker consumption**: `loadInlineAsset` and the SSR script URL resolution in `platforms/cloudflare/src/index.ts` read `manifest.json` once per isolate from `env.ASSETS` (fall back to the unhashed name when the manifest is missing, so `wrangler dev` and fresh clones work without building). Pass resolved URLs into `core/render.ts` via the existing render-data object — **core stays platform-agnostic**.
3. **Service worker**: on install, fetch `/static/manifest.json` and build the precache list from it (keep `/`, icons, and manifest entries). Fall back to the current hardcoded list if the fetch fails. This removes the manual `?v=` stamps from `CORE_ASSETS`.
4. **Cache headers**: `/static/*` already has `immutable` in `_headers` — no change needed; hashed names make the immutability actually safe. Remove now-unneeded `?v=` stamps in `render.ts` where manifest URLs replace them.
5. **CI/deploy**: add a `check-assets` step to `.github/workflows/ci.yml` (`npm run build:assets` + `git diff --exit-code` on `web-static/`), and run `npm run build:assets` before `wrangler deploy` in `.github/workflows/deploy-cloudflare.yml`.
6. **`checkForUpdate()`** in app.js (the SW update ping): adapt it to the hashed world if it fetches app.js by URL — simplest is to compare the app.js URL from HTML vs the SW-cached one, or keep it and document why it still works.

**Files**: `package.json`, `scripts/build-assets.mjs`, `web-static/static/manifest.json` (generated, checked in), `platforms/cloudflare/src/index.ts`, `core/render.ts`, `web-static/service-worker.js`, `.github/workflows/ci.yml`, `.github/workflows/deploy-cloudflare.yml`, `web-static/_headers` (only if stamps move).

**Done criteria**: `npm run dev` works with no build (manifest fallback); `build:assets` regenerates deterministically; CI green including the new drift check; browser smoke test; PR against main titled `perf(b): esbuild asset build with content hashes` with before/after numbers (bytes, parse time, cache behavior). Do not merge.

**Risks**: manifest vs. inlined CSS mismatch (stale manifest = wrong inline bytes) — the CI drift check is the guard; dev/prod divergence — covered by the fallback path; `git diff` noise from regenerated files in unrelated PRs — contributors run `npm run build:assets` per the AGENTS.md note this PR adds.

---

## Approach C — Deep rework (code split, memory)

Philosophy: attack parse cost and retained memory with structural changes, gated by measurement: **every change must show a measured win in the PR description, or it gets reverted.** Prefer 3–4 surgical wins over a rewrite.

**Scope**

1. **Code-split app.js**: extract the preview-diagram path (mermaid loading/rendering, DOMPurify usage, preview HTML handling) into `web-static/static/preview-diagrams.js`, loaded via dynamic `import()` (works in classic scripts) only when a preview opens. The main app.js path must shrink measurably. Keep the IIFE style and Trusted Types policy usage; external module or classic-chunk — whichever measures smaller while passing the smoke tests.
2. **Memory reductions**: event delegation (same target as A), drop per-card closures/listeners after card removal, audit long-lived arrays and `WeakMap` usage, add teardown for transient preview state (e.g., release rendered diagram SVG references when the preview closes), remove dead code paths found during the split.
3. **Mermaid slim-down (gated)**: try a tree-shaken mermaid build (esbuild bundle of mermaid's ESM entry with only the diagram types signal. uses — flowchart, sequence, and whatever appears in real previews). If the resulting file renders those types correctly **and** is meaningfully smaller than 3.4 MB, check it in as the lazy asset; otherwise revert and document the finding in the PR.
4. **Purify**: keep, but verify it only loads when HTML previews actually open (not on page load) — fix if it doesn't.
5. **Rendering**: only if the audit shows a win: `content-visibility: auto` on below-fold cards (12 cards — likely marginal), `loading="lazy"` on any non-SVG images.

**Files**: `web-static/static/app.js` (+ new chunks), `core/render.ts` only if script tags change, `web-static/service-worker.js` if precache changes, `package.json` only if a devDependency is needed for the mermaid experiment.

**Done criteria**: typecheck + tests + migrations smoke pass; browser smoke test incl. mermaid preview, saved article, search, theme; PR against main titled `perf(c): deep rework — code split + memory reductions` whose description contains a measured before/after table (main-bundle bytes, parse duration, JS heap after GC, listener count) and explicitly lists any candidate change that was tried and reverted. Do not merge.

**Risks**: highest of the four — code-splitting a 6,900-line classic script can break subtle load-order assumptions; mermaid subset builds can fail on diagram types at runtime. The measurement gate is mandatory: no speculative changes.

---

## Approach BA — Build step + client pass combined

Philosophy: B's build step plus A's client-side work (delegation, CSS pruning, SW tuning, Lighthouse fixes), without A's checked-in `.min` files (the build generates hashed files instead). This is the expected winner.

**Scope**: everything in B **plus** A's items 3–5 (event delegation, service worker tuning, Lighthouse floor fixes) and A's CSS pruning (pruning edits to `style.css`, minification left to the build step). No checked-in `.min` files.

**Done criteria**: as B plus the delegation/lighthouse items; PR against main titled `perf(ba): build step + client pass combined` with the full before/after table. Do not merge.

---

## Benchmark plan

### Harness

- Fresh worktree per candidate + one for baseline (`main` before any perf PR merges).
- `npm ci`, `npm run db:migrate:local`, `npm run dev` on 127.0.0.1:8788 (local D1, same data state).
- Browser automation with the playwright-cli skill; measurements with the chrome-devtools MCP: Lighthouse navigation audits (desktop + mobile emulation), performance traces for LCP/TBT/CLS, network logs for transferred bytes, heap snapshot after forced GC for JS heap, `SystemInfo.getProcessInfo` for tab process memory, console error scan.

### Method

- Cold run: fresh browser profile, service worker unregistered, caches cleared. Warm run: immediate second load. 3 runs each, median wins.
- Local-dev numbers are relative (wrangler dev ≠ edge), so candidates are compared against each other and baseline, not against absolute production scores.

### Metrics

| Metric | Source |
|---|---|
| Lighthouse perf / a11y / best-practices / SEO, desktop + mobile | chrome-devtools Lighthouse |
| LCP, CLS, TBT (median of 3) | performance trace |
| Total transferred bytes, cold (HTML + JS + CSS + icons) | network log |
| app.js bytes served | network log |
| JS heap after GC, idle, 5 s after load | heap snapshot |
| Tab process memory (renderer + SW processes) | SystemInfo.getProcessInfo |
| Console errors / CSP violations | console scan |

### Decision criteria

1. **Hard gates**: a11y, best-practices, SEO ≥ 95 each with no regression vs baseline; typecheck/tests/migrations green; zero console errors; every feature works in the smoke test.
2. **Ranking**: weighted score — Lighthouse performance + LCP/TBT: 40%, transferred bytes: 20%, tab memory: 20%, JS heap: 10%, diff size/risk: 10% (subjective, smaller = better).
3. Winner is merged (squash); its PR body gains the benchmark table. Losers are closed with a comment pointing at the winner and what they still contributed (e.g., delegation idea from A if BA wins).

### Post-merge

Winner updates README, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/RUNBOOK.md`, and `AGENTS.md` (if regeneration or build steps changed) per the docs policy, then deploys via main push and optionally re-runs the audit in production.

---

## Orchestration

- Baseline: this doc commit on `main` (pushed before any perf branch is cut).
- Four parallel sessions, one per approach, each in its own git worktree on branch `perf/a-no-build`, `perf/b-build-step`, `perf/c-deep-rework`, `perf/ba-build-plus-client`. Each session: read this doc first, implement only its section, keep diffs narrow, run the verification steps, push its branch, and open exactly one PR against `main`. **No session merges or closes anyone's PR.**
- The benchmark phase runs afterwards (separate session or Claude Desktop prompt): it measures baseline + all four PRs, fills in the table above, applies the decision criteria, and reports the winner.
- Convention: experiment PR titles start `perf(a):`, `perf(b):`, `perf(c):`, `perf(ba):`; bodies reference this doc and carry the measured before/after numbers.
