# Deployment (Cloudflare Workers)

This is the supported deployment path for this repository.

## Production site

The current production deployment is visible at:

- https://signal.boringcode.dev

If you deploy the project in another Cloudflare account, you can use the generated `*.workers.dev` hostname or attach your own custom domain.

## First-time setup

```bash
npm install
npx cf auth login
npx cf d1 create --name boring-signal
# copy the returned database ID into cloudflare.config.ts
npx cf queues create --queue-name boring-signal-refresh
npx cf queues create --queue-name boring-signal-refresh-dlq
npx cf workers secrets update REFRESH_SECRET --worker boring-signal
npm run db:migrate:remote
npm run deploy
```

`REFRESH_SECRET` gates the internal per-source refresh routes used by the manual refresh fan-out path. Any random high-entropy string is fine; it is only compared, never read back.

Migration `0010_issue44_fts.sql` creates the FTS5 virtual table behind hybrid search, so migrations must run before the matching Worker deploy — hybrid/semantic search degrades to the LIKE fallback until it exists. D1 exports containing virtual tables are SQLite-CLI-only and cannot be re-imported into D1; see [RUNBOOK.md](RUNBOOK.md#d1-migrations) before restoring from an export.

The two queues must exist before the first deploy — `cf deploy` validates that every queue named in `cloudflare.config.ts` already exists and fails otherwise (it does not create them). `boring-signal-refresh-dlq` is declared both as a producer binding and as the consumer's `dead_letter_queue`. The `boring-signal-maintenance` Workflow itself is created/updated by `cf deploy`; no separate dashboard step is needed.

Feed publishing needs no extra bindings. WebSub is opt-in: set `SIGNAL_WEBSUB_HUB` (https) and `SIGNAL_PUBLIC_URL` as vars to advertise a hub and ping it after successful refreshes; leave both unset to disable it. See [README.md](../README.md#configuration) and [RUNBOOK.md](RUNBOOK.md#published-feeds-permalinks-and-websub).

User-managed RSS/Atom feeds also need no new binding: migration `0011_issue39_feeds.sql` creates the `feeds` table, and feeds are refreshed through the existing `REFRESH_QUEUE`/`SELF` paths. `npm run db:migrate:remote` (already part of the deploy workflow) applies it. The instance accepts at most 20 feeds, a cap enforced by the companion admin app. Migration `0013_feed_icons.sql` adds the `feed_icons` table backing `/feed-icons/<id>` (the D1 copy of each feed's favicon); no binding or variable is added. If the Worker deploys before the migration, the route still serves fetched icons but logs `feed_icon_read_failed`/`feed_icon_save_failed` and cannot persist them, so deploy in the workflow's migrate-then-deploy order.

Migration `0020_feed_categories.sql` creates and seeds the `categories` and `category_sources` tables read by the public app. The companion admin owns all category writes, so apply the remote migration before deploying the admin. The public Worker degrades to no categories (flat filters, no interest chips) if the read fails, so a source-first deploy is safe but loses the grouping until the tables exist.

Feed management is not exposed by this Worker: the public app has no feed-mutation endpoints, and the companion `boring-signal-admin` app is the only writer. Gate the admin app itself with its own authentication (see its runbook).

## Local development

```bash
npm run db:migrate:local
npm run dev
```

`cf dev` runs the Worker locally (delegating to Wrangler's dev server and local simulators) against local D1, Queue, and Workflow state and serves `web-static/*` through the `ASSETS` binding. It pins `APP_VERSION` to `dev`, which disables the five-minute home-page HTML cache so template and stylesheet edits are visible immediately. After editing `web-static/static/app.js`, `notifications.js`, `style.css`, or `theme-init.js`, run `npm run build:assets`; without a manifest the Worker falls back to the unhashed sources, so local dev still works before a build.

Queues and Workflows are simulated locally with no production impact. To exercise the cron path without waiting for the clock:

```bash
npm run db:migrate:local
curl "http://127.0.0.1:8788/cdn-cgi/local/scheduled?cron=0+*+*+*+*"
```

The log shows one `QUEUE boring-signal-refresh 1/1` line per source; the consumer that settles the run starts a local maintenance Workflow instance. While the dev session is running, open `http://127.0.0.1:8788/cdn-cgi/local/explorer` to inspect local Workflow instances and step history. `cf dev` is local-only, so remote Queues are not supported.

## Deploy

```bash
npm run build:assets
npm run deploy
```

The deploy workflow in [`.github/workflows/deploy-cloudflare.yml`](../.github/workflows/deploy-cloudflare.yml) runs `build:assets` itself, then uses the same deploy command after validating secrets, re-running verification, and applying remote D1 migrations.

## Configuration

See the configuration table in [README.md](../README.md#configuration) — this doc intentionally does not duplicate it. The read-later archive (migration `0012_saved_articles.sql`) adds three caps there: `SIGNAL_SAVED_MAX_ARTICLE_BYTES` (one payload), `SIGNAL_SAVED_MAX_ITEMS` and `SIGNAL_SAVED_MAX_BYTES` (one sync key). No new binding is required — archived payloads are stored in the existing D1 database, so there is nothing extra to provision before deploying.

Preview summaries (migration `0022_create_item_summaries.sql`) store their cache in the existing D1 database and reuse the existing `AI` binding. The `SUMMARY_RATE_LIMITER` binding (`namespace_id` 1004) is declared in `cloudflare.config.ts`; no secret or dashboard resource needs manual provisioning. The deploy workflow applies the new migration before deploying the Worker, so no separate step is needed.

## CI/CD flow

1. Pull requests and `main` pushes run [CI](../.github/workflows/ci.yml): typecheck, unit tests, a local D1 migration smoke run, and the asset drift check (`check:assets`).
2. Pull requests run [Preview (Cloudflare)](../.github/workflows/preview-cloudflare.yml), which uploads a Worker version and comments its preview URL on the PR.
3. Non-`main` branch pushes run [Preview branch (Cloudflare)](../.github/workflows/preview-branch-cloudflare.yml). It type-checks, tests, and uploads a stable per-branch preview alias, then writes the URL to the Actions run summary. If the branch already has an open PR, it defers to the PR preview workflow instead of uploading twice.
4. `main` pushes and manual dispatch run [Deploy (Cloudflare)](../.github/workflows/deploy-cloudflare.yml).
5. Deploy validates Cloudflare credentials, re-runs verification, regenerates the hashed assets, applies remote D1 migrations, and deploys the Worker.

Preview versions share the production D1 database and do not receive cron-triggered refreshes. A branch that changes the schema needs its migration applied before its preview will work correctly.

## Custom domains

The checked-in `cloudflare.config.ts` config does not hardcode a route. Domain attachment is account-specific and should be handled in Cloudflare for the target environment.

## Free-tier limits to watch

- D1: 5GB storage, 5M row reads/day, 100k row writes/day. The read-later archive shares this database but is capped per sync key at 200 articles / 16 MiB by default; the oldest archives are evicted on write, so an individual key cannot grow unbounded. Saving or downloading one article costs one atomic `DB.batch` (UPSERT plus the eviction DELETE) and, for a new save, one preview fetch; opening a saved article costs one indexed D1 read. Writes are limited to 30 per minute per IP.
- Workers: 100k requests/day, 10ms CPU time per invocation, 50 subrequests per request.
- Queues (Free): 10K operations/day. Message retention is fixed at 24 hours and cannot be raised. Each hourly run produces and delivers one message per source — 3 built-ins plus every enabled user feed (at most 20), so at most 23 produces + 23 deliveries (+ retries) per run, a bit over 1.1K operations per day at full capacity. The dead-letter queue stores failures for at most 24 hours.
- Workflows (Free): 3,000 steps/day. The maintenance Workflow uses 2 steps on an hourly run and 3 on the weekly run (at most ~72/day), each with a small retry budget.
- Source refreshes fetch one page per source per hourly fan-out; the Queue consumer runs one source per invocation (`max_batch_size = 1`). Hugging Face reads about 272 KB of JSON from `/api/daily_papers` instead of the ~1.4 MB `/papers/trending` HTML page; source error details are capped at 200 characters, and HTML error pages are reduced to a fixed message before they reach D1 or the UI. GitHub 429s use a concise rate-limit message while cached GitHub items remain available. A source that fails a delivery is retried 30 seconds later, up to 3 deliveries, then dead-lettered. User-feed refreshes add at most 20 fetches per hour; each feed body is capped at 4 MB, only the prefix through the newest 50 items is parsed, and each refresh keeps at most 50 items, and an unchanged feed costs a conditional request and a `304` instead of a re-download. A manual `POST /api/refresh` now fans out one `SELF` invocation per source (3 + feeds), so watch the Free plan's 50-subrequest-per-invocation budget if the feed cap is ever raised.
- The five-minute home-page cache absorbs most `GET /` traffic, so only cache misses run the feed query and render the HTML. The browser response is `private, no-store`; edge caching is the Worker Cache API, not the CDN, so the zone's Browser Cache TTL setting cannot rewrite the client TTL. Each cold-isolate cache miss also reads the hashed stylesheet (resolved from the manifest) and `theme-init.js` through the `ASSETS` binding (two local subrequests), then reuses them in memory.
- Published feeds (`/feed.xml`, `/feed.atom`, `/feed.json`, and per-source variants) each run one feed query for at most 50 entries on a Cache API miss, then pure string serialization — no AI calls or upstream fetches. The combined feed uses the same cluster-collapse query as the home page's All view; per-source feeds stay index-backed. `sync_state.last_success_at` keys the edge copy, so readers see fresh content after the hourly refresh; conditional requests return `304` before the item query. Item permalinks (`/item/:source/:externalId`) run one indexed `findItemByKey` lookup. An optional WebSub ping is one outbound subrequest per successful source refresh, capped at 5 seconds and run through `waitUntil`, so it does not block refresh latency.
- Source-health transition logging is write-free on a stable hourly tick: `scheduled()` persists `sync_state.health_state` only when a source's derived `ok`/`degraded`/`stalled` state changes, and `consecutive_failures` rides on the success/failure writes that already happen. `GET /status` is uncached and reads only `sync_state`.
- `GET /sitemap.xml` runs one index-backed page read (the newest 2,000 `is_primary` rows) on a one-hour Cache API miss, then serializes them; `GET /robots.txt` is a constant response built from the request origin.
- The standalone launch veil and skeleton styles are inlined with the existing HTML/CSS, so they add no extra requests. Bump the shell cache version when the HTML shell or `app.js` changes; see [RUNBOOK.md](RUNBOOK.md#pwa-shell-updates).
- Article previews add one outbound fetch (and one `node-html-parser` parse) per uncached `/api/preview` request. The 400 KB HTML body cap, 30-minute edge cache (5 minutes for empty results), and the `PREVIEW_RATE_LIMITER` binding (20 cache-miss previews per 60s per IP; cached previews bypass it) bound that cost; transient upstream `429`/`5xx` responses are retried once. PDFs/Office documents and HTML pages with no readable blocks can additionally call Workers AI's `toMarkdown` (5 MB download cap; document text conversion is free and the fallback disables AI image-description conversion). That call runs only on a cache miss and its result is cached for the same 30 minutes; set `SIGNAL_AI_PREVIEW_FALLBACK=false` to disable it. HTML pages that still have no readable content after AI conversion can call Browser Run's `markdown` Quick Action; Workers Free includes 10 browser-minutes/day and paces Quick Actions to one request per 10 seconds. Browser Run runs only on a cache miss, uses no browser sessions (so the concurrent-browser limit does not apply), and its result is cached for 30 minutes; set `SIGNAL_BROWSER_PREVIEW_FALLBACK=false` to disable it. Hugging Face paper pages parse only `<head>`+`<main>` with one combined noise selector, reducing their extraction CPU. The browser retries a preview `503` once after 500 ms; `429`s are not retried. Browser-facing preview and `/api/items` responses are `private, no-store`; their edge copies live in the Cache API. Watch the CPU-time panel if preview usage is heavy — bursts can hit the Workers Free 10 ms limit, so see [RUNBOOK.md](RUNBOOK.md#article-preview-failures). Richer preview blocks (inline links, captions, tables) increase the cached response payload but not the upstream fetch count; the same byte cap and cache TTL apply. The daily AI briefing adds exactly one Workers AI chat call per hourly refresh window (plus one fallback attempt only when the primary errors or returns invalid JSON), never one per visitor; `SIGNAL_AI_DIGEST=false` disables it.
- Preview summaries spend Workers AI neurons only on an `item_summaries` miss or a row older than seven days: one chat call on `@cf/google/gemma-4-26b-a4b-it` (~32 neurons for a 3k-token article and 250-token summary), plus a fallback attempt on `@cf/meta/llama-3.2-3b-instruct` only when the primary errors or returns invalid output. At 20 distinct articles per day that is ~640 neurons/day, about 6.4% of the free 10,000/day allocation; repeat clicks within the week cost zero. `SIGNAL_AI_SUMMARIZE=false` disables generation, and the `SUMMARY_RATE_LIMITER` binding (10 requests per 60s per IP; only requests that can spend AI/browser work consume a token) caps bursts. A `3036` budget error returns `503` without writing a row.
- `/api/personalize` cache misses are limited to 10 per minute per IP by the `PERSONALIZE_RATE_LIMITER` binding; cached rankings bypass it. This protects the embedding and optional LLM-polish budget from varied interests strings; blocked requests return `429` with `Retry-After: 60`.
- `GET /api/related` is a read-only cosine query over embeddings already stored in D1 and makes no Workers AI call. A cache miss reads the item's own vector plus a bounded pool of the newest 150 embedded rows (`core/personalize/related.ts`'s `DEFAULT_RELATED_POOL_SIZE`); the response is edge-cached per item URL until the next source refresh (empty results for five minutes). No new binding or rate limiter is required.
- `/mcp` requests are limited to 60 per minute per IP by the Cache API limiter (namespace `mcp`). The endpoint is read-only, each tool call runs at most one feed query, and requests are capped at 64 KB. `GET /llms.txt` is generated per request by `core/llms.ts`.
- The Rate Limiting bindings keep counters per Cloudflare location and are eventually consistent, so they are abuse speed bumps rather than one global quota. For a hard global limit, add the manual zone WAF rate rule described in [RUNBOOK.md](RUNBOOK.md#edge-rate-limiting-and-waf); that step is dashboard-only and cannot be represented in `cloudflare.config.ts`.
- SSR HTML carries a CSP and the baseline security headers; static assets get the non-CSP headers from `web-static/_headers`. `SIGNAL_CSP_REPORT_ONLY` (default `"true"`) ships the policy report-only; flip it to `"false"` to enforce after a clean console pass. `SIGNAL_TRUSTED_TYPES_REPORT_ONLY` (default `"true"`) adds the Trusted Types report-only policy while vendored Mermaid still uses string `innerHTML`. See [RUNBOOK.md](RUNBOOK.md#security-headers-content-security-policy-and-trusted-types).

Check the Cloudflare dashboard's D1 usage and Workers CPU-time panels periodically — see [RUNBOOK.md](RUNBOOK.md) for what to do if a source consistently nears the CPU ceiling.
