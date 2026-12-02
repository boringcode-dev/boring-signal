# Architecture

## Layout

| Path                                                                                  | Responsibility                                                                                |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [`core/domain.ts`](../core/domain.ts)                                                 | Shared domain types such as `FeedItem`, `SyncState`, `CardView`, and `RefreshOutcome`.        |
| [`core/ports.ts`](../core/ports.ts)                                                   | `FeedRepository` interface — the persistence seam platform adapters implement.                |
| [`core/service.ts`](../core/service.ts)                                               | Refresh orchestration, feed pagination, health payloads, card-building, and error projection. |
| [`core/health.ts`](../core/health.ts)                                                 | Pure source-health derivation (freshness SLOs), error classification, and transition detection. |
| [`core/statusPage.ts`](../core/statusPage.ts)                                         | Server-side HTML rendering for the `/status` source-health dashboard.                         |
| [`core/render.ts`](../core/render.ts)                                                 | Server-side HTML rendering for the feed UI.                                                   |
| [`core/feed.ts`](../core/feed.ts)                                                     | Pure RSS 2.0, Atom, and JSON Feed 1.1 serializers, permalink/GUID building, and feed ETag/304 helpers. |
| [`core/feedRoutes.ts`](../core/feedRoutes.ts)                                         | Pure route parsing and validation for `/feed*` and `/item/*` paths.                          |
| [`core/feeds.ts`](../core/feeds.ts)                                                   | User-feed helpers (issue #39): URL/SSRF policy, redirect-validated fetch, OPML parsing, and `<link rel="alternate">` discovery. |
| [`core/sources/rss.ts`](../core/sources/rss.ts)                                       | RSS 2.0/Atom adapter for user feeds, including conditional requests and stable item ids.      |
| [`core/itemPage.ts`](../core/itemPage.ts)                                             | Server-rendered item permalink page and schema.org JSON-LD.                                   |
| [`core/preview.ts`](../core/preview.ts)                                               | Reader-view URL validation, guarded article fetch, and rich text/image/table extraction.      |
| [`core/previewMarkdown.ts`](../core/previewMarkdown.ts)                               | Validated Markdown-to-`PreviewBlock` mapping for the optional platform fallback.              |
| [`core/digest.ts`](../core/digest.ts)                                                 | Daily-briefing prompt building and structured-output validation, including the citation guard. |
| [`core/sync.ts`](../core/sync.ts)                                                     | Anonymous sync blob validation, key hashing, and merge rules (bookmarks, visited, preferences). |
| [`core/saved.ts`](../core/saved.ts)                                                   | Read-later archive payload validation, per-key storage caps, and oldest-first eviction.        |
| [`core/mcp.ts`](../core/mcp.ts)                                                       | Read-only MCP JSON-RPC handling, protocol negotiation, and tool mapping.                      |
| [`core/llms.ts`](../core/llms.ts)                                                     | `/llms.txt` generator documenting the public API for agents.                                  |
| [`core/sources/`](../core/sources)                                                    | Upstream source adapters plus shared HTTP/HTML parsing helpers.                                |
| [`platforms/cloudflare/src/index.ts`](../platforms/cloudflare/src/index.ts)           | Worker request router, scheduled entrypoint, and Queue consumer wiring.                       |
| [`platforms/cloudflare/src/refreshQueue.ts`](../platforms/cloudflare/src/refreshQueue.ts) | Refresh message schema/validation, retry classification, dead-letter routing, and run-completion detection. |
| [`platforms/cloudflare/src/refreshRunner.ts`](../platforms/cloudflare/src/refreshRunner.ts) | Per-source refresh lock; the one guarded `refreshOne` call shared by the queue and manual paths. |
| [`platforms/cloudflare/src/maintenanceWorkflow.ts`](../platforms/cloudflare/src/maintenanceWorkflow.ts) | `WorkflowEntrypoint` that runs prune -> embedding backfill -> digest after a completed cron run. |
| [`platforms/cloudflare/src/maintenanceSteps.ts`](../platforms/cloudflare/src/maintenanceSteps.ts) | Testable step ordering/summary for the maintenance Workflow.                                  |
| [`platforms/cloudflare/src/embeddingBackfill.ts`](../platforms/cloudflare/src/embeddingBackfill.ts) | Bounded re-embed of rows still missing a stored vector.                                       |
| [`platforms/cloudflare/src/repository.ts`](../platforms/cloudflare/src/repository.ts) | D1-backed `FeedRepository` implementation plus refresh locks, embedding backfill writes, and the saved-article archive. |
| [`platforms/cloudflare/src/previewFallback.ts`](../platforms/cloudflare/src/previewFallback.ts) | Workers AI `toMarkdown` adapter for document/empty previews.                         |
| [`platforms/cloudflare/src/browserPreviewFallback.ts`](../platforms/cloudflare/src/browserPreviewFallback.ts) | Browser Run markdown adapter for JavaScript-rendered pages.                   |
| [`platforms/cloudflare/src/digestGenerator.ts`](../platforms/cloudflare/src/digestGenerator.ts) | Workers AI daily-briefing generator, run once per 12-hour window from the maintenance Workflow. |
| [`platforms/cloudflare/src/statusPage.ts`](../platforms/cloudflare/src/statusPage.ts) | `/status` adapter: reads `sync_state`, derives health, renders the page.               |
| [`platforms/cloudflare/src/healthTransitions.ts`](../platforms/cloudflare/src/healthTransitions.ts) | Persists/logs source-health transitions from the scheduled handler, once per change. |
| [`platforms/cloudflare/src/webSub.ts`](../platforms/cloudflare/src/webSub.ts) | Best-effort WebSub publish pings via `waitUntil`, gated by `SIGNAL_WEBSUB_HUB`.       |
| [`platforms/cloudflare/src/rateLimit.ts`](../platforms/cloudflare/src/rateLimit.ts) | Cache API fixed-window limiter for sync and MCP requests (cheap D1 work).             |
| [`platforms/cloudflare/src/rateLimitBinding.ts`](../platforms/cloudflare/src/rateLimitBinding.ts) | Cloudflare Rate Limiting binding adapter for preview/personalize cache misses. |
| [`platforms/cloudflare/src/securityHeaders.ts`](../platforms/cloudflare/src/securityHeaders.ts) | CSP construction (script hashes, style nonce), baseline security headers, and the Trusted Types report-only policy. |
| [`platforms/cloudflare/migrations/`](../platforms/cloudflare/migrations)              | D1 schema migrations.                                                                         |
| [`web-static/`](../web-static)                                                        | Browser assets: CSS, JS, icons, manifest, service worker.                                     |

## Runtime flow

1. The Worker handles `/`, `/notifications`, `/notifications/list`, `/status`, `/api/items`, `/api/notifications`, `/api/state`, `/api/saved`, `/api/preview`, `/api/related`, `/api/refresh`, `/api/feeds` (plus `/discover`, `/opml`, and `/:id`), `/feed.xml`, `/feed.atom`, `/feed.json`, `/feed/:source.:format`, `/item/:source/:externalId`, `/healthz`, `/mcp`, and `/llms.txt`. Old `/briefings` URLs redirect to `/notifications`.
2. Source adapters fetch upstream content and normalize it into `FeedItem` values. The registry (`core/sources/index.ts` `build(feeds)`) contains the three built-ins plus one `RssSource` per enabled user feed, so a custom feed is refreshed by exactly the same pipeline.
3. Snapshots are upserted into D1 by `(source, external_id)`.
4. The service layer turns stored items into card summaries and HTML/JSON responses.
5. The hourly cron trigger publishes one Queue message per source. The consumer runs each message in its own invocation behind a per-source refresh lock, retries failures, and dead-letters repeated ones.
6. The consumer that settles the last source of a cron run starts the maintenance Workflow (weekly prune, embedding backfill, digest) with an instance id derived from the run id.

## Platform boundaries

- `core/` never imports `cloudflare:*`, `Deno.*`, or `node:*`.
- Platform-specific persistence and request wiring live under `platforms/*`.
- A second deployment target should implement `FeedRepository` once and provide its own entrypoint rather than forking `core/service.ts` or `core/render.ts`.

## Client state

Browser-only preferences and reading state live in `localStorage`: theme preference (including Auto, which follows the device), density, visible sources, the article-preview and bookmark-visibility settings, visited links, and saved articles. Bookmarks store a display snapshot, so they survive source pruning and offline use. Saved article bodies live server-side in `saved_articles`, scoped to the sync key's hash (or a locally generated archive key while sync is off); the client reads them through `GET /api/saved` before the live preview, and the service worker caches those payloads so a saved article opens with full text while offline.

`localStorage` stays the offline-first source of truth with no account involved; feed display order is one of those preferences (`signal.feedOrder`, sorted client-side into the filter bar and Settings, synced as `preferences.feedOrder`). Settings → Sync can generate a random sync key that enables anonymous multi-device sync through `GET`/`PUT /api/state`; the key travels only in the `X-Sync-Key` header (never a URL) and D1 stores just its SHA-256 hash, so an unknown key returns no data and nothing is enumerable. Each PUT sends the local blob and the Worker merges it with the stored copy via `core/sync.ts` — bookmarks union by URL (with removal tombstones so deletions propagate), visited links union, and interests/preferences last-write-wins on `preferencesUpdatedAt` — then returns the merged blob for the client to apply. Without a key, or while offline, the app works entirely on-device. Settings → Sync also exports and imports that state as JSON; OPML export is not implemented yet. The server embeds the current source registry (built-ins plus user feeds) on `body[data-source-registry]`, so the client's filter bar and Settings source toggles include custom feeds without a second request. Settings → Sources lists feeds from `GET /api/feeds`, and its add/discover/OPML/remove controls call the feeds API directly; a server-side change re-renders the client registry so the filter bar updates without a reload.

## Loading and launch states

- The inline pre-paint theme script also records `display-mode: standalone` (and iOS `navigator.standalone`) as `data-standalone`. The server renders a lightweight boot veil; CSS only displays it in an installed app, and `app.js` fades and removes it after the first content frame. Browser tabs never see it, so it does not affect LCP.
- Client-side feed loads use skeleton cards. A 150 ms delay avoids flashing placeholders on fast responses when a feed is already on screen (an empty grid shows them immediately); replace loads snapshot the current grid so a failed request can restore it, and append loads add three skeleton rows at the bottom.
- The article preview shows its skeleton immediately, starting with a title placeholder; the provisional card title is never shown, and the fetched title/content fade in. Aborts and failures clear the skeleton, restore the card title, and show the readable status message. Feed skeletons keep their 150 ms delay to avoid flashing on fast feed loads. A transient `503` from the preview endpoint is retried once after 500 ms; `429`s are not retried because the limiter's `Retry-After` is 60 seconds.
- Skeleton cards are `aria-hidden`; the grid sets `aria-busy`, and a visually hidden live region carries the loading message.
- Completed replace loads crossfade through the View Transitions API when available, with a Web Animations fade fallback. `prefers-reduced-motion: reduce` disables shimmer and both transition paths.
- The search field hides the browser's native `type="search"` clear control; the app's search toggle/close button is the only clear affordance.

## Data model and refresh behavior

- Items are upserted by `(source, external_id)`.
- A refresh never deletes existing rows — a failed fetch records the failure in `sync_state` and leaves prior data in place.
- The original `published_at` is preserved across re-fetches via `coalesce(items.published_at, excluded.published_at)` so an upstream source cannot reorder an existing item by later emitting a different date.
- Source requests share a retry helper with a descriptive `User-Agent`/`Accept` header, `Retry-After`-aware 429 backoff, and error details capped at 200 characters (HTML error pages become a fixed message). GitHub 429s become a concise “temporarily rate-limiting; showing cached items” message instead of GitHub's raw JSON. Hugging Face uses its daily-papers JSON API (the same 50 entries) instead of scraping the ~1.4 MB trending HTML page, which reduces CPU and avoids HTML challenge bodies.
- `D1Repository.listFeedItems` pushes filtering, ordering, and pagination into SQL; `feedOrderBySql` mirrors the shared comparator in `core/sources/listInMemory.ts`. The All view adds a `ROW_NUMBER()` pass so it can page cluster survivors without reading every matching row into the Worker, while explicit source views keep the index-backed page read. `listFeedItemsForRanking` still sorts in application memory because it returns every candidate's embedding. `sort=momentum` ranks by `star_velocity`/`points_velocity` from `metadata_json` via SQLite's JSON1 functions, then applies the same date tiebreak; unranked items fall back to date order. The server-rendered home feed always requests the date order; momentum is an opt-in client preference (Settings → Reading, `signal.momentumSortEnabled`, off by default) that refetches `/api/items?sort=momentum` and adds the `is-momentum-enabled` root class that reveals the GitHub badges. The preference is part of `SyncPreferences`, so it follows the same last-write-wins preferences clock as the other synced settings and is included in JSON export/import. The API keeps `sort=momentum` available independently of the UI preference.
- Star/point velocity comes from signal's own refresh snapshots (`item_stats`, migration `0009_add_item_stats.sql`) rather than GitHub's per-repository API or the retired "stars today" HTML. `saveSnapshot` records one observation per tracked item (GitHub `total_stars`, HN `score`) at each successful refresh and prunes rows older than eight days. Before saving, `core/service.ts` reads the observations around the 24h/7d cutoffs through `listItemStatHistory` and `core/momentum.ts` writes `stars_24h`/`stars_7d`/`star_velocity` or `points_24h`/`points_7d`/`points_velocity` into item metadata. A baseline must sit within three hours of its cutoff, so a sparse or post-deploy history omits the delta instead of mislabeling a wider window. The history read is best-effort: a failure leaves the metadata untouched and the refresh still saves, and a failed upstream fetch leaves the previous snapshot (and its deltas) in place for cached rendering.
- Cross-source story clusters live in `items.cluster_id`/`cluster_size` (migration `0005_add_item_clusters.sql`). Each successful refresh compares its snapshot against the most recently seen items using title-token Jaccard overlap plus stored-embedding cosine similarity (`core/personalize/cluster.ts`; defaults 0.5 overlap and 0.86 cosine, both required). A cluster id derives from its earliest-published member the first time the cluster forms and is never rewritten — the snapshot upsert and `updateItemClusters` only fill a NULL id — so repeated refreshes and backfills stay idempotent. The All view collapses to one card per cluster with the hidden members attached as duplicates; explicit source views keep every row.
- Search is hybrid behind `GET /api/items?q=…&mode=hybrid|semantic|lexical` (the web client asks for `hybrid`; the default stays `lexical`). Hybrid fuses two retrievers over bounded candidate lists — FTS5 BM25 over `items_fts` (migration `0010_issue44_fts.sql`: an external-content index over title, summary, author, and URL, with the update trigger deleting the old row before inserting the new one to avoid `SQLITE_CORRUPT_VTAB`) and cosine similarity over the newest 500 stored embeddings (`core/personalize/similarity.ts`) — using reciprocal rank fusion plus a faint half-life recency boost (`core/search.ts`). `semantic` uses only the embeddings; `lexical` is the original LIKE scan in `D1Repository.listFeedItems`, which still honors the `sort` parameter. `core/service.ts` degrades path by path: a failed embedder leaves the FTS ranking, a missing FTS index leaves the semantic ranking, and nothing being retrieved falls back to LIKE. The response's `ranking` field names the retriever(s) that actually contributed candidates — so an empty embedding pool reports `lexical`, not `hybrid` — and `searchFeedItems` also returns per-retriever status plus failure kinds (`fts`/`ai`/`d1`) that never reach the client; the platform logs one `search_degraded` event per degraded cache miss. The All view still collapses story clusters before paging.
- User feeds (issue #39) are rows in `feeds` (migration `0011_issue39_feeds.sql`): `id`, `url` (unique), `title`, `site_url`, `etag`, `last_modified`, `enabled`, `last_fetched_at`, `last_error`. The registry maps each enabled row to a `feed:<id>` source. Feed display order is a per-reader setting (`signal.feedOrder` in localStorage, carried in the synced preferences blob), applied by the client to the filter bar and Settings list; the server-rendered order stays by id. `RssSource.fetchResult` sends the stored `If-None-Match`/`If-Modified-Since` validators; a `304` is reported as `notModified`, and a successfully parsed feed with zero entries as `empty`. Both are successes recorded through `recordUnchangedSnapshot` without touching items (a brand-new feed is not a parse failure), while a `200` stores the new validators and the feed's self-described title/site URL on the row (`platforms/cloudflare/src/refreshRunner.ts`). A feed failure — including a thrown infrastructure fault — writes only that feed's `sync_state` row and `feeds.last_error`; built-in sources are untouched. Feed URLs are fetched server-side, so they pass the preview path's public-http(s) policy and each redirect hop is re-validated (`core/feeds.ts`). `/healthz` and digest generation stay scoped to the built-in sources; the `/status` dashboard now lists enabled user feeds too (title plus site favicon, default 2-hour SLO), per-feed JSON status is exposed by `/api/feeds`, and MCP `list_sources` lists feeds alongside the built-ins. Each refresh keeps at most 50 items per feed, accepts at most a 1 MB document (larger bodies fail the parse instead of saving a partial snapshot), and the instance accepts at most 20 feeds, enforced in the repository's insert path.
- Source health is derived, not stored as the source of truth. `core/health.ts` maps `sync_state.last_success_at`/`last_attempt_at`/`last_error` plus per-source freshness SLOs (2h Hacker News and GitHub, 26h Hugging Face daily papers; `SIGNAL_MAX_STALENESS_HOURS` overrides in `wrangler.toml`) to `ok`/`degraded`/`stalled`. A failed or zero-item refresh records a failure, so it can never read as healthy; a success inside the SLO with no newer failed attempt is `ok` even when the source has no new items. `GET /status` renders the derivation server-side, and the feed's source filters show a stale dot for `stalled` sources. Raw failure messages are classified (`rate_limited`, `http_error`, `parse_error`, `unreachable`) in `core/service.ts` before `recordFailure` caps them, and the kind is stored in `sync_state.last_error_kind` (migration `0007_sync_state_health.sql`). After each queue delivery the consumer compares the derived state with `sync_state.health_state` and persists/logs only actual transitions, so a stable source costs no extra D1 write and no log line per tick; `consecutive_failures` feeds the alert threshold. `/healthz` keeps its existing JSON shape.

## Published feeds and permalinks

- `core/feed.ts` serializes the stored feed as RSS 2.0, Atom (RFC 4287), and JSON Feed 1.1 at `/feed.xml`, `/feed.atom`, `/feed.json`, plus per-source variants at `/feed/<source>.xml|.atom|.json`. Items come from the same `feedItems`/`listFeedItems` path as the home page (the 50 newest rows for the scope), so the combined feed collapses story clusters exactly like the All view.
- Each entry's GUID is its canonical permalink, `${origin}/item/<source>/<externalId>`, built from stable identity only: `fetchedAt`, score, title edits, and rank changes never alter it. XML text is filtered to XML 1.0's allowed character set and escaped, so control characters, quotes, ampersands, and markup in upstream titles/summaries cannot break the document.
- `/item/:source/:externalId` renders server-side from D1 only (`findItemByKey`), with canonical and Open Graph tags plus JSON-LD (`DiscussionForumPosting` for Hacker News, `Article` for GitHub and Hugging Face). Unknown or pruned items return `404`; the route never fetches the external URL.
- `ETag`/`Last-Modified` are seeded from `sync_state.last_success_at` for the feed's scope. Conditional requests return `304`, and the Cache API key includes the same stamp (plus origin, format, app version, and hub flag), so a successful refresh invalidates both without an explicit purge.
- WebSub: when `SIGNAL_WEBSUB_HUB` (https) and `SIGNAL_PUBLIC_URL` are set, RSS/Atom carry `rel="hub"` links, JSON Feed carries a `_websub` extension plus a `Link` header, and each successful refresh queues a publish ping for the combined and per-source topics through `waitUntil` (`platforms/cloudflare/src/webSub.ts`). The ping never blocks or fails the refresh.

## `FeedRepository`

```ts
interface FeedRepository {
  saveSnapshot(source, fetchedAtIso, items): Promise<void>;
  recordFailure(source, attemptedAtIso, message, errorKind?): Promise<void>;
  recordNotModified(source, fetchedAtIso): Promise<void>;
  listSourceStates(): Promise<Record<string, SyncState>>;
  getCurrentItems(source, limit): Promise<FeedItem[]>;
  findItemByUrl(url): Promise<FeedItem | null>;
  listFeedItems(
    limit,
    offset,
    source,
    sources,
    searchQuery,
    sort?,
  ): Promise<FeedItem[]>;
  listItemStatHistory(
    source,
    externalIds,
    sinceIso,
  ): Promise<Map<string, ItemStatObservation[]>>;
  countTotalItems(): Promise<number>;
  listFeeds(): Promise<FeedRecord[]>;
  addFeeds(feeds): Promise<FeedRecord[]>;
  removeFeed(id): Promise<boolean>;
  saveFeedRefresh(feedId, state): Promise<void>;
}
```

This keeps refresh logic, rendering, and feed shaping independent of D1-specific APIs. Persisting the scheduler's last derived health state (`saveSourceHealthStates`) is a D1-specific concern used only by the cron transition logger, so it is not part of this port.

## Caching

- `GET /` is cached per URL (including the raw query string) for five minutes through the Cache API. `APP_VERSION` is part of the key and changes on every deploy, so a release invalidates old HTML; local `wrangler dev` keeps `APP_VERSION` at `dev` and skips the home cache so template/CSS edits are never hidden. The browser-facing response is `private, no-store`: the five-minute copy is internal to the Cache API, which keeps Cloudflare's Browser Cache TTL setting from rewriting the client TTL.
- `GET /status` is never cached (`private, no-store`), so health, staleness, and error classification always reflect the current `sync_state` rows.
- `GET /api/items` is edge-cached until the underlying sources next refresh (the key includes `sync_state.last_success_at`, the active source scope, and the search mode). A semantic/hybrid request that had to serve a different ranking (AI or FTS unavailable, or the search rate limit hit) or returned no results is cached for five minutes instead of the items TTL, so the full path is retried soon rather than pinned for hours — including after an embedding backfill, which does not advance the freshness stamp. Only a cache miss on the embedding path consumes `SEARCH_RATE_LIMITER`; the search then degrades to lexical instead of returning `429`, so typing never spends an embedding call per keystroke. Feed routes follow the same pattern: `/feed*` responses are edge-cached per origin/format/scope with `sync_state.last_success_at` in the key (a 300-second TTL is only a backstop), conditional requests are answered before any item query, and clients receive `public, max-age=300` with `ETag`/`Last-Modified`. The daily briefing is generated once per 12-hour window by the maintenance Workflow, not per request; `SIGNAL_AI_DIGEST=false` disables generation and makes the notification routes return `404`. Notifications are derived from stored digests: `GET /api/notifications` feeds the header dropdown with the three latest, and the server-rendered `/notifications` page lists them newest first, 30 per page. Both are edge-cached on the digest row count (a new briefing changes the key) with a one-hour backstop. Page entries expand with native `<details>` and a small `notifications.js` appends further pages through the cached `/notifications/list` JSON fragment, so paging never navigates. Read state is a timestamp in localStorage, merged across devices through the sync blob (`notificationsSeenAt`, later value wins), and drives the header dot. Successful article previews, including AI- and Browser Run-converted ones, are cached for 30 minutes; empty `no_content` results use a 5-minute TTL so a transient fallback failure can retry. `GET /api/related` is edge-cached per item URL plus `sync_state.last_success_at` until the next successful refresh (empty results for five minutes), and browsers receive `private, no-store` like the other API routes. Cache-miss previews pass the `PREVIEW_RATE_LIMITER` Cloudflare Rate Limiting binding (20 per 60s per IP key, fail-open); cache-miss `/api/personalize` requests use `PERSONALIZE_RATE_LIMITER` (10 per 60s), while cached rankings bypass it. Both bindings keep counters per Cloudflare location (see docs/RUNBOOK.md); `/api/state` and `/mcp` keep the Cache API limiter because they only touch D1. Both endpoints use the same split as the home page: the Cache API holds the edge copy, while clients receive `private, no-store`, so the CDN/Browser Cache TTL cannot extend the client TTL.
- SSR HTML carries a Content Security Policy built from the exact inlined bytes: `theme-init.js` is hash-locked, the inline `style.css` and Mermaid's runtime style elements use a per-response nonce (the nonce travels with the cached copy), and `style-src-attr` stays `'unsafe-inline'` for Mermaid's SVG style attributes. Baseline `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy` headers are applied to every Worker response and mirrored for static assets in `_headers`. `SIGNAL_CSP_REPORT_ONLY` defaults to report-only and can flip the policy to enforcing; Trusted Types is report-only because the vendored Mermaid renderer still uses string `innerHTML` (docs/RUNBOOK.md).
- `style.css` and `theme-init.js` are read from the `ASSETS` binding once per isolate and inlined into the server-rendered HTML, so first paint has no render-blocking network requests. The files remain the single source of truth and are still served directly for cached shells.
- [`web-static/_headers`](../web-static/_headers) marks versioned static assets as immutable for a year; `service-worker.js` keeps `must-revalidate` so updates land.

## Refresh fan-out design

Cloudflare Workers Free has a tight per-invocation CPU budget. Fetching and parsing all three sources in one handler would create unnecessary coupling between unrelated source failures and CPU spikes.

The automatic (cron) path uses Cloudflare Queues:

- `scheduled()` publishes one message per source — built-ins and enabled user feeds alike — to `REFRESH_QUEUE`; adding a feed enqueues a one-off message for it too, so its first fetch does not wait for the next cron tick
- the consumer is configured with `max_batch_size = 1`, so every source refresh is a fresh invocation with its own CPU budget
- a failed source is retried up to 3 deliveries, independently of the other sources; the final failure is written to `REFRESH_DLQ` with the original message and error
- malformed messages are dead-lettered immediately
- `refreshOne` runs behind a D1-backed per-source lock (`refresh_locks`) so no two invocations can interleave `items`/`sync_state` writes for the same source

The manual path (`POST /api/refresh`) stays synchronous and still fans out through the `SELF` binding:

- each source refresh runs as a fresh invocation at `POST /internal/refresh/:source` (`feed/:id` for a user feed)
- `REFRESH_SECRET` gates those internal routes
- the internal route takes the same per-source lock, so a manual refresh and the cron consumer cannot race; a locked source returns `ok: false` with `refresh already in progress`

Either path records a failure in only that source's `sync_state` row and never wipes its existing `items` rows.

After a cron run, the consumer that settles the run's last source starts the `MaintenanceWorkflow` (instance id `maintenance-<runId>`). Its steps are prune (weekly tick only), embedding backfill, and digest generation; each step has its own retry policy and appears in the instance history. Moving the digest here keeps one Workers AI call per 12-hour briefing window and guarantees it runs after the queue refreshes instead of racing them.

## Article preview

The optional article preview is served by `GET /api/preview?url=…`.

- The requested URL must exactly match a stored `items.url`. This check, not the fetch layer, is what keeps the endpoint from acting as an open proxy; `signal.articlePreviewEnabled` only controls the client behavior.
- `core/preview.ts` additionally rejects non-http(s) schemes, credentials, non-standard ports, and loopback/private/link-local hosts, and re-checks the final URL after redirects.
- Article fetches time out after 10 seconds and read at most 400 KB of HTML (5 MB when a document is handed to the optional fallback). Transient upstream `429`/`5xx` responses are retried once with jitter. `PreviewUnavailableError` carries a structured reason (`blocked`, `rate_limited`, `upstream_error`, `timeout`, `unsupported_content_type`, `too_large`, `empty_body`, `redirect`, `invalid_url`) plus the optional upstream status; the endpoint logs `preview_unavailable`/`preview_empty` events and returns the reason so the client can show a specific message. The extractor removes scripts/navigation/footer noise and returns structured text segments, image blocks, and table blocks only — upstream HTML is never returned or injected. Text renders with `textContent`/DOM nodes; inline anchors are limited to URLs that pass the same public http(s) validation, and image URLs are re-validated before the browser loads them directly with `loading="lazy"` and `referrerpolicy="no-referrer"`.
- If the built-in extractor finds no blocks (`no_content`), truncation left no blocks (`too_large`), or the upstream is a non-HTML document (`unsupported_content_type`), `fetchArticlePreview` may call an injected fallback. Core stays platform-free: the Worker supplies a chain (`platforms/cloudflare/src/previewFallbackChain.ts`). Workers AI (`previewFallback.ts`) calls `env.AI.toMarkdown`; Browser Run (`browserPreviewFallback.ts`) calls `env.BROWSER.quickAction("markdown", …)` only for `no_content` after AI fails. Both map the converted Markdown through `core/previewMarkdown.ts`, which re-checks every link and image with `normalizePreviewUrl`, strips YAML frontmatter and trailing JSON-LD, and drops PDF filename/page-marker headings. Browser Run waits for `networkidle2` with 8-second navigation/action and 9-second outer timeouts, rejects images/media/fonts and literal private-host requests, and validates the rendered page status and `meta.finalUrl`. Blocked, timeout, rate-limited, and empty-body failures never reach the fallback. `SIGNAL_AI_PREVIEW_FALLBACK=false` and `SIGNAL_BROWSER_PREVIEW_FALLBACK=false` disable each adapter.
- Hugging Face paper pages are focused to `<head>`+`<main>` before DOM parsing, and noise removal uses one combined selector instead of one traversal per tag. This preserves title/byline/date metadata and the paper/citation blocks while cutting parse work by roughly 20% locally on the pages that have hit the Workers Free CPU limit.
- Image blocks may include a `figcaption`-derived caption and intrinsic width/height to reserve layout space. Known avatar/profile-image hosts and paths, SVG wordmarks, and common badge hosts are dropped before the image cap so author-list and README chrome doesn't displace article figures. Table blocks carry a header flag and capped rows/cells. The response also includes byline, publication date, and an estimated reading time. For Hugging Face paper URLs the extractor starts at the Abstract section, then appends the paper's resource links and citing model, dataset, space, and collection lists while excluding community comment chrome; GitHub titles drop the site prefix. The preview and card `…` dialogs expose a stored Hacker News comments URL for HN items; other sources omit it.
- Code blocks carry an optional normalized language hint from `language-*`/`lang-*` classes, GitHub's `highlight-source-*` wrapper, Mermaid markup, or the Markdown fence info string. The parser reads `<pre>` children instead of treating the whole element as raw text, so nested `<code>` markup and entities do not leak into block text. The client renders code blocks with a language label, a **Copy** button, and horizontal scrolling for long lines.
- Mermaid diagrams are opt-in (`signal.mermaidEnabled`, off by default). The extractor recognizes `<pre lang="mermaid">` and `class="mermaid"` wrappers in addition to fenced Markdown. When enabled, the client lazily loads the self-hosted `web-static/static/mermaid.min.js` (Mermaid 11.17.2, MIT) and `web-static/static/purify.min.js` (DOMPurify 3.5.0, MPL-2.0/Apache-2.0) from `ASSETS` via `/static/mermaid.min.js?v=1` and `/static/purify.min.js?v=1`. It initializes Mermaid with `securityLevel: "strict"` and theme variables read from the active CSS theme, strips `%%{...}%%` directives and YAML config frontmatter from the diagram source so it cannot downgrade `securityLevel` or enable HTML labels, then sanitizes the generated SVG with DOMPurify — including its `foreignObject` labels — before importing only the sanitized `<svg>` node. Rendering starts when a diagram nears the viewport, re-runs on theme changes, and falls back to the source block if the renderer fails. Users who leave the setting off download none of the renderer.
- The client highlights the card matching the open preview and provides previous/next navigation over the currently rendered card list, skipping duplicate or unusable cards. When the last rendered card is previewed, Next remains enabled if another page exists and appends it before advancing. On mobile the open panel pins the body scroll position (and reapplies it after rotation), the glass header/footer auto-hide on scroll down and return on scroll up, and the `theme-color` tint switches to the panel surface while the panel covers the viewport. A left-edge rightward drag follows the finger and reveals the preserved feed position underneath; releasing past a distance/velocity threshold slides the panel away and closes it, while a shorter drag springs back. Vertical edge drags remain native scrolling and the gesture is inactive while the `…` dialog is open.
- The preview panel's related-reading strip calls `GET /api/related?url=…`. `core/personalize/related.ts` ranks stored embeddings by cosine similarity, excluding the item itself, rows sharing its URL, and its story-cluster members; it replaces the weakest pick with another source when the top picks all share one source, and drops candidates below a relevance threshold. The platform adapter loads only the newest `DEFAULT_RELATED_POOL_SIZE` (150) embedded rows, and missing embeddings or a thin pool simply leave the strip hidden. No Workers AI call is involved.
- Card host rows keep the optional bookmark toggle and a more-actions dialog trigger. The dialog exposes Share, the stored Hacker News comments URL when present, and Open source; choosing an action does not open the preview.
- Successful previews are edge-cached for 30 minutes (empty results for 5 minutes) via the Cache API; cache-miss requests are limited to 20 per minute per IP by the `PREVIEW_RATE_LIMITER` Rate Limiting binding. The browser-facing response is `private, no-store`, so the CDN cannot extend the client TTL.

See [RUNBOOK.md](RUNBOOK.md) for failure modes.

## Read-later archive

Saving a bookmark archives the article body, not just the link. The client PUTs the preview payload it already has open (or fetches `/api/preview` first) to `PUT /api/saved`; `core/saved.ts` re-validates every block against the same shapes the extractor emits (text/segments, code, image, table), drops unknown blocks and non-public link/image URLs, rejects an empty preview with `422`, and rejects a payload over `SIGNAL_SAVED_MAX_ARTICLE_BYTES` with `413`. Blocked, empty, and unsupported previews never carry blocks and are therefore never archived.

Rows are stored in `saved_articles` (`key_hash`, `url`, `item_key`, `title`, `source`, `blocks_json`, `archived_at`, `size_bytes`), keyed by the SHA-256 hash of the client's `X-Sync-Key` plus the article URL. The key is the only credential: an unknown key returns `404`/an empty list, and archived bodies are not rendered on any public route. The table has no relation to `items`, so the weekly prune cannot delete an archive.

Each write applies per-key caps (`SIGNAL_SAVED_MAX_ITEMS`, `SIGNAL_SAVED_MAX_BYTES`) in the same `DB.batch` as the upsert, D1's atomic unit. The eviction statement ranks rows by `archived_at DESC, url DESC` and keeps the newest prefix whose running byte total and row count stay within both caps; the first row over a cap is evicted with everything older, so eviction is deterministic and oldest-first, and the just-written URL is always kept even under a misconfigured tiny cap. The client removes the archive when its bookmark is removed (offline removals are queued in `localStorage` and retried); transient archive-save failures are likewise queued in `signal.pendingArchiveSaves` and retried on reconnect, with a Retry action on the failure toast. Opening a saved article reads `GET /api/saved?url=…` first, so it works offline from the service-worker cache; the `Saved` search also asks `GET /api/saved?q=…` so archived body text, not just the bookmark snapshot, is searchable, and a failed search says so instead of silently showing fewer matches. Reads/writes are `private, no-store` and rate-limited by the Cache API limiter. Failures log `saved_request_failed` (endpoint) and `saved_payload_corrupt` (unreadable stored row).

## MCP endpoint

`POST /mcp` exposes the stored feed to agents over MCP Streamable HTTP.
`core/mcp.ts` maps three read-only tools onto the same repository queries and
card JSON as `/api/items`:

- `search_items` — query, optional source filter, and limit over stored items
- `get_item` — one item by exact stored URL or by `<source> <external_id>` key
- `list_sources` — source keys, labels, item counts, and last refresh

The endpoint is stateless and dual-era: it serves the `2026-07-28` protocol
(per-request `_meta`, mandatory `server/discover`, `resultType` on results)
and the legacy `initialize` handshake for `2025-11-25` and earlier. It never
fetches an arbitrary URL: every tool answers from D1 rows, and an unknown URL
is a tool error. `platforms/cloudflare/src/mcp.ts` adds Origin validation
(DNS-rebinding protection), CORS, a 64 KB body cap, and the shared per-IP
rate limiter (60 requests per minute, namespace `mcp`). `GET` and `DELETE`
return `405`; `OPTIONS` answers CORS preflight. `core/llms.ts` generates
`GET /llms.txt`, which documents these endpoints and tools for agents.
