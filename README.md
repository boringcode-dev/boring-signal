<h1>
  <img alt="signal logo" src="web-static/favicon.svg" width="70" valign="middle">
  &nbsp;signal&thinsp;<img alt="" src="docs/assets/orange-dot.svg" width="8" height="8" valign="baseline" />
</h1>

<p>
  <strong>A tiny, fast, Cloudflare-native feed reader for engineering and research signals.</strong>
</p>

<p>
  <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
  <img src="https://img.shields.io/badge/Cloudflare-D1-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare D1" />
  <img src="https://img.shields.io/badge/Cron-Triggers-F38020?logo=cloudflare&logoColor=white" alt="Cron Triggers" />
  <img src="https://img.shields.io/badge/Node-24-339933?logo=node.js&logoColor=white" alt="Node 24" />
  <a href="https://github.com/boringcode-dev/boring-signal/actions/workflows/ci.yml"><img src="https://github.com/boringcode-dev/boring-signal/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT" />
</p>

![signal social card](web-static/og-image.png?v=4)

---

## Screenshot

![signal home screen](docs/assets/signal-home.png?v=5)

---

## Performance

`signal.` is server-rendered HTML with vanilla JS/CSS — no framework runtime, no client hydration, no bundler payload. That keeps it genuinely tiny and fast, not just "fast for a SPA."

