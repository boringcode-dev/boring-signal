# Runbook

## Refresh path: one Queue message per source

Cloudflare Workers Free caps CPU time per invocation tightly enough that fetching and parsing all three sources inline in one `scheduled()` run is an unnecessary risk, especially for the DOM-heavy sources. The cron path therefore publishes one Queue message per source and lets the consumer run each one in its own invocation:

```
scheduled()
        │  env.REFRESH_QUEUE.send() × (3 built-ins + enabled user feeds)
        ▼
boring-signal-refresh (Queue, max_batch_size = 1)
        │  one consumer invocation per source
        ▼
refreshOne(hackernews | github | huggingface | feed:<id>)
        │
        ├─ success (or 304) ────► sync_state updated
        └─ failure ── retry (30s) ─► attempt 3 ─► boring-signal-refresh-dlq
```

- The consumer calls `refreshOne` behind a D1-backed per-source lock (`refresh_locks`, migration `0008_refresh_locks.sql`), so a cron refresh and a manual refresh can never run for the same source at once.
- A failed source is retried independently of the others (3 deliveries total) and then dead-lettered with the original message, the attempt count, and the error.
- Malformed messages (unknown version/source, or an invalid `runId`/`weekly` flag) are dead-lettered immediately instead of being retried.
- Workers Free Queues allows 10K operations/day; message retention is fixed at 24 hours. Nothing consumes the DLQ, so inspect it before the 24-hour expiry.

The manual `POST /api/refresh` path is still synchronous and still uses the `X-Refresh-Secret` internal route. `fanOutRefresh` issues one `env.SELF.fetch()` per source; each internal invocation takes the same per-source lock before calling `refreshOne`. If the cron consumer holds the lock, that source's manual outcome comes back as `ok: false` with `refresh already in progress` instead of racing the cron run.

```
POST /api/refresh
        │  env.SELF.fetch() × (3 + enabled user feeds), one per source
        ▼
POST /internal/refresh/hackernews    ─┐
POST /internal/refresh/github         │  each gated by X-Refresh-Secret,
POST /internal/refresh/huggingface    ├  then the per-source refresh lock
POST /internal/refresh/feed/2         ─┘  (built-in keys or feed/:id)
```

This preserves per-source fault isolation: one source's failure updates only that source's `sync_state` row and never wipes its existing `items` rows.

### Queue operations

```bash
# Inspect queues and the consumer wiring
npx wrangler queues list
npx wrangler queues info boring-signal-refresh
npx wrangler queues consumer list boring-signal-refresh

# Pause delivery while investigating repeated failures, then resume
npx wrangler queues pause-delivery boring-signal-refresh
npx wrangler queues resume-delivery boring-signal-refresh
```

Dead-lettered messages are visible in the dashboard under Workers & Pages → Queues → `boring-signal-refresh-dlq`. The DLQ has no consumer, so its backlog is the record. Common entries:

- `invalid_message` — a message body did not match `version: 1` (unknown source, or an invalid `runId`/`weekly` flag). Safe to purge after inspection.
- `refresh_failed` — the source failed all 3 deliveries; the `error` field matches the source's `sync_state.last_error`.
- `refresh_busy` — the per-source lock was still held at the final delivery (usually a long manual refresh overlapping cron). The next hourly run retries normally.

### Local queue and Workflow development

`wrangler dev` simulates the producer, consumer, DLQ, and the Workflow locally. Dispatch a scheduled invocation without waiting for the clock:

```bash
npm run db:migrate:local
# --test-scheduled exposes /__scheduled; plain `npm run dev` does not.
npx wrangler dev --config platforms/cloudflare/wrangler.toml --test-scheduled
curl "http://127.0.0.1:8788/__scheduled?cron=0+*+*+*+*"
```

The dev log shows `QUEUE boring-signal-refresh 1/1` once per source, after which the maintenance Workflow starts. `npx wrangler workflows instances describe boring-signal-maintenance latest --local --port 8788` shows its step history while the dev session is running.

**Source fetch reliability:** all source requests send a descriptive `User-Agent` and `Accept` header through `core/sources/util.ts`. Retryable responses are attempted twice more; `429` responses honor `Retry-After` (capped at 5 seconds) or use 1s/3s backoff instead of the short 5xx backoff. Error details are capped at 200 characters, and HTML error pages are stored as `upstream returned an HTML error page`, so a large challenge page never lands in `/healthz`, the UI banner, or D1's `last_error` column. GitHub's HTML page can return a 429 abuse/rate-limit page from Cloudflare's shared egress; that case is stored as a concise “temporarily rate-limiting this source; showing cached items” message instead of GitHub's raw JSON, and existing GitHub items remain in place until the next refresh.

Hugging Face trending papers are fetched from `https://huggingface.co/api/daily_papers` (about 272 KB of JSON, same 50 entries) instead of the ~1.4 MB `/papers/trending` HTML page. The HTML page was the main source of the 429 challenge bodies and cost more Worker CPU to regex-parse; the JSON API keeps the source invocation comfortably inside the Free-tier CPU budget.

**If a source consistently nears the CPU ceiling:**

- inspect whether the upstream page size changed dramatically
- confirm the failure is persistent rather than a one-off transient miss
- keep the fan-out design intact unless you have evidence that another architecture is safer

## D1 migrations

```bash
npm run db:migrate:local    # local Miniflare-backed D1
npm run db:migrate:remote   # deployed D1 database
```

New migrations go in `platforms/cloudflare/migrations/` as `NNNN_description.sql`, following on from `0001_init.sql`.

`0010_issue44_fts.sql` adds the FTS5 virtual table `items_fts` behind hybrid search. Two operational notes:

