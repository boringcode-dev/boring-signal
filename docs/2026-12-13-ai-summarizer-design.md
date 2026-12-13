# AI Article Summarizer in the Preview Panel — Design

Date: 2026-12-13 · Status: approved for execution · Owner: Phat Pham

## Intent

A "Summarize" button in the preview side panel: one click runs an AI summary (one-line TL;DR + bullets) of the open article and renders it above the article content. Summaries are cached server-side in D1 with a 7-day freshness window, so the AI cost is paid at most once per article per week, entirely within the Workers Free plan.

## Goals

- Summarize button in the preview panel; click fetches the summary and renders it with the existing preview block renderer (no new client-side markdown parser).
- Server-side cache: repeat clicks and repeat visitors hit D1, never the AI model; rows older than 7 days regenerate on demand.
- Zero open-proxy risk: only URLs that exactly match a stored feed item can be summarized; the server never accepts article text from the client.
- Bounded spend: ~22 neurons per summary on the primary model (~4% of the daily free 10k at 20 summaries/day); single-article CPU per invocation.
- Disable-able per environment via `SIGNAL_AI_SUMMARIZE`.

## Non-goals

- No pre-generation at refresh time (paying for articles nobody reads).
- No paid or billing-method-gated models.
- No extractive (non-AI) summarization pipeline.
- No client-side markdown rendering.
- No second cache layer (edge cache) for the summary response itself.

## Anti-goals

- A summarize endpoint that fetches or summarizes arbitrary URLs — must never happen.
- A feature that starves the shared 10k-neuron budget from digests, personalization ranking, and search embeddings.
- A summary that invents facts not in the article.
- Summary generation that blocks or slows the preview panel load.

## Baseline facts (2026-12-13, commit `d97265f`)

- Workers AI is a first-party binding (`env.AI`), 10,000 neurons/day free. Existing usage: digest generation (`llama-3.3-70b-instruct-fp8-fast` → `llama-3.2-3b-instruct`, twice daily, stored in D1), personalize LLM polish (same chain, miss-only rate-limited), embeddings (`@cf/baai/bge-base-en-v1.5`), AI markdown preview fallback.
- Model IDs on main were verified against the live binding 2026-12-01 after `llama-3.1-8b-instruct-fp8` was deprecated 2026-11-20 (error 5028). **The catalog page can lag the runtime's deprecation state — exercise any new model id against the live binding before relying on it.**
- Preview pipeline: `GET /api/preview?url=` extracts text blocks (static extractor → Workers AI markdown fallback → Browser Run), edge-cached via Cache API key `preview:v11:<normalized-url>` for 1800s (300s when empty), rate-limited 20 miss/min/IP via the `PREVIEW_RATE_LIMITER` binding. `previewCacheRequest()` in `platforms/cloudflare/src/index.ts` builds the cache key.
- `core/previewMarkdown.ts` converts markdown → `PreviewBlock[]`; the panel client renders those blocks with the existing renderer (XSS-safe, Trusted Types aware).
- Preview panel chrome is server-rendered in `core/render.ts` (`.preview-panel-actions` row with `[data-preview-bookmark]` etc.); interactivity lives in `web-static/static/app.js`. Client asset edits require `npm run build:assets` (CI `check:assets` gate).
- Feature flags follow the digest pattern: `SIGNAL_AI_DIGEST` var → `digestEnabled(env)` in `platforms/cloudflare/src/config.ts` → `notificationsHref` in render options.
- Rate limiting for expensive miss paths uses Cloudflare Rate Limiting bindings in `wrangler.toml` (`PREVIEW_RATE_LIMITER` 1001, `PERSONALIZE_RATE_LIMITER` 1002, `SEARCH_RATE_LIMITER` 1003), consumed via `takeBindingRateLimit()` only on cache misses.

## Model research (2026-12-13)