The home page has no render-blocking asset requests: the stylesheet and pre-paint theme bootstrap are inlined into the HTML, and the response is edge-cached per URL for five minutes. The browser-facing copy is `private, no-store`; the five-minute cache lives in the Worker Cache API. Versioned static assets are served with immutable browser caching; see [`web-static/_headers`](web-static/_headers). SSR responses also carry a Content Security Policy (hash-locked inline script, nonce-based inline styles) plus `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy`; static assets carry the same baseline headers. The CSP ships report-only by default and enforces when `SIGNAL_CSP_REPORT_ONLY=false` — see [`docs/RUNBOOK.md`](docs/RUNBOOK.md#security-headers-content-security-policy-and-trusted-types).

Lighthouse against the production deployment (mobile, simulated throttling):

![Lighthouse report](docs/assets/lighthouse-report.png)

Reproduce locally:

```bash
npx lighthouse https://signal.boringcode.dev --view
```

---

## Features

- **Multi-source feed aggregation**
  - Hacker News
  - GitHub Trending
  - Hugging Face Trending Papers
- **Custom RSS/Atom feeds** — up to 20 per instance, managed in the companion [`boring-signal-admin`](https://github.com/boringcode-dev/boring-signal-admin) app; each feed appears here as a source filter with its site's favicon (fetched once, stored in D1, and served at `/feed-icons/<id>` with a long browser cache), refreshes on the hourly queue with `If-None-Match`/`If-Modified-Since` (a `304` leaves stored items untouched), and records its own `last_error` without affecting the built-ins
- **Feed categories** — interest groups over built-in and custom feeds, assigned in the companion admin; Settings → Sources filters the offered feeds by interest. Interests persist under `signal.feedInterests` and ride the optional sync blob
- **Persistent edge storage** with Cloudflare D1
- **Published feeds** in RSS 2.0 (`/feed.xml`), Atom (`/feed.atom`), and JSON Feed 1.1 (`/feed.json`), plus per-source variants under `/feed/<source>.xml|.atom|.json`; entries use stable permalink GUIDs, absolute URLs, `ETag`/`Last-Modified` seeded from the last successful refresh, edge caching, and optional WebSub hub advertisement
- **Server-rendered item permalinks** at `/item/:source/:externalId` with canonical URLs, Open Graph tags, and schema.org JSON-LD (`Article` or `DiscussionForumPosting`)
- **Incremental fetch model** that keeps older items in the database
- **Cross-source story clustering** groups the same story across Hacker News, GitHub, and Hugging Face: the `All` view shows one card with `Also on` source chips and a duplicate toggle, while explicit source views keep every item
- **Server-backed incremental loading**: first page loads 12 items, first-load bootstrap/filter/search/refresh show a toast-based loading state, and `View more` appends more items in place
- **Source-aware card summaries**
  - Hacker News cards show **points** and **comments**
  - GitHub cards show **stars** and **forks**; when Momentum is enabled in Settings they also show a **Δ24h/Δ7d badge** computed from stored refresh snapshots
  - GitHub repo titles are normalized to canonical `owner/repo` form from the repo URL path
  - Hugging Face cards show **upvotes**
  - published/fetched dates are formatted in the browser locale while preserving the stored UTC calendar date
- **Card host-row actions** for optional bookmarks and a more-actions dialog with Share, Hacker News comments, and Open original
- **Responsive, minimalist UI** with:
  - source filters
  - real source icons in filters, dialog rows, and card metadata
  - RSS-based app icon/favicon branding
  - seven themes — Auto (follows the device), Ink, Paper, Sepia, Terminal, Glacier, and Ember — with a visual swatch picker
  - inline expanding search
  - settings dialog for theme, density, and source visibility
  - iPhone landscape safe-area handling so content stays clear of the notch and Dynamic Island
  - compact icon-only Install/Update and For You controls when the preview is open in phone landscape
- **Configurable visible sources** stored in `localStorage`
  - choose which source buttons are shown
  - when 2+ sources are enabled, `All` stays visible and aggregates over the enabled set
  - when exactly 1 source is enabled, only that source button is shown
- **Keyboard-first navigation** with a roving tabindex on the card list: `/` focuses search, `j`/`k` move between cards, `o` opens, `s` saves, and `?` opens the in-app shortcut list. Single-key shortcuts can be disabled or remapped in Settings → Keyboard on devices with a keyboard (WCAG 2.1.4), and focus returns to the card when the preview closes.
- **Debounced client-side search UX** backed by the server API
- **Explicit empty states** for no-result source filters and searches
- **Connectivity indicator** that shows a no-wifi icon while offline and silently refreshes the current view when the browser reconnects
- **Scheduled refresh** every 1 hour on wall-clock boundaries
- **Manual refresh** from the header re-fetches the current feed view from backend stored items only; it does **not** re-fetch upstream sources
- **Persisted visited-link dimming** for feed card titles across reload/reopen using local storage
- **Optional article preview** (off by default, toggled in Settings) that opens a article view beside the feed on wide screens (and in phone landscape, where an expanded sidebar collapses to its icon rail for as long as the preview is open) or full-screen elsewhere on phones, with inline links/emphasis, image captions, tables, code blocks with language labels and one-tap copy, optional Mermaid diagram rendering, publication date/reading time, a related-reading strip ranked from stored embeddings, a Workers AI Markdown fallback for PDFs, Office documents, and HTML pages with no readable blocks, a Browser Run fallback for JavaScript-rendered pages, source-specific Hacker News comments, and an **Open original** button
- **AI article summaries** — the preview panel's **Summarize** button generates a one-line TL;DR plus bullets with Workers AI (`@cf/google/gemma-4-26b-a4b-it` with reasoning disabled, falling back to `@cf/meta/llama-3.2-3b-instruct`; the planned qwen3 primary was deprecated on 2026-11-20), stored in D1 for seven days so repeat clicks on the same article never reach the model; `SIGNAL_AI_SUMMARIZE=false` hides the button and disables `GET /api/summary`
- **Saved articles** with an optional per-card bookmark toggle, a `Saved` filter, and a preview-panel toggle; bookmark controls are disabled by default and can be enabled in Settings, with saved items stored locally under `signal.bookmarks`
- **Full-text read-later archive** — while Article preview is enabled, saving a bookmark stores the article's extracted preview blocks in D1, so the saved article opens with full text offline, survives the weekly prune, can be searched by body text, and hides the **Download for offline** action once archived; archives are scoped to the sync key (or an on-device archive key) and are never exposed publicly
- **Optional anonymous multi-device sync** — a random sync key generated in Settings keeps bookmarks, visited links, interests, and preferences aligned across the macOS app and phone PWA with no account; the key is sent only in a request header and only its hash is stored. Settings → Sync also exports/imports the same state as JSON
- **PWA-ready assets and offline caching** including manifest, service worker, touch icons, cached shell assets, cached `/api/items` responses for previously visited views, cached archived payloads for saved articles, a standalone launch veil, and skeleton loading states
- **Reconnect list refresh** re-fetches the current view from backend stored items only; it does **not** refresh upstream sources
- **Cloudflare-native deployment** with Workers, D1, Cron Triggers, and Workers Static Assets

---

## Desktop app

The same feed is available as a macOS menu-bar app:
[boring-signal-desktop](https://github.com/boringcode-dev/boring-signal-desktop).
It requires macOS 14+ on Apple Silicon and installs through the
[Homebrew tap](https://github.com/boringcode-dev/homebrew-tap):

```bash
brew tap boringcode-dev/tap
brew trust boringcode-dev/tap
brew install --cask boringcode-dev/tap/boring-signal-desktop
```

The desktop app loads this site live, so the feed and behavior stay in sync.
The feed header shows a dismissible banner introducing the app; a dismissal is
remembered in `localStorage` under `signal.desktopBannerDismissed`, and the
banner hides itself inside the desktop shell. Every site footer links to the
desktop repository.

---

## Why signal?

`signal.` is designed for people who want a small, understandable app instead of a large feed platform.

It optimizes for:

- simple operations
- low infrastructure overhead
- straightforward data ownership
- easy extension when adding more sources

---

## Tech stack

### Runtime

- TypeScript
- Cloudflare Workers
- Web Standard APIs
- `node-html-parser` (HTML), `fast-xml-parser` (RSS/Atom)

### Frontend

- Server-rendered HTML
- Vanilla JavaScript
- Plain CSS

### Storage

- Cloudflare D1

### Deployment

- Cloudflare Workers
- Cron Triggers
- Cloudflare Queues (refresh fan-out + dead-letter queue)
- Cloudflare Workflows (weekly prune, embedding backfill, digest)
- Workers Static Assets

---

## Architecture

At a high level:

1. source adapters fetch upstream content
2. items are upserted into D1 by `(source, external_id)`
3. the Worker reads stored items ordered by article date descending (the explicit GitHub view orders by last-seen)
4. the cron trigger publishes one Queue message per source every hour; the consumer runs each source in its own invocation, retries failures, and dead-letters repeated ones
5. once a cron run's sources have reported, a Workflow runs the weekly prune, embedding backfill, and daily-briefing digest

Key properties:

- old items are retained in the database
- fetch failures do not wipe existing data
- a failed source is retried without affecting the other sources; repeated failures land in the `boring-signal-refresh-dlq` dead-letter queue for 24 hours
- sources without a native article date fall back to the initial fetch time (`first_seen_at`) for ordering; the explicit GitHub view instead orders by `last_seen_at`, so repositories that re-enter Trending surface again
- later refreshes preserve the original `published_at`/`first_seen_at` values; only the explicit GitHub view substitutes the refreshed `last_seen_at` for ordering and display
- the weekly prune keeps the most recently seen GitHub items (matching the GitHub view) and the most recent published/first-seen items for the other sources
- source fetches send a descriptive User-Agent, honor `Retry-After` on 429s, and cap error details; GitHub 429s show a concise rate-limit message while cached items remain, and Hugging Face reads its daily-papers JSON API instead of scraping the trending HTML page

---

## Project structure

```text
core/                   platform-agnostic domain logic, source adapters,
                        refresh orchestration, SSR rendering
platforms/cloudflare/   Worker entrypoint, D1 repository, migrations
cloudflare.config.ts    Cloudflare bindings, triggers, vars, rate limits
wrangler.config.ts      Wrangler bundler dev/build settings
web-static/             CSS, JS, icons, manifest, service worker
docs/assets/            README screenshots and supporting images
```

---

## Getting started

### Prerequisites

- Node.js 24+
- npm
- a Cloudflare account for remote deployment

### Run locally

```bash
npm install
npm run db:migrate:local
npm run dev
```

Then open:

- `http://127.0.0.1:8788`

Editing `web-static/static/app.js`, `notifications.js`, `style.css`, or `theme-init.js` requires `npm run build:assets`; the content-hashed output and `web-static/static/manifest.json` are committed, and `npm run check:assets` fails if they drift.

### Run tests

```bash
npm run typecheck
npm test
```

### First-time Cloudflare setup

```bash
npm install
npx cf auth login
npx cf d1 create --name boring-signal
# copy the returned database ID into cloudflare.config.ts
npx cf queues create --queue-name boring-signal-refresh
npx cf queues create --queue-name boring-signal-refresh-dlq
npx cf workers secrets update REFRESH_SECRET --worker boring-signal
npm run db:migrate:remote
```

Both queues must exist before `cf deploy`; it validates them but does not create them.

### Deploy

```bash
npm run build:assets
npm run deploy
```

The release workflow runs `build:assets` itself; run it manually before a local deploy.

If you are reproducing this deployment in another Cloudflare account, bind the Worker to a custom domain in Cloudflare or use the generated `*.workers.dev` hostname.

---

## Configuration

Bindings configured in `cloudflare.config.ts` (with Wrangler bundler and dev-server settings in `wrangler.config.ts`):

- `DB` — D1 database binding
- `ASSETS` — Workers Static Assets binding for `web-static/`
- `SELF` — service binding back to the same Worker for the manual per-source refresh fan-out
- `REFRESH_QUEUE` — Queue producer for the hourly cron fan-out (the same Worker consumes it)
- `REFRESH_DLQ` — dead-letter queue for malformed or repeatedly failing refresh messages
- `MAINTENANCE_WORKFLOW` — Workflow binding for the weekly prune, embedding backfill, and digest
- `AI` — Workers AI binding for personalization, the daily digest, preview summaries, the embedding backfill, and the Markdown preview fallback
- `BROWSER` — Browser Run binding for the JavaScript-rendered preview fallback
- `PREVIEW_RATE_LIMITER` — Cloudflare Rate Limiting binding for preview cache misses (20 per 60s per IP)
- `PERSONALIZE_RATE_LIMITER` — Cloudflare Rate Limiting binding for personalization cache misses (10 per 60s per IP)
- `SUMMARY_RATE_LIMITER` — Cloudflare Rate Limiting binding for summary work that can spend AI/Browser Run quota (10 per 60s per IP; covers cold-edge preview fetches and generation, while fresh D1 summaries bypass it)

Runtime configuration:

| Variable                                |                                Default | Description                                                                                                                                                                                                            |
| --------------------------------------- | -------------------------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SIGNAL_ITEMS_PER_SOURCE`               |                                   `20` | Per-source item count used in source dashboard/health contexts                                                                                                                                                         |
| `SIGNAL_USER_AGENT`                     |                           `signal/0.1` | Outbound fetch user agent                                                                                                                                                                                              |
| `SIGNAL_AI_PREVIEW_FALLBACK`            |                                 `true` | Workers AI Markdown fallback for PDFs/Office documents and empty previews; `false` disables it                                                                                                                         |
| `SIGNAL_BROWSER_PREVIEW_FALLBACK`       |                                 `true` | Browser Run fallback for JavaScript-rendered HTML previews; `false` disables it                                                                                                                                        |
| `SIGNAL_AI_DIGEST`                      |                                 `true` | Workers AI daily briefing: one batched call per 12-hour window, surfaced by the header notifications dropdown, `GET /api/notifications`, and the `/notifications` page; `false` disables generation and those surfaces |
| `SIGNAL_AI_SUMMARIZE`                   |                                 `true` | Preview panel one-click AI summary: one Workers AI call per article per seven days, stored in D1; `false` makes `GET /api/summary` return `404` and hides the button                                                   |
| `SIGNAL_CSP_REPORT_ONLY`                |                                 `true` | Serves the Content Security Policy report-only; `false` enforces it (see `docs/RUNBOOK.md`)                                                                                                                            |
| `SIGNAL_TRUSTED_TYPES_REPORT_ONLY`      |                                 `true` | Adds the Trusted Types report-only policy while vendored Mermaid still uses string `innerHTML`                                                                                                                         |
| `SIGNAL_WEBSUB_HUB`                     |                                _unset_ | https WebSub hub advertised in every published feed and pinged best-effort after a successful refresh; unset disables advertising and pings                                                                            |
| `SIGNAL_PUBLIC_URL`                     |                                _unset_ | Public origin used to build WebSub ping topic URLs (e.g. `https://signal.boringcode.dev`); required when `SIGNAL_WEBSUB_HUB` is set                                                                                    |
| `SIGNAL_MAX_STALENESS_HOURS`            | `hackernews=2,github=2,huggingface=26` | Freshness SLO per source (hours) used by `/status` and the feed's stale filter badges; comma-separated `source=hours` overrides                                                                                        |
| `SIGNAL_HEALTH_FAILURE_ALERT_THRESHOLD` |                                    `3` | Consecutive failed refreshes after which a health transition also logs a `source_health_alert` event                                                                                                                   |
| `SIGNAL_SAVED_MAX_ARTICLE_BYTES`        |                               `131072` | Largest archived article payload JSON (128 KiB); larger previews are rejected, not truncated                                                                                                                           |
| `SIGNAL_SAVED_MAX_ITEMS`                |                                  `200` | Archived articles kept per sync key; the oldest archives are evicted on write                                                                                                                                          |
| `SIGNAL_SAVED_MAX_BYTES`                |                             `16777216` | Total archived bytes kept per sync key (16 MiB); the oldest archives are evicted on write                                                                                                                              |
| `REFRESH_SECRET`                        |                      _required secret_ | Shared secret for internal per-source refresh fan-out routes                                                                                                                                                           |

---

## Scheduling

The scheduler runs through a **Cloudflare Cron Trigger**.

Behavior:

- runs hourly via `0 * * * *`
- does **not** perform an immediate refresh just because a deploy completed
- publishes one Queue message per source — the three built-ins plus every enabled user feed; the consumer runs each source in its own invocation (`max_batch_size = 1`) to stay within free-tier CPU budgets
- retries a failed source without affecting the others and dead-letters it after 3 deliveries
- once a run's sources have settled, starts the maintenance Workflow: prune (Sunday 16:00 UTC only), embedding backfill, then digest generation (built-in sources only)

On-demand refresh is available through:

- the header refresh button for re-fetching the current backend-stored feed view
- `POST /api/refresh` for triggering an immediate upstream source refresh across all sources, user feeds included; it stays synchronous and returns per-source outcomes

---

## API

### `GET /healthz`

Returns service health and per-source refresh status for the built-in sources. The `/healthz` JSON keeps that fixed built-in shape; user feeds appear on the `/status` dashboard, and MCP `list_sources` (below) lists every configured source, `feed:<id>` included, with item counts and last success.

### `GET /status`

Server-rendered source health dashboard, linked from Settings → Sources. It covers the built-in sources and every enabled user feed (labeled with the feed's title and site favicon; feeds use the default 2-hour SLO). For each source it shows the derived state (`ok`/`degraded`/`stalled`), last successful refresh, freshness SLO and how far past it the source is, last attempt, consecutive failed refreshes, and the classified last error (`rate_limited`, `http_error`, `parse_error`, `unreachable`). Hacker News and GitHub have a 2-hour freshness SLO; Hugging Face daily papers have 26 hours. A source that is quiet but fresh stays `ok`; a failed or zero-item refresh is never shown as healthy. The feed's source-filter buttons also show a stale badge for sources past their SLO. `/healthz` keeps its JSON shape.

### `GET /api/items`

Returns feed items for incremental loading.

Query params:

- `source` — optional source filter (`hackernews`, `github`, `huggingface`, or a user feed key such as `feed:12`)
- `sources` — optional comma-separated aggregate source set used when the client wants the `All` view scoped to enabled sources (for example `hackernews,github,feed:12`)
- `q` — optional case-insensitive search query across title, summary, author, URL host/path, and (in the default lexical mode) stored metadata
- `sort` — `date` (default) or `momentum`; momentum ranks by GitHub `star_velocity` and Hacker News `points_velocity` from stored snapshot deltas, falling back to date order for items without velocity. It orders the plain feed and the lexical/LIKE search; fused hybrid and semantic rankings use relevance order
- `mode` — optional search ranking for `q`: `hybrid` (FTS5 BM25 + embedding similarity fused with a small recency prior), `semantic` (embedding similarity only), or `lexical` (default: the LIKE scan). A hybrid/semantic request that cannot use the AI or FTS path serves the best available ranking and reports it in `ranking`
- `limit` — page size
- `offset` — pagination offset

### `GET /feed.xml`, `GET /feed.atom`, `GET /feed.json`

The stored feed published as RSS 2.0, Atom (RFC 4287), and JSON Feed 1.1. Per-source variants are `/feed/hackernews.xml`, `/feed/github.json`, and the `.atom` equivalents (source keys: `hackernews`, `github`, `huggingface`, plus `feed:<id>` for user feeds, e.g. `/feed/feed:12.xml`). Every entry's GUID is its stable permalink at `/item/<source>/<external_id>`, and item links point at the original absolute URL.

Responses carry `ETag`/`Last-Modified` seeded from the scope's `sync_state.last_success_at` and answer `If-None-Match`/`If-Modified-Since` with `304`. The Cache API copy is keyed on the same refresh stamp, so a successful refresh invalidates it without a manual purge. Set `SIGNAL_WEBSUB_HUB` and `SIGNAL_PUBLIC_URL` to advertise a WebSub hub in the feeds and ping it after successful refreshes; when unset, nothing is advertised or pinged.

### `GET /item/:source/:externalId`

Server-rendered permalink for one stored item: canonical URL, Open Graph tags, and schema.org JSON-LD (`DiscussionForumPosting` for Hacker News, `Article` for GitHub and Hugging Face). Unknown or pruned items return `404`; the route never fetches the external URL.

### `GET /api/preview`

Returns a article view for a stored feed item: rich text segments, image blocks with captions, table blocks, and publication/reading-time metadata.

- `url` — required; must exactly match the URL of an item currently stored in D1
- `cached` (optional) — `cached=1` returns only an edge-cached preview and never fetches upstream, generates, consumes the limiter, or writes the cache; a miss returns `404` with `reason: "not_cached"`. Companion apps on other entrypoints use this probe because they cannot read this Worker's Cache API entries.

The Worker fetches the article with a 10-second timeout and a 400 KB HTML cap, rejects non-public hosts, and never returns upstream markup. When the built-in extractor finds no readable blocks or the response is a document (PDF/Office), the Worker can convert it through Workers AI's Markdown conversion with a 5 MB cap; if an HTML page still has no readable content, it can render the page through Browser Run. Set `SIGNAL_AI_PREVIEW_FALLBACK=false` or `SIGNAL_BROWSER_PREVIEW_FALLBACK=false` to disable either fallback. Inline targets and images are restricted to validated public http(s) URLs. Responses are edge-cached for 30 minutes (empty `no_content` results for 5 minutes); cache-miss previews are limited to 20 per minute per IP, while cached previews are unrestricted. The client retries a transient `503` once. Returns `404` for unknown URLs and `502` when the upstream page cannot be previewed.

### `GET /api/summary`

Generates or returns a one-line TL;DR plus bullets for an article already stored in the feed.

- `url` — required; must exactly match the URL of an item currently stored in D1 (same guard as `/api/preview`)
- `cached` (optional) — `cached=1` returns only a fresh stored summary and never reads the preview cache, fetches upstream, consumes the limiter, or generates; a miss returns `404` with `reason: "not_cached"`. The preview panel uses this probe when it opens.

A fresh row in `item_summaries` (younger than seven days) is returned before any preview work. Otherwise the handler reuses the `/api/preview` edge-cache entry for the article text, so an already-open preview costs no upstream fetch; the endpoint never accepts article text from the client. A cold-edge preview fetch (which can run the same AI Markdown/Browser Run fallback chain) and generation each consume the 10-per-minute-per-IP limiter, but one request consumes at most one token. A stale row is regenerated in place. Generation uses `@cf/google/gemma-4-26b-a4b-it` with reasoning disabled, falling back to `@cf/meta/llama-3.2-3b-instruct`; the planned qwen3 primary returned error 5028 on verification (deprecated 2026-11-20). Returns `404` for unknown URLs, `422` when the article is not previewable or has no readable text, `429` with `Retry-After: 60` when the limiter blocks a cold-edge fetch or generation, `502` when both models fail, and `503` with `Retry-After: 3600` when the daily Workers AI budget is exhausted (no row is written, so the next click retries).

The response is `{ url, blocks, model, generated_at }`; `blocks` uses the same `PreviewBlock` shape as `/api/preview`, so the client renders it with the existing block renderer. Responses are `Cache-Control: no-store` — D1 is the cache.

### `GET /api/saved`, `PUT /api/saved`, `DELETE /api/saved`

Full-text read-later archive. All three methods require the client's `X-Sync-Key` header (the same anonymous key used by `/api/state`); D1 stores only its SHA-256 hash, and rows are scoped to that hash, so archived article bodies are personal and are never rendered on a public route.

- `PUT` with a JSON body `{ url, title, site_name, byline, published_at, reading_minutes, blocks }` stores the validated preview payload for `url`. `url` must exactly match an item currently stored in D1 (the same guard as `/api/preview`). Empty, blocked, or unsupported previews carry no blocks and are rejected with `422`; a payload above `SIGNAL_SAVED_MAX_ARTICLE_BYTES` is rejected with `413`. Invalid block shapes and non-public link/image URLs are dropped by `core/saved.ts` before storage.
- `GET ?url=…` returns one archived payload in the same shape as `/api/preview` (plus `archived_at`/`size_bytes`), or `404` when this key has no archive for it.
- `GET ?q=…` lists this key's archived articles newest first, searching titles and archived block text; without `q` it lists the whole archive. The response also reports `count`, `total_bytes`, and the configured caps.
- `DELETE ?url=…` removes one archive and returns `{ ok, removed }`; it is idempotent. The client deletes the archive when its bookmark is removed.

Archives live in the `saved_articles` table, which has no relation to `items`: the weekly prune never deletes them. Each key keeps at most `SIGNAL_SAVED_MAX_ITEMS` articles and `SIGNAL_SAVED_MAX_BYTES` total, with the oldest archives evicted first when a write exceeds either cap; the upsert and eviction run in one atomic D1 batch. Responses are `private, no-store`; archive reads/writes use the Cache API rate limiter (60 reads / 30 writes per minute per IP).

### `GET /api/related`

Returns up to three related stored articles for the article view's related-reading strip.

- `url` — required; must exactly match the URL of an item currently stored in D1 (same guard as `/api/preview`)

Ranking is a cosine query over the embedding each item already has from ingestion time, so the endpoint makes no Workers AI call. The item itself and its story-cluster members are excluded, candidates below a similarity threshold are dropped, and the result prefers at least two sources when possible. Responses are edge-cached per item URL until the next source refresh (empty results for five minutes), so embeddings are re-read only on a cache miss. A small or unembedded pool returns an empty `items` array and the client hides the strip. Returns `404` for unknown or pruned URLs.

### `POST /api/personalize`

Returns a `For You` ranking for an interests string. Cache-miss requests are limited to 10 per minute per IP; cached rankings are unrestricted.

### `POST /api/refresh`

Triggers an immediate upstream refresh across all sources, including enabled user feeds, and returns per-source outcomes. It fans out through the `SELF` binding and takes each source's refresh lock, so it cannot race the hourly Queue consumer; a source that is already refreshing returns `ok: false` with `refresh already in progress`.

### `GET /feed-icons/:id`

Serves a user feed's site icon. The first request per feed fetches the site's conventional favicon paths in order (`/favicon.ico`, then `/favicon.png`) server-side (same public-http(s) policy and 5-second timeout per attempt as feed fetching); when neither exists, it reads the site's home page and follows the raster icons that page declares in `<link rel="icon">`. The bytes are stored in D1 and served with `Cache-Control: public, max-age=2592000, immutable`; later requests come from the browser cache, then Cloudflare's edge cache, then D1. Raster formats only — an SVG or non-image response falls back to the bundled RSS glyph with a one-hour cache so a later upstream fix is picked up.

### `GET /llms.txt`

A plain-text index of the public API for agents: endpoints, parameters, response shapes, MCP tools, and rate limits.

### `GET /robots.txt`

Crawl hints served by the Worker: allow all crawlers and point them at the `Sitemap:` for the origin the request arrived on, so previews and local dev document themselves.

### `GET /sitemap.xml`

Sitemap listing the home page and up to 2,000 item permalinks in feed recency order. Only stored rows are listed — item permalinks are pruned weekly, so every URL in the sitemap still returns `200` when crawled. Edge-cached for an hour and keyed on `APP_VERSION`.

### `POST /mcp`

Read-only [Model Context Protocol](https://modelcontextprotocol.io) endpoint over Streamable HTTP (stateless; `GET` and `DELETE` return `405`). Tools:

- `search_items` — search stored items by query and optional source
- `get_item` — look up one stored item by URL or `item_key`
- `list_sources` — list sources with item counts and last refresh

Tools serve only items already stored in D1 — no tool fetches an arbitrary URL — and reuse the `/api/items` item shape. The endpoint speaks MCP `2026-07-28` (per-request metadata) and the `initialize` handshake for `2025-11-25` and earlier, and is limited to 60 requests per minute per IP. Connect with:

```bash
claude mcp add --transport http signal https://signal.boringcode.dev/mcp
```

### `POST /internal/refresh/:source`

Internal fan-out route used by the manual refresh path. It requires the `X-Refresh-Secret` header, takes the per-source refresh lock, and is not intended for external callers. Built-in keys are used as-is; a user feed is addressed as `/internal/refresh/feed/:id` (or with its raw `feed:<id>` key).

---

## Data model

The service stores a cumulative feed history.

Each fetch:

- upserts items by `(source, external_id)`
- updates refresh state in `sync_state`, including the classified failure kind, consecutive failure count, and last derived health state
- preserves older items already in the database

User feeds live in a separate `feeds` table (migration `0011_issue39_feeds.sql`):
`id`, `url` (unique), `title`, `site_url`, `etag`, `last_modified`, `enabled`,
`last_fetched_at`, `last_error`. A successful conditional refresh (`304`) or a
valid feed with zero entries advances `last_fetched_at` and leaves the stored
items untouched; a failure stores `last_error` and keeps the previous
validators. Removing a feed deletes that source's items, sync state, and
refresh lock in one batch, under the source's refresh lock. Feed rows are
configuration written by the companion admin app; built-in health surfaces
(`/healthz`, `/status`, digests) stay scoped to the three built-in sources, and
MCP `list_sources` lists every configured source.

The UI/API render items from the full stored set, ordered by article date descending by default. `GET /api/items?sort=momentum` ranks by star/point velocity from stored snapshot deltas and uses the date order as its tiebreak; the home feed opts into that order only after **Settings → Reading → Sort by momentum** is enabled (off by default). The setting also gates the GitHub Δ24h/Δ7d badges, is stored under `signal.momentumSortEnabled`, and travels with the synced preferences and JSON export/import.

Read-later archives live in a separate `saved_articles` table (`key_hash`, `url`, `item_key`, `title`, `source`, `blocks_json`, `archived_at`, `size_bytes`). It has no relation to `items`, so the weekly prune never deletes a saved article. `blocks_json` holds the validated preview payload (`core/saved.ts`); `size_bytes` drives the per-key caps and oldest-first eviction.

Preview summaries live in `item_summaries` (`url` primary key, `summary_markdown`, `model`, `created_at`; migration `0022_create_item_summaries.sql`). A row younger than seven days is served from D1; an older row is regenerated and updated in place. There is no prune step — rows are roughly 1 KB and the table is keyed by the article URL, so at most one row exists per article.

Presentation-layer note:

- the source adapters persist raw metadata into `metadata_json`
- the card-building layer turns that metadata into user-visible summary lines
- current rendered metrics are:
  - Hacker News: points and comments
  - GitHub: stars, forks, and (when Momentum is enabled) Δ24h/Δ7d
  - Hugging Face Papers: upvotes
- source icons are not embedded in the brief text itself
- the current card layout renders the real source icon inline before the host/domain line

---

## UI behavior

### Search

- the search control expands inline in the header
- clicking the search icon focuses the input
- the input renders at `16px` to avoid common iOS Safari auto-zoom behavior
- typing is debounced and only triggers the search API once the query reaches at least 2 characters
- search requests ask for `mode=hybrid`: FTS5 BM25 and embedding similarity are fused with a small recency prior, and the server falls back to the LIKE scan when the AI or FTS path is unavailable
- closing the search control clears the query and resets the feed only when an active query exists
- closing an empty visible search box just hides the control and does not refetch `/api/items`
- the browser's native `type="search"` clear button is suppressed so the app's search toggle/close control is the only clear affordance

### Loading and empty states

- first-load bootstrap queries, source filter changes, searches, `View more`, and header refresh use skeleton cards instead of a loading toast
- skeletons appear after a short delay (150 ms when a feed is already on screen, immediately when the grid is empty) so fast responses do not flash a placeholder; replace loads swap the current grid for skeleton cards, while `View more` appends three skeleton rows
- the grid exposes `aria-busy` while loading, skeleton cards are `aria-hidden`, and a visually hidden live region announces the loading message
- completed loads crossfade into the new cards using the View Transitions API where available and a Web Animations fade as the fallback; a failed request restores the previous cards
- `prefers-reduced-motion: reduce` disables shimmer and transition animations while keeping the state changes
- source-filter and search requests that return zero items replace the list with an empty-state message instead of leaving stale cards on screen
- `View more` disables itself while an append request is in flight and hides itself when the current result set has no further page

### Offline and connectivity

- installed PWAs show a theme-matched launch veil instead of a blank frame while the shell starts; it fades out after the first content frame and is never displayed in a regular browser tab
- the app shell, previously fetched `GET /api/items` views, and archived `GET /api/saved` payloads for saved articles are cached by the service worker for offline reuse
- this offline/PWA behavior requires a secure-context origin where service workers are available (for example `localhost` or HTTPS)
- when the browser goes offline, a no-wifi indicator appears in the header action row instead of showing connectivity toasts
- if an offline view has no cached `/api/items` response yet, the list is replaced with `Offline and no cached items are available for this view yet.`
- when the browser comes back online, the no-wifi indicator disappears and the current view is re-fetched silently from `/api/items`
- reconnect refreshes backend-stored items only; it does not trigger upstream source refetches

### Settings dialog

- the configure button opens a `Settings` dialog
- settings are grouped into tabs:
  - `Appearance` — Theme, UI density, and layout
  - `Reading` — Article preview (including Mermaid diagrams), feed sorting (momentum), bookmarks, and AI personalization
  - `Sources` — visible built-in and custom sources, plus the link to the source status page
- custom feeds are managed in the companion [`boring-signal-admin`](https://github.com/boringcode-dev/boring-signal-admin) app; a feed added there appears here as a source filter, hidden until it is enabled in Settings → Sources
- tabs support click, arrow keys, Home, and End; validation jumps to `Sources` or `Reading` when that tab needs attention
- themes are shown as a 2-column swatch grid; density and layout options sit below in 2-column rows
- the selected theme is applied when the dialog is saved, and the settings form scrolls internally on short screens
- clicking the dialog backdrop closes it
- background page scrolling is locked while the dialog is open
- momentum sorting is off by default and stored in `localStorage` under `signal.momentumSortEnabled`; it is included in multi-device sync and JSON export/import, and enabling it re-fetches the feed with `sort=momentum` and reveals the GitHub Δ24h/Δ7d badges
- selected sources are stored in `localStorage` under `signal.sources`; a fresh browser starts with the built-in feeds selected, and custom feeds stay hidden until enabled in Settings → Sources
- selected density is stored in `localStorage` under `signal.uiDensity`
- selected layout is stored in `localStorage` under `signal.uiLayout`; `top` (default) keeps the header across the top, while `sidebar` moves navigation into a full-height left column on desktop and tablet landscape screens (901px and wider, landscape orientation) with a Search row above For You that opens the search box, labeled feed rows, the header actions behind a `…` menu (download/install, notifications, refresh, settings — notifications opens the notifications page, and the `…` toggle shows a light dot when an install, a new version, or an unseen notification is waiting), and the page footer at the bottom. The feed, notifications, status, and item pages all render the same sidebar, so navigation and actions persist across pages (subpages drop the back pill in this layout), and a header toggle collapses the column to an icon rail (the per-device state lives in `localStorage` under `signal.sidebarCollapsed`), and the layout preference is included in multi-device sync and JSON export/import. Phones and portrait screens always use the top bar. In phone landscape and narrow landscape windows the preview keeps the feed column visible beside it; opening an article collapses an expanded sidebar to its icon rail and closing the preview restores it, without writing the temporary state to `signal.sidebarCollapsed`
- selected theme is stored in `localStorage` under `signal.theme`; valid values are `system` (default), `dark`, `light`, `sepia`, `terminal`, `glacier`, and `ember`
- `system` resolves to the device's current light/dark preference and follows changes live; existing `dark`/`light` preferences keep working
- an inline pre-paint theme init script applies the stored preference before first paint, avoiding a light/dark flash (the script is read from `web-static/static/theme-init.js` and inlined with the stylesheet)
- article preview is off by default and stored in `localStorage` under `signal.articlePreviewEnabled`
- Mermaid diagram rendering is off by default and stored in `localStorage` under `signal.mermaidEnabled`; the option sits under Article preview and is disabled while preview is off. Enabling it lazy-loads the self-hosted Mermaid renderer (about 1 MB compressed) the first time a diagram appears in a preview
- bookmark controls are off by default and stored in `localStorage` under `signal.bookmarksEnabled`; enabling them shows the bookmark controls and Saved filter, and disabling them hides those controls without deleting saved items
- source-specific filters render as **real icon-only buttons**
- when the filter bar overflows, the chips that fit stay inline and the rest move into an ellipsis dropdown instead of scrolling horizontally; the active filter and the first chip always stay visible
- `For You` shows a sparkle icon with its label; it collapses to the icon when the bar overflows, and in phone landscape while preview is open
- the source dialog renders **real source icons** before each source name
- density options are:
  - `Comfortable` (default)
  - `Compact`
- if **2 or more** sources are enabled, the filter bar shows:
  - `All`
  - each enabled source
- if **exactly 1** source is enabled, the filter bar shows only that source
- the `All` view aggregates only over the enabled source set, not over disabled sources

### Article preview

- when enabled in Settings, clicking any card (including its title) loads a article view in a right-hand panel instead of opening a new tab
- opening the preview immediately shows the preview skeleton, starting with a title placeholder; the provisional card title is not shown, and the fetched title/content fade in. A failed request clears the skeleton, restores the card title, and shows a readable error message
- transient upstream `429`/`5xx` responses are retried once with jitter; blocked sources, timeouts, unsupported formats, and failed fetches get specific messages
- the visible loading message is visually hidden while the skeleton is shown; the panel remains `aria-busy` and a live region announces the loading state
- `Cmd`/`Ctrl`/`Shift`-clicking a title still opens the article in a new tab
- the panel shows the extracted title, byline, publication date/reading time, rich text with validated inline links/emphasis/inline code, image blocks with captions and intrinsic dimensions, and semantic tables; images load directly from the source with lazy loading and no referrer; `Open original` opens the publisher page
- consecutive list items render as one list and prose uses the full preview width; figures are capped in height so a single image cannot dominate the panel
- code blocks keep the page's language hint (for example `ts` or `bash`) in a small header with a **Copy** button, and long lines scroll horizontally instead of wrapping
- the header's **Summarize** button fetches `GET /api/summary?url=…` and renders a one-line TL;DR plus bullets in a summary card above the article; opening a preview automatically shows a fresh cached summary (cache-only, no generation), the card's arrow collapses or expands its content, and loading shows a skeleton. The button offers **Retry summary** after a `429`/`5xx` and hides itself when the article has no readable text or the feature is disabled. Summaries are cached server-side for seven days, so re-clicking returns instantly
- when Mermaid rendering is enabled, Mermaid code blocks render as diagrams with a **Source** toggle and **Copy** button; the renderer is self-hosted, loaded on first use, follows the active theme, and falls back to the source text if a diagram cannot be rendered
- previews are source-aware: GitHub README previews drop the `GitHub - ` title prefix and decorative SVG/badge images, while Hugging Face paper previews render the abstract, authors, arXiv/PDF/project/GitHub links, and citing model, dataset, space, and collection lists instead of community comment chrome
- Hacker News items also show a **Comments** action inside the preview and card `…` dialogs; other sources omit it
- each card’s `…` dialog includes an **Open original** action that opens the article directly without opening the preview
- **Share** uses the device/browser share sheet when available and falls back to copying the article link; it is available in both the card and preview `…` dialogs
- external links inside the preview open in a new tab with `noopener noreferrer` and no referrer
- the article currently being previewed is highlighted in the feed; the preview header shows the card’s stats/date metadata without repeating the title
- previous/next buttons at the bottom of the panel move through the currently rendered feed or Saved list; when the last rendered card is previewed, Next stays enabled if more pages exist and loads the next page before advancing
- a related-reading strip at the bottom of the preview content lists up to three stored articles ranked by embedding similarity (`GET /api/related`, no Workers AI call); it excludes the current article and its story-cluster duplicates, prefers at least two sources, opens an article in the panel on a plain click (modified clicks open a new tab), and stays hidden when embeddings are missing or the candidate pool is too small
- previews are fetched by the Worker via `GET /api/preview?url=…`; only URLs already stored as feed items are accepted, and upstream HTML is never injected into the page
- successful previews are edge-cached for 30 minutes via the Cache API and browser-facing responses are `private, no-store`; cache-miss previews pass the Cloudflare Rate Limiting binding (20 per minute per IP)
- on screens wider than 900px the preview panel is an aside fixed on the right at about 65% of the width and 0.8rem top/bottom insets, with the bookmark, `…`, and Close controls in its header; the page keeps its normal scroll behavior
- at 900px or narrower the borderless panel covers the full viewport and the footer places the bookmark, `…`, and Close after Previous/Next (in both portrait and landscape). Above 900px the aside header holds the bookmark, `…`, and Close. The `…` button opens a settings-style dialog headed by the article title with its source icon/host and a close button, with the actions stacked as full-width rows over the standard backdrop (dismiss with the close button, backdrop, Escape, or by choosing an action). Content respects left/right safe-area insets in iPhone landscape; while the panel covers the viewport the `theme-color` tint matches the panel surface so the status-bar strip blends with it
- on phones, the glass preview header and footer slide away while scrolling down and return when scrolling up; the desktop aside keeps its chrome visible
- on phones, dragging right from the left screen edge drags the fullscreen preview with the finger and reveals the feed underneath; releasing past about 30% of the width (or a quick flick) closes the preview and returns to the same feed position, while a shorter drag springs back. Vertical drags from the edge still scroll the article, the gesture is ignored while the `…` dialog is open, and rotating cancels it. In a regular Safari tab the system edge-back gesture may take precedence; the app gesture is reliable in the installed PWA
- preview is available on every device; phones open the article view full-screen, and the Reading option is always shown in Settings

### Bookmarks

- bookmark controls are off by default and can be enabled in Settings
- when enabled, every feed card has a bookmark toggle at the right of its host row; clicking it does not open the article
- when enabled, the preview panel header (aside layout) or footer (fullscreen layout) has the same toggle for the article currently open
- when enabled, a `Saved` filter at the end of the filter bar shows saved articles and their count; search matches the local display snapshot and, when online, the full text of the archived articles
- while Article preview is enabled, saving a bookmark also archives the article's extracted preview blocks; when the preview panel is already open for that article, the blocks already fetched are reused instead of fetching the article again
- an archive that fails transiently (offline, rate-limited, or a 5xx) is queued under `signal.pendingArchiveSaves` and retried on reconnect or the next launch; the failure toast offers **Retry**, and permanent failures (blocked/empty/unsupported articles) say the article can't be archived instead of failing silently
- opening a saved article reads its archive before the live preview, so it shows full text while offline; the service worker caches those archived payloads. Both `…` dialogs offer **Download for offline** only while a saved article has no archive, and archiving requires Article preview to be enabled because it creates the archives
- removing a bookmark removes its server-side archive and only that article's cached payload (queued locally and retried if the removal happens offline)
- bookmarks store a display snapshot (title, source, brief, host) in `localStorage` under `signal.bookmarks`, so they survive source pruning and offline use without a server API; the archived body lives in D1, scoped to the sync key or an on-device archive key
- the list is capped at 500 entries; removing a bookmark updates the count and, while the Saved view is active, removes the card immediately
- disabling bookmarks hides the card and preview toggles plus the Saved filter, leaves the Saved view if it was active, and keeps saved items in `localStorage` for when the feature is re-enabled
- the per-card toggle is available on every device; the preview panel also exposes it while reading
- the bookmark toggle sits beside the card’s more-actions button; the preview panel header also exposes it while reading

---

## Roadmap

Potential next improvements:

- more sources (blogs, changelogs, newsletters, papers)
- server-side pagination
- source weighting and ranking controls
- more source-specific parsing fixtures
- export/import support

---

## Contributing

Contributions are welcome.

A good contribution flow:

1. fork the repository
2. create a branch
3. make changes
4. run verification locally
5. open a pull request

Example local verification:

```bash
npm run typecheck
npm test
npm run db:migrate:local
```

## CI/CD

- CI runs on pull requests and `main` pushes.
- CI checks type safety, unit tests, and a local D1 migration smoke run.
- Pull requests get a Cloudflare version preview commented on the PR.
- Non-`main` branch pushes get an automatic per-branch preview alias in the Actions run summary; branches with an open PR defer to the PR preview.
- Deploy runs on `main` pushes and manual dispatch.
- Deploy validates Cloudflare credentials, re-runs verification, applies remote D1 migrations, and deploys the Worker.

---

## Security

For security concerns, please email [hi@boringcode.dev](mailto:hi@boringcode.dev) instead of using the issue tracker. See [SECURITY.md](SECURITY.md) for more details.

---

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

---

## Repository hygiene

Generated runtime artifacts are intentionally ignored:

```gitignore
node_modules/
.wrangler/
.cloudflare/
.dev.vars
.envrc
*.log
```

This keeps the repository focused on source code, static assets, and documentation.