- D1 exports that contain virtual tables can only be read with the SQLite CLI and cannot be re-imported into D1. Restore a backup by importing the base tables first, then rebuild the index with `INSERT INTO items_fts(items_fts) VALUES ('rebuild')` (or let the migration's backfill `SELECT` run again).
- Triggers keep the index in sync through normal refreshes and prunes. If the index is ever suspected of drift, `INSERT INTO items_fts(items_fts) VALUES ('integrity-check')` reports corruption; the rebuild command above repairs it. Never update an external-content FTS row in place — the update trigger deliberately deletes the old row first (`SQLITE_CORRUPT_VTAB` otherwise).
- A hybrid/semantic search that degraded logs `search_degraded` once per cache miss with `mode`, the served `ranking`, each retriever's status (`ok`/`empty`/`unavailable`/`skipped`), and any `failures` classified as `fts` (FTS5/D1 lexical), `ai` (embedder), or `d1` (ranking-pool read). Queries themselves are not logged. `search_rate_limited` means the embedding bucket was empty and the request degraded to lexical rather than failing.

## Custom RSS/Atom feeds

User feeds are rows in `feeds` (migration `0011_issue39_feeds.sql`). Each
enabled row is a `feed:<id>` source in the registry. The `/healthz` JSON stays
scoped to the built-ins, while the `/status` dashboard lists user feeds
alongside them, so a broken feed is visible to the owner without changing the
machine-health contract. The cap is 20 feeds per instance.

Feed management — adding with autodiscovery, OPML import, removing, enabling
and disabling — lives in the companion
[`boring-signal-admin`](https://github.com/boringcode-dev/boring-signal-admin)
app, which writes this Worker's D1 database directly and enqueues first
refreshes through its `REFRESH_QUEUE`. The public Worker exposes no feed
mutation endpoints, so nothing on this deployment can change the feed table
except the admin.

```bash
# Inspect per-feed status from D1 (read-only)
npx wrangler d1 execute boring-signal --remote --command \
  "SELECT id, url, enabled, sort_order, last_fetched_at, last_error FROM feeds ORDER BY sort_order, id"

# Force one feed's refresh (internal route; requires the refresh secret)
curl -s -X POST https://signal.boringcode.dev/internal/refresh/feed/2 \
  -H "X-Refresh-Secret: $REFRESH_SECRET"
```

Interpreting the feed row and `/status`:

- `last_fetched_at` — last successful fetch, including a `304` (snapshot
  unchanged) or a valid feed that currently has zero entries. `etag` and
  `last_modified` are the stored validators the next conditional request
  sends; a successful `200` replaces them only when the response carries
  them, and a `304` or failure keeps the previous values.
- `last_error` — the latest refresh failure (truncated to 500 characters and
  classified in `sync_state.last_error_kind` like a built-in source). A feed
  with `last_error` keeps its previous items; nothing is deleted.
- `enabled` — disabled feeds stay stored but are not enqueued, fetched, or
  listed as source filters. Disable a feed through the admin, or directly:
  `UPDATE feeds SET enabled = 0 WHERE id = ?`.
- `sort_order` — display order, written only by the admin app; the reader
  lists feeds by `sort_order ASC, id ASC`. Existing rows default to 0 until
  the admin's first reorder normalizes them.

Removing a feed through the admin deletes its `items`, `sync_state`,
refresh-lock, and cached-icon rows in the same D1 batch as the feed row. A
queued refresh message for a just-deleted feed is dead-lettered as
`invalid_message` on the next delivery; that is expected.

**Feed icons.** `/feed-icons/<id>` fetches the feed site's conventional
favicon paths on the first request (`/favicon.ico`, then `/favicon.png`); if
both are missing it reads the site's home page and follows the raster icons
declared there in `<link rel="icon">`. It stores the raster bytes in
`feed_icons` (`0013_feed_icons.sql`, 100 KB cap), and serves them with
`Cache-Control: public, max-age=2592000, immutable` plus a matching edge-cache
entry. SVG and non-image responses, oversized bodies, and upstream errors
serve the bundled RSS glyph with a one-hour cache so the fetch is retried
later. After an upstream favicon change, delete the stored row and purge
`https://<deployment>/feed-icons/<id>` (dashboard → Caching → Purge by URL);
the next cache-miss fetches the new icon. Browsers that already cached the
old copy keep it until its 30-day `max-age` expires, so they need a hard
refresh to see the change immediately.

```bash
npx wrangler d1 execute boring-signal --remote --config platforms/cloudflare/wrangler.toml \
  --command "DELETE FROM feed_icons WHERE feed_id = 2"
```

Common failures:

- `invalid feed URL` (400) — the URL failed the public-http(s) policy (private
  host, credentials, or non-standard port). Feed and discovery URLs are
  fetched server-side, so they deliberately share the article-preview SSRF
  rules.
- `upstream returned <status>` / timeouts — check the feed URL in a browser;
  a message dead-letters after 3 deliveries, and the next hourly run retries.
  hnrss.org, for example, occasionally needs more than one attempt from
  Cloudflare's egress.
- `could not parse feed…` in `last_error` — the URL returned HTML or a
  non-feed XML document. Re-run discovery against the site URL to find the
  actual `application/rss+xml`/`application/atom+xml` link.
- Duplicate items across refreshes should not happen: each item's
  `external_id` is a stable hash of its guid (or link), so upserts hit the
  same row even when a long guid exceeds the permalink route's 200-character
  limit.

## Feed categories

Categories are rows in `categories` (name, sort order) and `category_sources` (category id, source key), created and seeded by migration `0020_feed_categories.sql`. The companion admin is the only writer; the public app reads them on the home, notifications, status, and item routes. A read failure logs `categories_load_failed` and renders the pages without interest chips or sidebar headings — it never fails the request. Because the home and notifications HTML are edge-cached, an admin category change appears after the cache expires or the next deploy; there is no invalidation hook.

## Published feeds, permalinks, and WebSub

`GET /feed.xml` (RSS 2.0), `GET /feed.atom` (Atom 1.0), and `GET /feed.json` (JSON Feed 1.1) publish the stored feed; `/feed/<source>.xml|.atom|.json` scopes a single source (`hackernews`, `github`, `huggingface`, or `feed:<id>` for a user feed). Each item's GUID is its server-rendered permalink at `/item/<source>/<external_id>`, which returns canonical, Open Graph, and schema.org JSON-LD metadata. Feeds and permalinks serve only stored D1 rows.

`GET /robots.txt` allows all crawlers and points at `GET /sitemap.xml`, which lists the home page plus up to 2,000 stored item permalinks (newest first, one row per story cluster). Both are built from the request origin, so a preview or local dev documents itself; the sitemap is edge-cached for an hour and keyed on `APP_VERSION`.

**Conditional requests and caching.** `ETag` and `Last-Modified` come from `sync_state.last_success_at` for the feed's scope (the latest success across sources for the combined feeds). A conditional request that matches returns `304` before any item query runs. The Cache API copy is keyed on the same refresh stamp plus origin, format, scope, `APP_VERSION`, and hub flag, so a successful refresh invalidates it; the 300-second TTL is only a backstop. Local `wrangler dev` pins `APP_VERSION` to `dev` and skips the feed cache (the Cache API is a no-op locally anyway), but ETag/304 still work.

**Feed validation.** RSS and Atom were checked with the [W3C Feed Validation Service](https://validator.w3.org/feed/) ("valid RSS feed" / "valid Atom 1.0 feed"). Its recommendations are limited to the expected raw-submission self-URL mismatch (the document's `rel="self"` points at the deployment, not validator.w3.org) and its preference for hex character references in plain-text titles; neither affects validity or reader interoperability. JSON Feed structure (version, required `id`, absolute URLs) is covered by `core/test/feed.spec.ts`; `validator.jsonfeed.org` only accepts a public URL, so validate a deployed feed by entering `https://<deployment>/feed.json` there. Serializers are pure string builders — no I/O, no per-request AI — and `core/test/feed.spec.ts` covers control characters, quotes, ampersands, emoji, GUID stability, and hub advertisement.

Manual check:

```bash
npm run db:migrate:local
npm run dev
curl -s -D - http://127.0.0.1:8788/feed.xml | head -20
curl -s -D - -H 'If-None-Match: <etag from above>' http://127.0.0.1:8788/feed.xml   # 304
curl -s http://127.0.0.1:8788/feed/github.json
curl -s http://127.0.0.1:8788/item/hackernews/<external_id>
curl -s http://127.0.0.1:8788/robots.txt
curl -s http://127.0.0.1:8788/sitemap.xml | head -20
```

**WebSub (optional, external hub required).** Set both variables as Worker vars:

- `SIGNAL_WEBSUB_HUB` — an https WebSub hub endpoint you trust (for production, a managed hub; for testing, a local or disposable WebSub service). Unset keeps hub links and pings off entirely.
- `SIGNAL_PUBLIC_URL` — the deployment's public origin, e.g. `https://signal.boringcode.dev`. The cron path has no request origin, so this is what the ping's absolute topic URLs are built from. It must match the origin users fetch.

When both are set, RSS/Atom advertise `<link rel="hub">`, JSON Feed carries a `_websub.hub` extension, and every response also sends `Link: <self>; rel="self", <hub>; rel="hub"`. After each successful per-source refresh, the Worker POSTs `hub.mode=publish` with the combined and per-source feed URLs as `hub.url` values. The ping runs through `ctx.waitUntil` with a 5-second timeout: it never blocks the refresh response and never fails a refresh. There is no retry beyond the hub's own behavior; failures log `websub_ping_failed` with the source and status (never the hub URL) and are dropped. A hub may ignore a ping when the feed content did not change; that is expected.

## "For You" embedding pipeline

`/api/personalize` is retrieve-then-rerank, not a single LLM call: each item gets a `@cf/baai/bge-base-en-v1.5` embedding once at ingestion time (`core/service.ts`'s `refreshOne`, stored in `items.embedding_json`/`embedding_model`), and at request time only the interests string gets embedded — ranking the ~500-item pool by cosine similarity (`core/personalize/similarity.ts`) needs no LLM call. The existing `CloudflareLlmRanker` then runs only as an optional "polish" pass over the `SIGNAL_PERSONALIZE_POLISH_POOL_SIZE` candidates (default 30; set to `0` to disable the LLM step entirely and serve similarity order on its own — no redeploy needed, just a var change). Candidate selection (`selectCandidates`) reserves one page's worth of slots for the newest items, so a freshly ingested story is considered by the ranker instead of always falling below the polished block — without that reserve, pure similarity retrieval never picked up just-ingested items and they effectively never reached the first "For You" page.

**Re-embedding trigger is presence-only, not staleness.** `D1Repository.listEmbeddedKeys` skips any item that already has a non-null `embedding_json`, so a source's mostly-unchanged trending items don't get re-embedded every hourly refresh — but if an item's title/summary is edited in place after first ingestion (rare for these sources), its embedding silently goes stale with no automatic re-embed. Rows whose ingestion-time embed failed (a transient Workers AI error) stay NULL; the maintenance Workflow's backfill step embeds up to 100 of them per run, so they are picked up within the next hour or two rather than never.

**Neuron budget**: the LLM polish step (one chat-model call over up to ~30 item titles/summaries) dominates Workers AI spend, not the embedder (one batched embed call per source per refresh cycle, only for items missing a vector, plus one tiny embed call per personalize cache-miss request). Under budget pressure, the first lever to pull is `SIGNAL_PERSONALIZE_POLISH_POOL_SIZE`, not the embedding model.

**Rate limit**: cache-miss `/api/personalize` requests are limited to 10 per minute per IP by the Cloudflare Rate Limiting binding (`PERSONALIZE_RATE_LIMITER`; see "Edge rate limiting and WAF" below). Cache hits bypass it. A blocked request returns `429` with `reason: "rate_limited"` and logs `personalize_rate_limited`; interests and client IPs are not logged. The preview route uses a separate `PREVIEW_RATE_LIMITER` binding with its own 20-per-minute limit.

**Manual verification** (no D1/Miniflare integration tests exist for this — same convention as the rest of `D1Repository`):

```bash
npm run db:migrate:local
npm run dev
# trigger one source's refresh, then inspect:
wrangler d1 execute boring-signal --local --config platforms/cloudflare/wrangler.toml \
  --command "SELECT external_id, embedding_json IS NOT NULL AS has_embedding FROM items WHERE source='hackernews' LIMIT 5"
# trigger that source's refresh again and re-run the query — embedding_json
# should be unchanged (not re-computed) for the same rows, confirming the
# ON CONFLICT ... coalesce(excluded.embedding_json, items.embedding_json)
# preserve behavior in repository.ts.
```

With real Workers AI credentials, exercise `/api/personalize` with two paraphrased interests strings (e.g. "rust and distributed systems" vs "distributed systems, rust") and confirm comparable rankings despite the literal string difference — that's the concrete capability this pipeline is meant to deliver over the old cache-key-by-literal-string approach.

## Daily AI briefing

The maintenance Workflow generates one digest per 12-hour window after the queue-backed per-source fan-out completes — never per visitor. `platforms/cloudflare/src/digestGenerator.ts` reads the healthy sources' current items, ranks them by within-source normalized score and recency (`core/digest.ts`'s `selectDigestItems`), and makes one batched Workers AI call (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`, falling back to `@cf/meta/llama-3.2-3b-instruct`). The prompt also carries the previous three headlines and forbids formulaic openers, so successive briefings don't start the same way. The headline must stay grounded in the bullets: a response whose headline shares no subject word with any bullet is treated as invalid, and the fallback model is tried, so a briefing never opens with a subject its bullets don't cover. The result is stored in the `digests` table (`body_json` holds the headline, 3–5 bullets, and `itemKey` citations) and surfaced as notifications: `GET /api/notifications` feeds the header dropdown, `GET /notifications` is the server-rendered list, and `GET /notifications/list` is the paging fragment. Both the API and the page are edge-cached on the digest row count, so a new briefing invalidates them; the TTL is a one-hour backstop. A digest whose `window_end` already covers the latest success stamp, or that is younger than 12 hours, is reused, so the other hourly cron firings cost nothing.

**Trust boundary**: upstream titles and summaries are untrusted data. `buildDigestPrompt` labels them as such, and `parseDigestResponse` drops any citation that does not resolve to an item that was actually in the prompt, then rejects the response entirely if fewer than 3 bullets survive. The notifications page re-resolves citations against stored rows, so a digest never links to a pruned or fabricated item. Sources whose latest attempt failed (`sync_state.last_error` set) or that returned no items are excluded from the prompt.

**Cost**: one call per 12-hour window (plus one retry on the fallback model if the primary errors or returns invalid JSON). The prompt carries at most 20 items; output is capped at 1,200 tokens. Set `SIGNAL_AI_DIGEST=false` to disable generation and make `GET /api/notifications`, `GET /notifications`, and `GET /notifications/list` return `404` (the client then does not render the header bell). Troubleshoot via the `digest_generated`, `digest_generation_invalid`, `digest_headline_ungrounded`, `digest_generation_failed`, and `digest_save_failed` log events.

**Notifications**: the header bell shows a dot while the newest stored notification is newer than the device's `signal.notificationsSeenAt` timestamp. Opening the dropdown marks the displayed set read locally, and that timestamp rides in the sync blob as a top-level `notificationsSeenAt` field — the merge keeps the later timestamp, so reading on one device clears the dot on every synced device and an older device cannot roll it back. The bell's dropdown lists the three newest notifications; View more opens `/notifications`. `GET /notifications` renders the stored briefings newest first, 30 per page, behind the same flag, with a "Daily briefings" filter chip as the extension point for more notification types. Rows are never pruned. Entries expand with native `<details>` (the newest is open on page one) and bullets keep their text even when their cited items have aged out of retention, so old briefings are never blanked. The homepage-style View more button appends the next page in place through the `GET /notifications/list` JSON fragment (`notifications.js`), so paging never navigates. The page is server-rendered; both the page and the fragment are edge-cached on the digest row count plus `APP_VERSION` with a one-hour backstop. `/briefings` and `/briefings/list` now redirect to their `/notifications` equivalents.

## Cross-source story clusters

`refreshOne` clusters its snapshot against the recent pool (the most recently seen `SIGNAL_CLUSTER_POOL_SIZE` items, default 150) after embedding new items. A merge requires BOTH a title-token Jaccard overlap of at least `SIGNAL_CLUSTER_TOKEN_OVERLAP` (default 0.5) and an embedding cosine similarity of at least `SIGNAL_CLUSTER_COSINE_THRESHOLD` (default 0.86) — false merges are worse than duplicates, so raise rather than lower these when tuning. The title-overlap pass runs first; only pairs that clear it fetch and parse stored embeddings, which bounds the per-invocation CPU cost.

Cluster ids are stable: `cluster_id` is derived from the earliest-published member when a cluster first forms (`cluster:<source>:<external_id>`), and both the snapshot upsert and `updateItemClusters` use `coalesce(...)`, so an existing id is never replaced and repeated backfills are idempotent. Unclustered duplicates in the recent pool are backfilled during the same pass. `cluster_size` is recomputed for affected clusters on write, and for every clustered row at the weekly prune.

Manual check after a refresh:

```bash
npm run db:migrate:local
wrangler d1 execute boring-signal --local --config platforms/cloudflare/wrangler.toml \
  --command "SELECT source, external_id, cluster_id, cluster_size FROM items WHERE cluster_id IS NOT NULL ORDER BY cluster_id LIMIT 20"
```

## Maintenance Workflow (weekly prune, embedding backfill, digest)

The maintenance Workflow (`boring-signal-maintenance`, class `MaintenanceWorkflow`) is started by the Queue consumer once every source in a cron run has recorded an attempt, not directly by the cron handler. The clock check still happens in `scheduled()`: `isWeeklyPruneWindow` marks the Sunday 16:00 UTC (23:00 ICT) tick's messages with `weekly: true`, and that is the only tick whose Workflow instance runs the prune step.

```
queue message for the final source of a run settles
        │
        ▼
maintenance-<runId> Workflow instance
  1. prune old items            (weekly tick only)
  2. backfill missing embeddings (bounded batch, every run)
  3. generate digest             (every run, no-ops until the 12-hour window elapses)
  4. console.log(summary)
```

- The instance id is `maintenance-<runId>`; a duplicate `create()` from a concurrent consumer is treated as success, so exactly one instance exists per cron run.
- Workflows bills per step; the plan is 2 steps on an hourly run and 3 on the weekly run, far below the 3,000 free steps/day.
- `pruneOldItems` deletes all but the `SIGNAL_MAX_ITEMS_PER_SOURCE` (default 1000) most recent items per source. GitHub rows are ordered by `last_seen_at DESC`, then `source_rank ASC` within a snapshot, matching the explicit GitHub view; other sources use `coalesce(published_at, first_seen_at) DESC, ...`. After deleting, it recomputes `cluster_size` for every clustered row, since a prune can shrink or dissolve a story cluster.
- The embedding backfill embeds up to 100 rows whose `embedding_json` is still NULL (ingestion-time embedding is best-effort), so similarity ranking eventually covers rows that Workers AI missed during their first refresh. Remaining rows are picked up by later runs.
- Every step has its own retry/backoff and its own entry in the instance history.

Inspect instances and step history:

```bash
npx wrangler workflows list
npx wrangler workflows instances list boring-signal-maintenance
npx wrangler workflows instances describe boring-signal-maintenance latest
```

The instance's final log line is `{"event":"maintenance_workflow_complete","runId":…,"pruned":…,"embedded":…,"digest":"…"}`; `digest` is one of `generated`, `up_to_date`, `no_candidates`, `disabled`, or `failed`.

If a Workflow step exhausts its retries the instance errors and later steps do not run. The next hourly cron starts a fresh instance, so a transient Workers AI or D1 failure self-heals within an hour; only a repeatedly failing prune waits for the next weekly tick.

**Why not a second Cron Trigger:** that was the original design, but deploying a second `[triggers]` cron entry alongside the hourly one made `wrangler deploy` fail outright — `[ERROR] Some triggers failed to deploy for the then-current Worker name: - A request to the Cloudflare API (/accounts/.../workers/scripts/<worker-name>/schedules) failed.`, with no further detail (Wrangler doesn't currently surface the underlying API error for trigger-deploy failures — see [cloudflare/workers-sdk#14288](https://github.com/cloudflare/workers-sdk/issues/14288)). The script, bindings, and vars deployed fine each time; only the schedules update failed, leaving only the original single cron registered. Root cause against the live Cloudflare API was never confirmed (no token available outside CI to reproduce with verbose logging). If you want to retry the two-cron-trigger approach, capture `wrangler deploy --log-level debug` output to get the actual API error body before assuming it'll work differently this time.

1000/source was sized against rows-read cost, not disk. `listFeedItems` now pushes filtering, ordering, and pagination into SQL (`ORDER BY` matching `idx_items_feed_order`, plus `LIMIT`/`OFFSET`), so an unfiltered home-page hit reads only the requested page plus the `limit + 1` lookahead row `core/service.ts` adds to detect a next page — not every matching row. `OFFSET` still makes SQLite walk `offset + limit` index entries before returning rows, so deep pages cost more than the first one; watch D1 Free's 5M-rows-read/day budget as traffic and source count grow. The GitHub view orders by `last_seen_at` (its own view semantics) and sorts that single source's rows in a temp b-tree, which is fine at the per-source cap. The All view is the exception to the page-only read: collapsing one card per story cluster requires ranking every cluster member (`ROW_NUMBER() OVER (PARTITION BY ...)`), so that query scans the filtered set before applying `LIMIT`/`OFFSET`; explicit source views keep the index-backed page path.

## MCP endpoint and llms.txt

`POST /mcp` is a stateless, read-only MCP server (`core/mcp.ts`) over Streamable HTTP. It answers from D1 only — `get_item` matches an exact stored URL or `<source> <external_id>` key and never fetches the URL. Verify locally with:

```bash
npm run db:migrate:local
npm run dev
curl -s http://127.0.0.1:8788/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
curl -s http://127.0.0.1:8788/llms.txt
```

A `403` means the request's `Origin` was not this deployment's origin or a localhost development origin. A `429` means the per-IP limiter (60 per minute, namespace `mcp`) rejected the request. `GET`/`DELETE` return `405`; that is expected, since the endpoint is POST-only.

## Reading cron execution history

Use Cloudflare dashboard → Workers & Pages → `boring-signal` → Triggers → Cron Triggers, or `wrangler tail` while a scheduled run is expected, to confirm `sync_state.last_attempt_at` is updating without user-triggered traffic.

A healthy hourly run shows, in order:

1. the cron firing in Triggers,
2. three `boring-signal-refresh` deliveries (one per source) in Workers & Pages → Queues,
3. one `maintenance-<runId>` Workflow instance (`npx wrangler workflows instances list boring-signal-maintenance`),
4. a `maintenance_workflow_complete` log line whose `digest` field is `generated` or `up_to_date`.

An empty DLQ and an empty `refresh_locks` table are normal. A `refresh_locks` row older than `REFRESH_LOCK_TTL_SECONDS` (120s) is harmless — the next refresh treats it as expired — but a row that keeps reappearing with no matching `sync_state.last_attempt_at` update points at a stuck Worker invocation.

```bash
# Are any source refresh locks stuck?
npx wrangler d1 execute boring-signal --remote --config platforms/cloudflare/wrangler.toml \
  --command "SELECT source, locked_until FROM refresh_locks"
```

## Source health and freshness SLOs

`GET /status` is the server-rendered health dashboard (linked from Settings → Sources, `noindex`, `private, no-store`). It lists each source's derived state, last successful refresh, freshness SLO, last attempt, consecutive failed refreshes, and the classified last error. `GET /healthz` is unchanged: same JSON shape as before, for machines.

**States** (`core/health.ts`, pure and unit-tested):

- `ok` — the last success is inside the source's SLO and no attempt has failed since it. Item count and item churn are deliberately ignored, so a source that legitimately has no new items stays `ok` ("quiet but healthy").
- `degraded` — the data is still inside the SLO, but the latest attempt failed. A partial or failed refresh is never reported as healthy.
- `stalled` — no successful refresh has ever completed, or the last success is older than the SLO. This is the silent-staleness alert.

**SLO defaults**: Hacker News 2h, GitHub 2h, Hugging Face daily papers 26h (one-hour grace over the daily window). Override per source in `wrangler.toml`'s `[vars]` with `SIGNAL_MAX_STALENESS_HOURS`, comma-separated `source=hours` pairs (for example `hackernews=3,github=2,huggingface=26`); malformed pairs are ignored individually. The feed's source-filter buttons show a dot and an "update overdue" label when a source is `stalled`; the badge is server-rendered into the home page and follows its five-minute cache.

**Error classification**: `core/service.ts` classifies the raw error message (`rate_limited`, `http_error`, `parse_error`, `unreachable`) before `D1Repository.recordFailure` stores its 500-character copy, and persists it in `sync_state.last_error_kind` (migration `0007_sync_state_health.sql`). Unrecognised messages (for example a D1 write failure) are left unclassified rather than mislabelled. `source returned zero items` is a `parse_error` failure, not a successful quiet refresh. If the fan-out itself fails before an internal invocation runs (SELF binding error or non-2xx), the cron caller records that failure too, detected by `last_attempt_at` not advancing; already-recorded outcomes are not double-counted.

**Transition logging**: after each queue delivery, the consumer compares freshly derived health with the state persisted in `sync_state.health_state` and logs `source_health_transition` once per change (`event`, `source`, `from`, `to`, `stale`, `consecutive_failures`, `max_staleness_ms`, `last_success_at`, `last_attempt_at`, `last_error_kind`, `last_error`). A source that stays in the same state produces no log line and no D1 write; `health_state` is written only when it changes. `sync_state.consecutive_failures` is incremented by the existing failure write and reset by a successful snapshot, so this adds no per-tick writes either.

**Alerting**: when a transition (or the failure counter crossing `SIGNAL_HEALTH_FAILURE_ALERT_THRESHOLD`, default 3) leaves a source `degraded`/`stalled` after at least N consecutive failures, the Worker also logs a `source_health_alert` event at warn level. Alert delivery is deliberately not implemented in the Worker: configure it outside the repo, for example a Cloudflare Logpush job shipping Workers Logs to your observability provider with an alert on `event = "source_health_alert"`, or a dashboard Workers Logs query. Alerts fire once per state change / threshold crossing, not every cron tick.

**Manual verification**:

```bash
npm run db:migrate:local
npx wrangler d1 execute boring-signal --local --config platforms/cloudflare/wrangler.toml \
  --command "SELECT source, last_success_at, last_error_kind, consecutive_failures, health_state FROM sync_state"
```

Then load `/status` and confirm each source's state matches the timestamps (a source with a fresh success and no error is `ok`; a fresh success plus a newer failed attempt is `degraded`; a success older than the SLO is `stalled`). A local `wrangler dev` run needs `CLOUDFLARE_API_TOKEN` when the Workers AI binding is present, because AI has no local simulator.

## Article preview failures

`GET /api/preview?url=…` only previews URLs that still exist in `items`, so a pruned or changed article URL returns `404` even if it is still visible in an open tab. Failures include a machine-readable `reason` (and `upstream_status` when applicable):

- `422 invalid_url` — the stored URL is not public http(s) (for example an upstream feed emitted a `javascript:` or localhost link)
- `502 blocked` — the upstream returned `401`/`403` (for example DataDome/paywall protection)
- `502 rate_limited` / `502 upstream_error` — the upstream returned `429`/`5xx` after one retry
- `429 rate_limited` — the app's per-IP limiter blocked a cache-miss preview (20 per minute, `Retry-After: 60`). Upstream 429s after retries surface as `502 rate_limited`; the `preview_rate_limited` event identifies the local limiter.
- `504 timeout` — the fetch exceeded the 10-second timeout
- `502 too_large` — the HTML exceeded the 400 KB cap before readable content, or a document exceeded the 5 MB fallback cap
- `502 unsupported_content_type` / `empty_body` / `redirect` / `fetch_failed` — other fetch or extraction failures. `unsupported_content_type` also covers a document the AI fallback could not convert (disabled, timed out, or unsupported by `toMarkdown`).
- `200` with `reason: "no_content"` — the page was fetched and had no readable blocks, and neither the AI nor Browser Run fallback produced content.

Before returning `unsupported_content_type` for a non-HTML response, `too_large` for a truncated page, or `no_content` for an empty HTML page, `fetchArticlePreview` calls the optional Workers AI `toMarkdown` fallback (`platforms/cloudflare/src/previewFallback.ts`). It downloads at most 5 MB (`DEFAULT_MAX_FALLBACK_BYTES`), races the conversion against a 10-second timeout, strips the filename/page-marker headings from PDF output, and maps the Markdown back into validated preview blocks. Standalone images are skipped; the fallback disables AI image-description conversion. Set `SIGNAL_AI_PREVIEW_FALLBACK=false` to disable it. Document text conversion is free in Workers AI.

If the AI conversion returns nothing for an HTML page, the chain calls Browser Run's `markdown` Quick Action (`platforms/cloudflare/src/browserPreviewFallback.ts`) before returning `no_content`. It is limited to `no_content`; PDFs/Office documents, `too_large`, `blocked`, `timeout`, and rate-limited failures never reach it. Browser Run waits for `networkidle2` with 8-second navigation/action and 9-second outer timeouts, blocks images/media/fonts and literal private-host requests, and validates the rendered page status and final URL. Workers Free includes 10 browser-minutes/day and paces Quick Actions to one request per 10 seconds; a `429` is logged and treated as no preview. Set `SIGNAL_BROWSER_PREVIEW_FALLBACK=false` to disable it. Browser Run successes are cached for 30 minutes; the preview cache key is `preview:v11`.

The Worker logs `preview_unavailable` and `preview_empty` events with the URL, reason, and upstream status; `preview_empty` also records `cache_ttl_seconds`. It logs a `preview_ai_fallback` event for each AI attempt (`kind`, `outcome` = `ok`/`empty`/`error`, `ms`, `blocks`, `tokens`, and a capped `error`), a `preview_browser_fallback` event for each Browser Run attempt (`outcome`, `status`, `page_status`, `browser_ms`, `blocks`, and a capped `error`), and `preview_rate_limited` when the `PREVIEW_RATE_LIMITER` binding rejects a cache miss. Successful previews, including AI- and Browser Run-converted ones, are edge-cached for 30 minutes; empty `no_content` results use a 5-minute TTL so a transient fallback failure can retry. Cache-miss previews pass the Cloudflare Rate Limiting binding (20 per 60s per IP key; see "Edge rate limiting and WAF" below); cache hits bypass it. The client retries a preview `503` once after 500 ms; `429`s are not retried because `Retry-After` is 60 seconds. Browser-facing responses are `private, no-store`. Transient upstream `429`/`5xx` responses are retried once with jitter. If bursts produce transient `503`s, check Workers Logs/CPU: the extractor runs in the request invocation, and sequential retries succeeding usually points at the Workers Free 10 ms CPU limit rather than a lasting upstream block. Hugging Face paper pages are parsed as `<head>`+`<main>` with one combined noise selector to keep them closer to that budget; if `exceededCpu` 503s recur for HF URLs, the next lever is the paper Markdown-content endpoint or a stored-summary fallback. Lowering `DEFAULT_MAX_BYTES` in `core/preview.ts` (400 KB today) reduces the parse cost.

## AI article summaries (item_summaries)

`GET /api/summary?url=…` backs the preview panel's **Summarize** button. It only accepts a URL that exactly matches a stored `items.url` (the same guard as `/api/preview`), so it is not an open proxy. The handler is `platforms/cloudflare/src/summarizer.ts`; the pure prompt builder and response validator are `core/summarize.ts`.

Flow on each click:

1. `findItemByUrl` → `404` when the URL is not stored; `normalizePreviewUrl` → `422 invalid_url` when it is not public http(s).
2. Read `item_summaries`. A row younger than seven days returns immediately, before any preview work; cached summaries bypass the rate limiter, like every other cached route. With `cached=1` a miss returns `404 not_cached` here, so the preview-open probe never reads the preview cache, consumes the limiter, fetches upstream, or generates. The summary header's arrow toggles collapse/expand and resets to expanded for each article.
3. Read `preview:v11:<url>` from the Cache API — the entry `/api/preview` already wrote while the panel was loading.
4. On a cache miss, consume `SUMMARY_RATE_LIMITER` **before** calling `fetchArticlePreview`. The cold-edge path runs the same extractor and AI/Browser Run fallback chain as `/api/preview`, but this handler does not write the preview cache; without this check an attacker could force unlimited fallback work by requesting summaries for stored articles whose previews were never opened. A rejection logs `summary_rate_limited` and returns `429` with `Retry-After: 60`.
5. No text blocks → `422 no_content` without an AI call.
6. If the preview came from the cache, consume `SUMMARY_RATE_LIMITER` before generation. A cold-edge fetch already consumed this request's token, so a request spends at most one.
7. Build a bounded prompt (text blocks only, ~12k characters) and call `@cf/google/gemma-4-26b-a4b-it` with `chat_template_kwargs.enable_thinking=false` (reasoning otherwise consumes the output budget and can return empty content), falling back to `@cf/meta/llama-3.2-3b-instruct`. The output must be 40–2,000 characters after code fences are stripped; an empty, short, overlong, or malformed response tries the fallback model. If both fail, return `502` and write no row.
8. Upsert `item_summaries` (`url`, `summary_markdown`, `model`, `created_at`) and return `{ url, blocks, model, generated_at }` with `Cache-Control: no-store`.

Failure modes:

- `422 no_content` — the article has no readable text. The button hides itself for that article; there is no retry.
- `429 rate_limited` — the per-IP summary limiter, consumed by a cold-edge preview fetch or by generation. Fresh D1 rows are unaffected; the client offers **Retry summary**.
- `502` (`reason: "generation_failed"`) — both models errored, returned invalid output, or the chain otherwise exhausted. No row is written. Check Workers Logs for `summary_failed` (with `model` and `error`) and `summary_invalid` (with `raw_preview`).
- `503` (`reason: "unavailable"`, `Retry-After: 3600`) — Workers AI answered with HTTP `429` / error code `3036`: the daily neuron budget is spent. No row is written, so the next click retries. See the dashboard's Workers AI usage; `SIGNAL_AI_SUMMARIZE=false` disables the feature without a code change.
- `504`/`502` on a cold edge — the preview fetch itself failed or timed out; see "Article preview failures" above.

**Model deprecation (error 5028)**: the design's `@cf/qwen/qwen3-30b-a3b-fp8` primary was exercised against the live binding on 2026-12-13 and returned HTTP 410 / error 5028: deprecated 2026-11-20. `@cf/google/gemma-4-26b-a4b-it` (reasoning disabled) is now primary and `@cf/meta/llama-3.2-3b-instruct` is the fallback; both were verified in the same run. The catalog page can lag the runtime, so exercise any replacement id against the binding before use; error 5028 means the id must be removed or replaced. Log events identify the failing model.

Useful checks:

```bash
npx wrangler d1 execute boring-signal --remote --config platforms/cloudflare/wrangler.toml \
  --command "SELECT COUNT(*) AS rows, COUNT(DISTINCT url) AS urls, MAX(created_at) AS newest FROM item_summaries"
npx wrangler d1 execute boring-signal --remote --config platforms/cloudflare/wrangler.toml \
  --command "SELECT model, COUNT(*) AS n FROM item_summaries GROUP BY model"
```

Rows are ~1 KB and keyed by article URL, so there is no prune step. A stale row is regenerated and updated in place; deleting a row forces the next click to regenerate it.

## Read-later archive (saved_articles)

While Article preview is enabled, saving a bookmark archives the extracted preview payload in the D1 `saved_articles` table (migration `0012_saved_articles.sql`). The table is deliberately not related to `items`: the weekly prune only deletes feed rows, so an archived article survives after its source row ages out. Rows are keyed by `(key_hash, url)`, where `key_hash` is the SHA-256 of the client's `X-Sync-Key` (the sync key when sync is on, otherwise a locally generated archive key). An unknown key returns `404`/an empty list, and no public route renders archived bodies.

Caps and eviction:

- `SIGNAL_SAVED_MAX_ARTICLE_BYTES` (default 131072): one payload's JSON. A larger preview is rejected with `413` and never stored.
- `SIGNAL_SAVED_MAX_ITEMS` (default 200) and `SIGNAL_SAVED_MAX_BYTES` (default 16777216): per key. The upsert and the eviction delete run in one `DB.batch` (atomic). Eviction is a newest-first prefix ordered by `archived_at DESC, url DESC`: rows stay while the running byte total and row count fit the caps, and the first row over a cap is deleted with everything older, so eviction is deterministic and oldest-first. The just-written URL is never deleted.
- Empty, blocked, unsupported, and invalid previews carry no usable blocks and are rejected with `422`; invalid block shapes and non-public link/image URLs are dropped in `core/saved.ts` before storage.
- Writes are rate-limited to 30 per minute per IP and reads to 60 (`saved-write`/`saved-read` Cache API limiter namespaces). Responses are `private, no-store`; only the client service-worker cache holds archived payloads for offline reading.

Deleting a bookmark deletes its archive (`DELETE /api/saved?url=…`, idempotent) and only that article's cached payload (`saved-forget` with the URL). An offline removal is queued in `localStorage` under `signal.pendingArchiveDeletes` and retried on reconnect or the next page load; the queue is persisted after each success, so a crash mid-flush retries the rest. A sync-key change clears the whole saved cache (`saved-forget-all`) because those payloads belong to the old key.

Client-side archive failures are not silent: transient failures (offline, `429`, `5xx`) stay queued in `signal.pendingArchiveSaves` and retry on reconnect/launch, and the failure toast offers **Retry**; permanent failures (blocked/empty/unsupported, `404`, `413`, `422`) say the article cannot be archived. The client keeps the archived URLs from `GET /api/saved` in memory (the service-worker cache serves that list offline) so both `…` dialogs hide **Download for offline** once an archive exists; with Article preview disabled no archive is created and the action stays hidden. The Worker logs `saved_request_failed` for an unexpected endpoint error and `saved_payload_corrupt` when a stored `blocks_json` row no longer validates (an ordinary cache miss is not logged). Saved full-text search failures show a "showing title matches only" toast.

Useful checks:

```bash
npx wrangler d1 execute boring-signal --remote --config platforms/cloudflare/wrangler.toml \
  --command "SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes),0) AS bytes FROM saved_articles"
npx wrangler d1 execute boring-signal --remote --config platforms/cloudflare/wrangler.toml \
  --command "SELECT key_hash, COUNT(*) AS n, COALESCE(SUM(size_bytes),0) AS bytes FROM saved_articles GROUP BY key_hash ORDER BY bytes DESC LIMIT 20"
```

If D1 storage climbs unexpectedly, look for many distinct `key_hash` values (each cap applies per key). Rows are personal reading data: do not add them to public pages, feeds, `/llms.txt`, or the MCP tools, and do not log `blocks_json` contents.

## Related reading

The preview panel's related-reading strip is served by `GET /api/related?url=…`, which only answers for URLs that still exist in `items` (otherwise `404`) and never fetches anything. It ranks stored embeddings by cosine similarity in `core/personalize/related.ts` — no Workers AI call — excludes the item itself and its story-cluster members, and caches the result per item URL + `sync_state.last_success_at` (empty results for five minutes). If the strip is missing, check that the item and its recent neighbors have `embedding_json`: the maintenance Workflow's embedding backfill fills gaps, and an empty result degrades to no strip rather than an error.

## Security headers, Content Security Policy, and Trusted Types

SSR HTML and API responses are produced by the Worker, so `web-static/_headers` only covers static assets. Both layers are kept in sync:

| Header                                        | Value                                                        | Applies to                             |
| --------------------------------------------- | ------------------------------------------------------------ | -------------------------------------- |
| `Content-Security-Policy` (or `-Report-Only`) | see below                                                    | SSR HTML (`/`, `/notifications`)       |
| `X-Content-Type-Options`                      | `nosniff`                                                    | every Worker response and static asset |
| `Referrer-Policy`                             | `strict-origin-when-cross-origin`                            | every Worker response and static asset |
| `Permissions-Policy`                          | camera, microphone, geolocation, payment, USB, etc. disabled | every Worker response and static asset |
| `Cross-Origin-Opener-Policy`                  | `same-origin`                                                | every Worker response and static asset |

The policy is built by `platforms/cloudflare/src/securityHeaders.ts`:

- `script-src 'self' 'sha256-…'` — the hash is computed at render time from the exact `theme-init.js` text the template inlines; `app.js`, `notifications.js`, and the lazily loaded Mermaid/DOMPurify bundles are same-origin.
- `style-src` / `style-src-elem` — a per-response nonce covers the inlined hashed stylesheet and the `<style>` elements Mermaid injects per diagram (app.js copies the nonce onto them). `style-src-attr 'unsafe-inline'` is required because Mermaid emits `style=""` attributes inside its SVG; nonces do not apply to style attributes.
- `img-src 'self' data: https: http:` — article previews render images directly from the article's origin.
- `connect-src 'self'`, `worker-src 'self'`, `manifest-src 'self'`, `font-src 'self'`, `media-src 'self'`.
- `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-src 'none'`, `frame-ancestors 'none'`.

The nonce is embedded in the HTML (`<html data-csp-nonce>` and the inline tags) and in the CSP header, and both are stored together in the edge cache (`APP_VERSION` keys invalidate them on deploy), so a cached page always serves a matching nonce.

### Report-only → enforce

`SIGNAL_CSP_REPORT_ONLY` (default `"true"`) sends the policy as `Content-Security-Policy-Report-Only`, so violations appear in the browser console without blocking. The rollout procedure:

1. Deploy with `SIGNAL_CSP_REPORT_ONLY = "true"`.
2. Load `/`, open Settings, switch to Saved, open an article preview with Mermaid enabled, and check the DevTools console. The only expected reports are Trusted Types reports from the vendored Mermaid bundle (see below); CSP directive violations are bugs.
3. Change the var to `"false"` and redeploy. Every inline style/script and same-origin fetch/image must still work; a violation now blocks the resource, so re-check the same views.
4. To roll back, set the var back to `"true"` and redeploy.

The target end state is enforcement; keeping report-only in `wrangler.toml` is only the initial rollout state.

### Trusted Types

`SIGNAL_TRUSTED_TYPES_REPORT_ONLY` (default `"true"`) adds a second report-only policy:

```
require-trusted-types-for 'script'; trusted-types signal signal-notifications dompurify 'allow-duplicates'
```

First-party DOM sinks route every `innerHTML`/`insertAdjacentHTML`/script-URL assignment through a Trusted Types policy: `app.js` owns `signal`, the notifications page's own script owns `signal-notifications` (both files load on that page), and DOMPurify creates its allowed `dompurify` policy. **Do not enforce `require-trusted-types-for` yet**: the vendored Mermaid ESM bundle (`mermaid-esm/entry.js`, 11.17.2) still assigns strings to `innerHTML` internally. Those are the remaining reports when a diagram renders; they are expected and are the concrete blocker for enforcement. Revisit after upgrading or replacing Mermaid, then move the directive into the enforcing policy and remove the report-only header.

## Edge rate limiting and WAF

Four Cloudflare Rate Limiting bindings in `wrangler.toml` protect the routes that can spend Workers AI / Browser Run quota on a cache miss:

| Binding                                          | Limit                     | Used by                                          |
| ------------------------------------------------ | ------------------------- | ------------------------------------------------ |
| `PREVIEW_RATE_LIMITER` (`namespace_id` 1001)     | 20 requests / 60s per key | `/api/preview` cache misses                      |
| `PERSONALIZE_RATE_LIMITER` (`namespace_id` 1002) | 10 requests / 60s per key | `/api/personalize` cache misses                  |
| `SEARCH_RATE_LIMITER` (`namespace_id` 1003)      | 30 requests / 60s per key | semantic/hybrid `/api/items` search cache misses |
| `SUMMARY_RATE_LIMITER` (`namespace_id` 1004)     | 10 requests / 60s per key | `/api/summary` cold-edge preview fetches and generation (fresh D1 rows bypass) |

The key is `<route>:<cf-connecting-ip>`; local requests without the header share `unknown`. Cache hits bypass the limiter. A rejected preview, personalize, or summary request returns `429` with `reason: "rate_limited"` and `Retry-After: 60`, and logs `preview_rate_limited`, `personalize_rate_limited`, or `summary_rate_limited`; a rejected search request instead skips the embedding call and serves the FTS/LIKE ranking, logging `search_rate_limited`, so search never fails because of the limiter. The adapter fails open if the binding throws or is absent, matching the previous Cache API limiter. `/api/state` (sync) and `/mcp` still use the Cache API limiter in `platforms/cloudflare/src/rateLimit.ts` because they only touch D1.

The binding's counters are maintained per Cloudflare location and are eventually consistent; they do not add up to one strict global quota (the same caveat as WAF rate limiting). `wrangler dev` emulates the binding locally, so the limits apply in local testing too. `period` only accepts `10` or `60`; keep the wrangler values in sync with the comments in `src/index.ts` and this table.

### Manual zone-level WAF rule (not in this repo)

Add a dashboard rule when a hard, global limit is needed. It cannot be represented in `wrangler.toml`.

1. Dashboard → the `signal` zone → **Security → WAF → Rate limiting rules**.
2. **Create rule**:
   - Name: `signal expensive APIs`
   - If incoming requests match: custom filter expression
     `(http.request.uri.path eq "/api/preview") or (http.request.uri.path eq "/api/personalize") or (http.request.uri.path eq "/api/summary") or (http.request.uri.path eq "/api/refresh") or (starts_with(http.request.uri.path, "/internal/refresh/"))`
   - Rate: `60` requests per `1 minute`, counting by `IP`.
   - Action: **Block** (or Managed Challenge if you want a softer cutoff).
3. Deploy, then verify with a `curl -i` burst from one IP; the edge rule returns Cloudflare's `429` before the Worker runs. Use the zone's Security Events view to tune the threshold.

The in-Worker binding remains the first line of defense; the WAF rule is the global backstop and also covers requests that never reach the Worker.

### Turnstile (manual, not implemented)

Turnstile is deliberately not wired into the Worker. If abuse still gets through, add it at the zone/WAF layer (Managed Challenge on `/api/refresh` and `/api/preview`) rather than shipping a site key in this repo. A future repo-side implementation would need a `TURNSTILE_SECRET` secret and a server-side `siteverify` call before the expensive path; keep it behind `REFRESH_SECRET`-style gating and never log the token.

## Local SSR smoke procedure

Before considering any `core/render.ts` change done:

1. Run:

   ```bash
   npm run typecheck
   npm test
   npm run db:migrate:local
   ```

2. Start local dev:

   ```bash
   npm run dev
   ```

3. Load `http://127.0.0.1:8788` and verify:
   - the document has no external stylesheet or `theme-init.js` request; both are inlined in `<head>`
   - the response carries `Cache-Control: private, no-store` (the five-minute edge copy lives in the Cache API and is rewritten to this header on the way out)
   - the response carries `Content-Security-Policy-Report-Only` (or `Content-Security-Policy` when `SIGNAL_CSP_REPORT_ONLY=false`), plus `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy: same-origin`; the CSP nonce matches `document.documentElement.dataset.cspNonce`
   - the DevTools console has no CSP directive violations on home, Settings, Saved, or an open preview. Trusted Types reports from the Mermaid ESM bundle are expected while the vendored renderer still uses string `innerHTML`; see "Security headers, Content Security Policy, and Trusted Types"
   - in a regular browser tab the launch veil stays hidden (`display: none`) and is removed from the DOM; in an installed/standalone window it is visible and fades out within about a second
   - throttle the network, then change a source filter or run a search: skeleton cards appear after ~150 ms and are replaced by the new cards; `View more` appends three skeleton rows
   - enable article preview, throttle the network, and open a card: the preview skeleton appears immediately (title, byline, and body placeholders) and the provisional card title is not shown; the fetched title/content then fade in. A failed preview clears the skeleton, restores the card title, and shows the error status
   - with `prefers-reduced-motion: reduce`, skeleton shimmer and the view/Web Animations transitions are disabled
   - typing in the search box shows only the app's close control, not a second native clear X
   - header actions render correctly
   - source filters and search controls render correctly
   - the settings dialog opens and closes, its Appearance/Reading/Sources tabs switch via click and arrow keys, and Cancel/Save show their icons
   - Settings → Sources lists the built-in sources plus any feeds configured in the admin, and each toggle shows or hides its filter
   - empty-state and error-banner markup still look sane
   - `View more` has its icon and its visibility matches whether another page exists
   - enabling article preview, clicking a card, and confirming the panel renders rich text links, images/captions (without contributor avatars), tables, reading metadata, and (for Hacker News) a Comments action in the `…` dialog; `Open original` points at the article; the active card is highlighted and previous/next move through the visible list, with Next loading the next page when the last rendered card is previewed and more pages exist
   - enabling Mermaid rendering in Settings and opening a preview with a `mermaid` fence: the diagram renders in the active theme under both report-only and enforced CSP (the nonce carries Mermaid's injected styles), **Source** toggles back to the fence, **Copy** copies the source, and switching themes re-renders the diagram
   - card host-row actions: the `…` dialog shows Share, Comments only for Hacker News, and Open original, and every action works without opening the preview
   - Share uses the native share sheet on supporting browsers and copies the article link otherwise; verify it from both the card `…` dialog and the preview `…` dialog
   - on a viewport 900px or narrower the preview panel is fullscreen and its footer places the bookmark, `…`, and Close after Previous/Next in both orientations; above 900px the panel is an aside and those controls stay in its header. The `…` dialog is headed by the article title with its source icon/host and a close button, with full-width action rows over the standard backdrop; it closes on X, backdrop click/Escape and leaves the preview open
   - on a phone, a rightward drag from the left screen edge moves the fullscreen preview with the finger and closes it past the distance/velocity threshold, returning to the previous feed position; a short drag springs back, vertical edge drags still scroll the article, and the gesture is ignored while the `…` dialog is open
   - in an installed iOS PWA in phone portrait, both the page header and the preview panel header sit below the iOS 26 status-bar blur
   - opening the preview on iOS portrait updates the status bar/toolbar tint to the panel surface color, so the strip above the panel is not the page background color and the panel header is not visibly blurred
   - in iPhone landscape, the header, feed cards, filters, and full-screen preview content stay inside the left/right safe-area insets (no notch/Dynamic Island overlap)
   - with preview open in phone landscape, Install/New version and For You collapse to icon-only controls, and feed-row text keeps the same reduced size whether or not an article is previewing
   - enabling bookmarks in Settings, bookmarking a card, confirming the Saved count and view, then reloading to confirm the bookmark persists; disabling bookmarks hides the card/preview controls and Saved filter, leaves the Saved view, and re-enabling restores the saved item

4. If the change also affects `/api/items`, hit the endpoint directly and verify the JSON shape still matches what `web-static/static/app.js` expects.

## PWA shell updates

The launch veil and skeleton styles are part of the server-rendered HTML/CSS shell. When changing `core/render.ts`, `web-static/static/style.css`, `web-static/static/theme-init.js`, or `web-static/static/app.js`:

- run `npm run build:assets` and commit the regenerated `web-static/static/<name>-<hash>.*` files and `manifest.json`; CI's `check:assets` step fails when they drift
- bump `SHELL_CACHE` in `web-static/service-worker.js` when the precache set or HTML shell changes
- bump `SAVED_CACHE` in `web-static/service-worker.js` when the archived payload shape served by `GET /api/saved` changes, so old cached payloads are dropped
- when replacing `web-static/static/preview-diagrams.js`, `web-static/static/mermaid-esm/entry.js`, or its chunks, bump the matching `?v=` value in `web-static/static/app.js` or `preview-diagrams.js`

The service worker static-asset handler keys `/static/` requests by their full URL (query included), so a `?v=` bump misses the previous module's cache entry; non-`/static/` shell assets still match with the query ignored. The navigation handler is network-first, but the version bump ensures installed clients install the new shell atomically.