- The only dedicated Text Summarization model in the Workers AI catalog, `@cf/facebook/bart-large-cnn`, was deprecated 2026-05-30 and removed with no replacement. The "dedicated NLP summarizer" route no longer exists on Workers AI.
- Small instruction-tuned LLMs are now priced at the same order: a 3k-token input + 250-token output summary costs ~22 neurons on `@cf/qwen/qwen3-30b-a3b-fp8` (4,625/30,475 neurons per 1M in/out — identical cost to the codebase's existing 3B fallback, 30B-class MoE quality) or ~26 on `@cf/google/gemma-4-26b-a4b-it` (9,091/27,273).
- The existing primary `llama-3.3-70b-instruct-fp8-fast` (26,668/204,805) would cost ~130 neurons/summary ≈ 26% of the daily budget at 20 summaries/day — rejected as overkill for a weekly-regenerating per-article cache.
- **Chosen chain:** `@cf/qwen/qwen3-30b-a3b-fp8` primary → `@cf/meta/llama-3.2-3b-instruct` fallback (proven in this codebase). Required verification step at implementation time: exercise the qwen id against the live binding; if it errors (5028-style deprecation or otherwise), promote `llama-3.2-3b-instruct` to primary and note it in the PR.

## Approaches considered

1. **Edge-cache-only** (mirror `/api/preview`'s 30-minute Cache API TTL): rejected — the AI call would be re-paid per cold edge per expiry; cost would scale with clicks, not articles.
2. **Durable D1 cache with a 7-day freshness window** (chosen): one cache layer, one TTL, no invalidation machinery. Rows are ~1KB; D1 reads are ~1–5ms, so the response needs no edge-cache layer in front (`Cache-Control: no-store` on the response itself).
3. **Pre-generation at refresh time**: rejected — spends neurons on unread articles; the user asked for on-demand.

## Design

### Endpoint

`GET /api/summary?url=<item-url>`

- 400 missing `url`; 404 URL is not a stored item (same guard as `/api/preview`); 422 non-previewable URL or no text blocks after extraction; 429 rate limited with `Retry-After: 60`; 502 AI generation failed after both models; 503 Workers AI budget exhausted (no D1 row written → the next click retries).
- Response: `{ url, blocks: PreviewBlock[], model, generated_at }`, where `blocks = markdownToPreviewBlocks(summaryMarkdown)` — the client renders them with the existing preview block renderer.
- `Cache-Control: no-store` on the response (D1 is the cache).
- The endpoint has side effects (AI call + D1 write on miss) but is a GET, consistent with `/api/preview`; the client calls it only on click, never prefetches it.

### Handler flow (`platforms/cloudflare/src/summarizer.ts`, route in `index.ts`)

1. **Guard**: `findItemByUrl` → 404 if unknown. `normalizePreviewUrl` → 422 if invalid. No client-supplied text is ever accepted.
2. **Reuse the preview content cache**: `readEdgeCache(previewCacheRequest(target))` — the same `preview:v11` key `/api/preview` writes. With the panel open, this is a guaranteed hit in the user's colo: zero upstream fetch. Parse the cached payload's text blocks.
3. **Cold-edge miss**: `fetchArticlePreview(target, { userAgent, fallback })` — the same fallback chain and byte caps preview uses. The summary handler does **not** write to the preview cache (preview owns its TTL policy).
4. No text blocks → 422 without an AI call.
5. **D1 read**: `SELECT summary_markdown, model, created_at FROM item_summaries WHERE url = ?`. `created_at` within 7 days → return its blocks. Cached paths stay unrestricted, like every other cached route.
6. **Rate limit** (only when generation will actually run): new `SUMMARY_RATE_LIMITER` binding, 10 requests/60s per IP, consumed via `takeBindingRateLimit` with `rateLimitKey("summary", ip)`.
7. **Generate**: build the prompt in pure `core/summarize.ts` — concatenate text blocks, truncate to ~12,000 chars (~3k tokens), instruct: one-line TL;DR + 3–5 markdown bullets, only information present in the article, under 200 words. Call the chain; parse and validate (strip code fences, reject empty / <40 chars / >2,000 chars, else try the fallback model); upsert into `item_summaries`; return.
8. Workers AI 429 (daily neuron budget exhausted, error code 3036) → 503 with `Retry-After`; no row written. This needs an explicit 429 marker check on the binding error — no existing code distinguishes 502 (chain exhausted) from 503 (budget), but the tests fake it either way.

### D1 schema (`platforms/cloudflare/migrations/0022_create_item_summaries.sql`)

```sql
CREATE TABLE item_summaries (
  url TEXT PRIMARY KEY,
  summary_markdown TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

Staleness is the 7-day window compared against `created_at`; a stale row is regenerated and `UPDATE`d in place. No prune step (rows are ~1KB; D1 free tier stores 5GB).

### Config and wiring

- `SIGNAL_AI_SUMMARIZE = "true"` in `wrangler.toml` `[vars]`; `summarizeEnabled(env)` in `config.ts` mirrors `digestEnabled`. Disabled → route 404s and the button is not rendered (flag passed through the existing render options channel, like `notificationsHref`).
- `wrangler.toml`: new `[[ratelimits]]` `SUMMARY_RATE_LIMITER`, `namespace_id = "1004"`, `limit = 10`, `period = 60`.
- Route registered in `index.ts` beside `/api/preview` and `/api/related`.

### Client (`web-static/static/app.js` + `core/render.ts`)

- `[data-preview-summarize]` button in `.preview-panel-actions` (next to bookmark), rendered only when the flag is on.
- Click → `fetch /api/summary?url=<current preview url>` → label becomes "Summarizing…" → on success insert a summary section (`[data-preview-summary]`) above the article content; on 404/422 hide the button; on 429/502/503 show a retry state.
- The existing block renderer lives in `web-static/static/preview-diagrams.js` and renders into the single `[data-preview-content]` container — the summary section needs that module to accept a target container (or an equivalent small change). This is a third client asset to edit alongside `app.js` and possibly `style.css`.
- After editing any client asset: `npm run build:assets` (CI `check:assets` gate).

### Budget math

- ~22 neurons/summary (3k tokens in, 250 out on qwen3-30b-a3b).
- 20 distinct articles clicked/day, regenerated at most once per 7 days → ~440 neurons/day ≈ 4.4% of the free 10k, alongside digest (~1k/day) and personalize ranking. Repeated clicks on the same article within the week cost zero neurons.

### Tests

- `core/test/summarize.spec.ts` (pure): prompt building (truncation, block filtering, length caps), response parsing/validation (empty, malformed, overlong, fenced output).
- Platform handler test following `platforms/cloudflare/test/` patterns (see `itemsApi.spec.ts`, `personalize.spec.ts`): 404 unknown URL, 422 non-previewable, D1 hit served without an AI call, stale row regenerated, rate-limited path, 503 on AI failure. The AI call is injected/fakeable the same way existing platform tests fake the binding.

### Docs updated in the same PR

`README.md`, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/RUNBOOK.md` (per the AGENTS.md docs policy), and `llms.txt` (`core/llms.ts` + its spec) with the new endpoint and rate limit.

## What's left to the builder

- Exact button markup/placement consistent with existing panel action buttons; summary section styling tokens.
- Prompt wording details — follow `core/digest.ts` conventions (plain user message, no system role, deterministic defaults).
- Truncation constant naming and log event names (`summary_generated`, `summary_rate_limited`, `summary_invalid`, `summary_failed`) matching existing conventions.
- Client error copy for the retry state.
- Model verification outcome (2026-12-13): `@cf/qwen/qwen3-30b-a3b-fp8` returned HTTP 410 / error 5028 (deprecated 2026-11-20). `@cf/google/gemma-4-26b-a4b-it` (reasoning disabled) is primary and `@cf/meta/llama-3.2-3b-instruct` is the fallback; both were verified in the same run.
