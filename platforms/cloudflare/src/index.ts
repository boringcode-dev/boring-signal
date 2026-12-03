// Worker entrypoint. Route surface mirrors internal/web/web.go exactly.
// Static assets (/static/*, /favicon.svg, /site.webmanifest, ...) are
// served by the [assets] binding before any request reaches fetch() below
// — see wrangler.toml and docs/RUNBOOK.md.

import type { FeedSort, RefreshOutcome } from "../../../core/domain.ts";
import {
  buildCards,
  buildErrors,
  cardsToJson,
  feedItems,
  healthPayload,
  hostLabel,
  searchFeedItems,
} from "../../../core/service.ts";
import type { SearchMode } from "../../../core/search.ts";
import { build, type Source } from "../../../core/sources/index.ts";
import { RssSource } from "../../../core/sources/rss.ts";
import type { FeedRecord } from "../../../core/domain.ts";
import {
  discoverFeedLinks,
  feedSiteUrlFromUrl,
  feedTitleFromUrl,
  fetchFeedUrl,
  looksLikeFeedDocument,
  MAX_DISCOVERY_BYTES,
  MAX_FEEDS_PER_INSTANCE,
  MAX_OPML_BYTES,
  normalizeFeedTitle,
  normalizeFeedUrl,
  parseOpmlFeeds,
  type FeedFetchOutcome,
} from "../../../core/feeds.ts";
import { readLimitedText } from "../../../core/sources/util.ts";
import {
  renderIndexPage,
  renderNotificationEntries,
  renderNotificationsPage,
  type BriefingEntryData,
} from "../../../core/render.ts";
import { resolveDigestHistory } from "../../../core/digest.ts";
import {
  fetchArticlePreview,
  normalizePreviewUrl,
  PreviewUnavailableError,
} from "../../../core/preview.ts";
import { collapseClusterItems } from "../../../core/personalize/cluster.ts";
import {
  DEFAULT_RELATED_LIMIT,
  DEFAULT_RELATED_POOL_SIZE,
  relatedItems,
} from "../../../core/personalize/related.ts";
import {
  MAX_INTERESTS_LENGTH,
  itemKey,
  mergeRankedKeysOrder,
  mergeRankedOrder,
} from "../../../core/personalize/rank.ts";
import {
  rankBySimilarity,
  selectCandidates,
} from "../../../core/personalize/similarity.ts";
import { paginate } from "../../../core/sources/listInMemory.ts";
import {
  MAX_SYNC_BLOB_BYTES,
  hashSyncKey,
  isValidSyncKey,
  mergeSyncBlobs,
  normalizeSyncBlob,
  parseStoredSyncBlob,
} from "../../../core/sync.ts";
import { buildSavedArticlePayload } from "../../../core/saved.ts";
import { D1Repository } from "./repository.ts";
import { CloudflareLlmRanker } from "./llmRanker.ts";
import { CloudflareEmbedder } from "./embedder.ts";
import { createPreviewFallback } from "./previewFallbackChain.ts";
import {
  SAVED_READ_RATE_LIMIT_PER_MINUTE,
  SAVED_WRITE_RATE_LIMIT_PER_MINUTE,
  SYNC_READ_RATE_LIMIT_PER_MINUTE,
  SYNC_WRITE_RATE_LIMIT_PER_MINUTE,
  requestClientIp,
  takeRateLimit,
} from "./rateLimit.ts";
import {
  rateLimitKey,
  takeBindingRateLimit,
} from "./rateLimitBinding.ts";
import {
  applyCspHeaders,
  booleanFlag,
  buildContentSecurityPolicy,
  generateCspNonce,
  sha256Base64,
  withBaseSecurityHeaders,
} from "./securityHeaders.ts";
import { previewCacheTtlSeconds } from "./previewCachePolicy.ts";
import {
  itemsCacheRequest,
  searchCacheTtl,
  shouldEmbedQuery,
} from "./searchCache.ts";
import { buildLlmsTxt } from "../../../core/llms.ts";
import { renderSitemap } from "../../../core/sitemap.ts";
import {
  feedContentType,
  feedEtag,
  feedLinkHeader,
  feedUrl,
  isFeedNotModified,
  itemPermalink,
  renderFeed,
  stableHash,
  toHttpDate,
} from "../../../core/feed.ts";
import { renderItemPage } from "../../../core/itemPage.ts";
import {
  parseFeedPath,
  parseItemPath,
  type FeedRoute,
  type ItemRoute,
} from "../../../core/feedRoutes.ts";
import { buildSourceHealthReport } from "../../../core/health.ts";
import { digestEnabled, loadConfig } from "./config.ts";
import {
  addFeedEntry,
  importOpmlEntries,
  removeFeedGuarded,
} from "./feedsAdmin.ts";
import { isKnownSourceKey, latestSuccessAt } from "./freshness.ts";
import {
  isInternalRefreshAuthorized,
  resolveInternalRefreshKey,
} from "./internalRefresh.ts";
import { handleMcpRequest } from "./mcp.ts";
import { isSameOriginWrite } from "./originCheck.ts";
import {
  REFRESH_MESSAGE_VERSION,
  enqueueSourceRefresh,
  isRunComplete,
  processRefreshBatch,
  type EnqueueRefreshResult,
  type RefreshQueueMessage,
} from "./refreshQueue.ts";
import {
  REFRESH_LOCK_TTL_SECONDS,
  refreshSourceGuarded,
} from "./refreshRunner.ts";
import { loadSourceRegistry } from "./registry.ts";
import { sourceIconPath } from "./sourceIcons.ts";
import {
  FEED_FALLBACK_ICON,
  handleFeedIconRequest,
} from "./feedIcons.ts";
import {
  recordSourceHealthTransitions,
  recordUnrecordedRefreshFailures,
} from "./healthTransitions.ts";
import { scheduleWebSubPing, webSubHubUrl } from "./webSub.ts";
import { handleStatusPage } from "./statusPage.ts";
import type { Env } from "./env.d.ts";

export { MaintenanceWorkflow } from "./maintenanceWorkflow.ts";

const PAGE_SIZE = 12;

// Published feeds: the newest `FEED_ITEM_LIMIT` stored rows for the scope.
// The edge copy is keyed on sync_state.last_success_at, so a refresh
// invalidates it immediately; the TTL is only a backstop.
const FEED_ITEM_LIMIT = 50;
const FEED_CACHE_TTL_SECONDS = 300;
const FEED_CACHE_CONTROL = `public, max-age=${FEED_CACHE_TTL_SECONDS}`;

// /sitemap.xml is public, changes only when items are pruned or added, and
// the query is one index-backed page read; cache it for an hour. The cap
// keeps a cache-miss render cheap while still listing far more items than
// any crawl budget is likely to visit.
const SITEMAP_CACHE_TTL_SECONDS = 3600;
const SITEMAP_MAX_ENTRIES = 2000;

// A second [triggers] cron entry for the weekly prune was tried and reverted:
// Cloudflare's schedules API rejected the multi-cron deploy ("Some triggers
// failed to deploy ... a request to the Cloudflare API
// (/accounts/.../workers/scripts/<worker-name>/schedules) failed", no further
// detail surfaced — Wrangler doesn't expose the underlying error, see
// cloudflare/workers-sdk#14288). Instead, the existing hourly trigger does
// double duty: every invocation checks whether it landed in the weekly prune
// window and marks its refresh messages accordingly; the maintenance Workflow
// runs the prune only for that tick. Sunday 23:00 ICT (Asia/Ho_Chi_Minh,
// UTC+7, no DST) = Sunday 16:00 UTC.
function isWeeklyPruneWindow(scheduledTime: number): boolean {
  const date = new Date(scheduledTime);
  return date.getUTCDay() === 0 && date.getUTCHours() === 16;
}

// Ranking the LLM sees is capped (cheap prompt, see env var below); pagination
// is served from a larger in-memory pool. 500 mirrors the "dataset is small"
// assumption already baked into D1Repository.listFeedItems/countTotalItems.
const PERSONALIZE_FULL_POOL_LIMIT = 500;
// The LLM candidate pool always reserves one page's worth of slots for the
// newest items: similarity retrieval alone effectively never selects an item
// ingested minutes ago (older pool entries dominate the top of the ranking),
// which used to leave every fresh story below the polished block — i.e.
// never on the first page of "For You". See selectCandidates in
// core/personalize/similarity.ts.
const PERSONALIZE_FRESH_CANDIDATES = PAGE_SIZE;
// Backstop only — the cache key already changes whenever the underlying
// source data refreshes (see latestSuccessAt below), so this just bounds
// staleness if a source somehow stops refreshing.
const PERSONALIZE_CACHE_TTL_SECONDS = 21600;
// The /api/items cache key and TTL rules live in searchCache.ts so they are
// testable without this entrypoint's `cloudflare:workers` dependencies.
// Related reading is a pure cosine query over embeddings stored at
// ingestion time — the endpoint never calls Workers AI. The candidate pool
// is deliberately small because reading embedding_json is rows-read heavy,
// and the response is cached until the underlying sources next refresh.
const RELATED_POOL_SIZE = DEFAULT_RELATED_POOL_SIZE;
// Backstop only — the cache key already changes whenever the underlying
// source data refreshes (see latestSuccessAt), so this just bounds
// staleness if a source somehow stops refreshing.
const RELATED_CACHE_TTL_SECONDS = 21600;
// Empty results retry sooner: an embedding backfill runs after a refresh
// without changing last_success_at, so a short TTL lets a newly embeddable
// pool surface without waiting for the next hourly refresh.
const RELATED_EMPTY_CACHE_TTL_SECONDS = 300;
// Notifications are derived from the digests table. Their cache key includes
// the digest row count, so a new briefing written by cron invalidates it; the
// TTL is a one-hour backstop.
const NOTIFICATIONS_PAGE_SIZE = 30;
const NOTIFICATIONS_MENU_LIMIT = 3;
const NOTIFICATIONS_MENU_LIMIT_MAX = 20;
const NOTIFICATIONS_CACHE_TTL_SECONDS = 3600;
// Daily briefings are the only notification type today; the page's filter
// chip row exists so more types can be added without changing the shape.
const NOTIFICATION_TYPES = new Set(["briefing"]);
// The server-rendered home page is identical for every visitor of the same
// URL, so it can be cached like /api/items. Keep it short: error banners and
// fresh items are only as current as the last source refresh, and a deploy
// changes the content through APP_VERSION in the cache key.
const HOME_CACHE_TTL_SECONDS = 300;
// Browser-facing responses must always revalidate. `no-store` also keeps
// Cloudflare's CDN from caching them, because the zone's Browser Cache TTL
// setting rewrites `max-age` on CDN-cached responses (observed as a 4-hour
// TTL on home and preview responses). Edge caching is handled explicitly by
// the Cache API instead.
const PRIVATE_NO_STORE = "private, no-store";
const HOME_EDGE_CACHE_CONTROL = `public, max-age=${HOME_CACHE_TTL_SECONDS}`;

// Article previews are fetched on demand when the user opens the side panel.
// The TTL split (30 minutes for content, 5 minutes for empty results) lives
// in previewCachePolicy.ts.

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const response = await routeRequest(request, env, ctx);
    return withBaseSecurityHeaders(response);
  },

  /**
   * Publishes one Queue message per source and gets out of the way. The
   * consumer retries each source independently and dead-letters repeated
   * failures; the queue message that completes the run starts the maintenance
   * Workflow (weekly prune -> embedding backfill -> digest). No source
   * fetch+parse runs inline in this invocation.
   */
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    await handleScheduled(event, env);
  },

  async queue(
    batch: MessageBatch<unknown>,
    env: Env,
  ): Promise<void> {
    const repo = new D1Repository(env.DB);
    // Strict on purpose: a transient D1 error here must fail the batch so
    // the queue retries. Falling back to the built-ins would make every
    // valid feed:<id> message fail source membership and dead-letter.
    const sources = await loadSourceRegistry(repo, { mode: "strict" });
    const config = loadConfig(env);
    const clusterConfig = {
      poolSize: config.clusterPoolSize,
      options: {
        cosineThreshold: config.clusterCosineThreshold,
        tokenOverlapThreshold: config.clusterTokenOverlap,
      },
    };
    // Evaluate health transitions only for this delivery's source (one
    // message per invocation): read the before-snapshot first so a changed
    // derived state is logged once and persisted once.
    const batchSourceKeys = new Set(
      batch.messages
        .map((message) => (message.body as { source?: unknown } | null)?.source)
        .filter((key): key is string => typeof key === "string"),
    );
    const batchSources = sources.filter((source) =>
      batchSourceKeys.has(source.key()),
    );
    const beforeStates = await repo.listSourceStates();

    await processRefreshBatch(batch, {
      sources,
      runRefresh: (source) =>
        refreshSourceGuarded(
          source,
          repo,
          new CloudflareEmbedder(env.AI),
          clusterConfig,
        ),
      sendToDeadLetter: async (entry) => {
        await env.REFRESH_DLQ.send(entry);
      },
      onRunComplete: (message) =>
        maybeStartMaintenanceWorkflow(
          env,
          repo,
          message,
          sources.map((source) => source.key()),
        ),
    });

    if (batchSources.length > 0) {
      await recordSourceHealthTransitions({
        sources: batchSources,
        beforeStates,
        afterStates: await repo.listSourceStates(),
        config,
        nowMs: Date.now(),
        repo,
      });
    }
  },
};

async function enqueueRefresh(
  env: Env,
  sources: Source[],
  runId: number,
  weekly: boolean,
): Promise<void> {
  await Promise.all(
    sources.map((source) =>
      env.REFRESH_QUEUE.send({
        version: REFRESH_MESSAGE_VERSION,
        source: source.key(),
        runId,
        weekly,
      }),
    ),
  );
}

/**
 * Starts one maintenance Workflow instance per completed cron run. The
 * instance id is derived from the run id, so concurrent consumers racing to
 * observe completion still produce exactly one instance (a duplicate create
 * throws "already exists", which is treated as success).
 */
async function maybeStartMaintenanceWorkflow(
  env: Env,
  repo: D1Repository,
  message: RefreshQueueMessage,
  sourceKeys: string[],
): Promise<void> {
  const states = await repo.listSourceStates();
  if (!isRunComplete(states, sourceKeys, message.runId)) return;

  try {
    await env.MAINTENANCE_WORKFLOW.create({
      id: `maintenance-${message.runId}`,
      params: { runId: message.runId, prune: message.weekly },
    });
  } catch (error) {
    if (/already exists/i.test(errorMessage(error))) return;
    console.warn(
      JSON.stringify({
        event: "maintenance_workflow_start_failed",
        run_id: message.runId,
        error: errorMessage(error),
      }),
    );
  }
}

async function routeRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const repo = new D1Repository(env.DB);
  // User feeds live in D1, so the registry costs one small read. It is
  // memoized per request and only loaded by routes that render or refresh
  // sources; JSON endpoints that never touch sources skip it.
  let sourcesPromise: Promise<Source[]> | null = null;
  const getSources = (): Promise<Source[]> =>
    (sourcesPromise ??= loadSourceRegistry(repo, {
      mode: "fallback",
      onError: (error) => {
        // An HTTP read failure degrades to the built-ins but is always
        // logged with its real error.
        console.warn(
          JSON.stringify({
            event: "feeds_load_failed",
            error: errorMessage(error),
          }),
        );
      },
    }));

  if (url.pathname === "/") {
    return handleHome(url, env, repo, await getSources());
  }
  const feedRoute = parseFeedPath(url.pathname);
  if (feedRoute) {
    return handleFeed(request, env, repo, await getSources(), feedRoute);
  }
  const itemRoute = parseItemPath(url.pathname);
  if (itemRoute) {
    return handleItemPage(url, env, repo, await getSources(), itemRoute);
  }
  if (url.pathname === "/notifications") {
    return handleNotifications(url, env, repo);
  }
  if (url.pathname === "/notifications/list") {
    return handleNotificationsList(url, env, repo);
  }
  if (url.pathname === "/briefings") {
    return Response.redirect(`${url.origin}/notifications${url.search}`, 308);
  }
  if (url.pathname === "/briefings/list") {
    return Response.redirect(
      `${url.origin}/notifications/list${url.search}`,
      308,
    );
  }
  // The /status dashboard covers every source (built-ins and user feeds);
  // the /healthz JSON stays scoped to the built-ins so its operational shape
  // is stable. Per-feed JSON status is also available from GET /api/feeds.
  if (url.pathname === "/healthz") return handleHealthz(build(), repo);
  if (url.pathname === "/status") {
    return handleStatusPage({
      url,
      env,
      repo,
      sources: await getSources(),
      loadAsset: (path) => loadInlineAsset(env, path),
    });
  }
  if (url.pathname === "/api/items") {
    return handleItemsApi(url, env, repo, request);
  }
  if (url.pathname === "/api/notifications") {
    return handleNotificationsApi(url, env, repo);
  }
  if (url.pathname === "/api/state") return handleState(request, repo);
  if (url.pathname === "/api/saved") {
    return handleSaved(request, url, env, repo);
  }
  if (url.pathname === "/api/preview") {
    return handlePreview(url, env, repo, request);
  }
  if (url.pathname === "/api/related") return handleRelated(url, repo);
  if (url.pathname === "/api/version") return handleVersion(env);
  if (url.pathname === "/llms.txt") return handleLlmsTxt(url, env);
  if (url.pathname === "/sitemap.xml") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed("GET, HEAD");
    }
    return handleSitemap(url, env, repo);
  }
  if (url.pathname === "/robots.txt") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed("GET, HEAD");
    }
    return handleRobotsTxt(url);
  }
  if (url.pathname === "/mcp") {
    return handleMcpRequest(request, {
      repo,
      sources: await getSources(),
      version: currentAppVersion(env),
    });
  }
  const feedIconMatch = /^\/feed-icons\/(\d+)$/.exec(url.pathname);
  if (feedIconMatch) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return handleFeedIconRequest(Number(feedIconMatch[1]), {
      store: repo,
      resolveIconUrl: async (feedId) => {
        const feed = (await repo.listFeeds()).find((row) => row.id === feedId);
        return feed ? (new RssSource(feed).iconUrl() ?? null) : null;
      },
      // Local dev pins APP_VERSION to "dev"; skipping the edge cache there
      // keeps icon changes visible without clearing wrangler's cache.
      cache: currentAppVersion(env) === "dev" ? null : caches.default,
      cacheRequest: new Request(`${url.origin}${url.pathname}`, {
        method: "GET",
      }),
      loadFallback: () => loadFallbackIcon(env),
      userAgent: loadConfig(env).userAgent,
      onEvent: (event, fields) =>
        console.warn(JSON.stringify({ event, ...fields })),
    });
  }
  if (url.pathname === "/api/feeds") {
    if (request.method === "GET") return handleListFeeds(repo);
    if (request.method === "POST") {
      return handleAddFeed(request, env, repo);
    }
    return methodNotAllowed("GET, POST");
  }
  if (url.pathname === "/api/feeds/opml") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handleImportOpml(request, env, repo);
  }
  if (url.pathname === "/api/feeds/discover") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handleDiscoverFeed(request, env);
  }
  const feedIdMatch = /^\/api\/feeds\/(\d+)$/.exec(url.pathname);
  if (feedIdMatch) {
    if (request.method !== "DELETE") return methodNotAllowed("DELETE");
    return handleRemoveFeed(request, repo, Number(feedIdMatch[1]));
  }
  if (url.pathname === "/api/personalize") {
    if (request.method !== "POST") {
      return new Response("method not allowed", {
        status: 405,
        headers: { Allow: "POST" },
      });
    }
    return handlePersonalize(request, env, repo);
  }
  if (url.pathname === "/api/refresh") {
    if (request.method !== "POST") {
      return new Response("method not allowed", {
        status: 405,
        headers: { Allow: "POST" },
      });
    }
    return handleRefresh(env, repo, await getSources());
  }
  if (url.pathname.startsWith("/internal/refresh/")) {
    return handleInternalRefresh(
      request,
      env,
      repo,
      await getSources(),
      url,
      ctx,
    );
  }
  return new Response("not found", { status: 404 });
}

async function handleScheduled(
  event: ScheduledController,
  env: Env,
): Promise<void> {
  const weekly = isWeeklyPruneWindow(event.scheduledTime);
  const repo = new D1Repository(env.DB);
  // A failed feeds read logs the real error and still queues the built-ins,
  // so one bad read does not also skip every built-in source; feeds catch up
  // on the next tick.
  const sources = await loadSourceRegistry(repo, {
    mode: "fallback",
    onError: (error) => {
      console.error(
        JSON.stringify({
          event: "scheduled_feeds_load_failed",
          error: errorMessage(error),
        }),
      );
    },
  });
  await enqueueRefresh(env, sources, event.scheduledTime, weekly);
}

async function handleHome(
  url: URL,
  env: Env,
  repo: D1Repository,
  sources: Source[],
): Promise<Response> {
  const protocolAction = normalizeProtocolAction(url.searchParams.get("open"));
  const source = normalizeSource(
    url.searchParams.get("source") ?? protocolAction.source,
  );
  const searchQuery = normalizeSearchQuery(
    url.searchParams.get("q") ?? protocolAction.query,
  );
  const querySource = source === "all" ? "" : source;
  const canonicalUrl = `${url.origin}${url.pathname}${url.search}`;
  const socialImageUrl = `${url.origin}/og-image.png?v=3`;
  const appVersion = currentAppVersion(env);

  // APP_VERSION changes on every deploy, so it both keys the cache and
  // prevents stale HTML in production. Local `wrangler dev` pins it to
  // "dev", which would hide template/CSS edits behind a warm cache.
  const homeCacheEnabled = appVersion !== "dev";
  const cacheRequest = homeCacheRequest(url, appVersion);
  if (homeCacheEnabled) {
    const cached = await readEdgeCache(cacheRequest);
    if (cached) return clientCacheResponse(cached);
  }

  const [{ items, hasNext }, states, inlineCss, themeInitScript, appScriptUrl] =
    await Promise.all([
      feedItems(repo, PAGE_SIZE, 0, querySource, [], searchQuery),
      repo.listSourceStates(),
      loadInlineAsset(env, "/static/style.css"),
      loadInlineAsset(env, "/static/theme-init.js"),
      resolveAssetUrl(env, "/static/app.js"),
    ]);
  // The banner carries built-in source failures only; a user feed's error is
  // configuration/fetch detail for its owner and lives in /api/feeds.
  const errors = buildErrors(
    build().map((item) => ({
      source: item.key(),
      label: item.label(),
      lastError: states[item.key()]?.lastError ?? "",
    })),
  );
  // Same pure derivation as /status; the home page only needs the boolean.
  const staleSources = new Set(
    buildSourceHealthReport(
      sources.map((item) => ({ key: item.key(), label: item.label() })),
      states,
      Date.now(),
      { maxStalenessMs: loadConfig(env).sourceMaxStalenessMs },
    )
      .filter((health) => health.stale)
      .map((health) => health.source),
  );

  const { nonce, cspHeaders } = await htmlSecurityHeaders(env, themeInitScript);
  const html = renderIndexPage({
    cards: buildCards(items, 0),
    errors,
    sourceFilters: buildSourceFilters(source, sources, staleSources),
    currentSource: source,
    searchQuery,
    searchOpen: searchQuery !== "",
    emptyMessage: buildEmptyMessage(source, searchQuery, sources),
    sourceRegistry: sourceRegistry(sources),
    pageSize: PAGE_SIZE,
    hasNext,
    currentYear: new Date().getUTCFullYear(),
    canonicalUrl,
    socialImageUrl,
    appVersion,
    inlineCss,
    themeInitScript,
    appScriptUrl,
    nonce,
    notificationsHref: digestEnabled(env) ? "/notifications" : undefined,
  });
  const clientHeaders = withHeaders(cspHeaders, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": PRIVATE_NO_STORE,
  });
  if (!homeCacheEnabled) {
    return new Response(html, { headers: clientHeaders });
  }
  const cacheResponse = new Response(html, {
    headers: withHeaders(cspHeaders, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": HOME_EDGE_CACHE_CONTROL,
    }),
  });
  await writeEdgeCache(cacheRequest, cacheResponse, HOME_CACHE_TTL_SECONDS);
  return new Response(html, { headers: clientHeaders });
}

/** CSP headers for one SSR HTML render. The nonce is embedded in the HTML,
 * so the same Headers (including the report-only/enforce header names) must
 * back both the edge-cache copy and the client copy. */
async function htmlSecurityHeaders(
  env: Env,
  themeInitScript: string,
): Promise<{ nonce: string; cspHeaders: Headers }> {
  const nonce = generateCspNonce();
  const cspHeaders = new Headers();
  applyCspHeaders(
    cspHeaders,
    buildContentSecurityPolicy({
      nonce,
      scriptHashes: [await themeInitScriptHash(themeInitScript)],
    }),
    {
      reportOnly: booleanFlag(env.SIGNAL_CSP_REPORT_ONLY, true),
      trustedTypesReportOnly: booleanFlag(
        env.SIGNAL_TRUSTED_TYPES_REPORT_ONLY,
        true,
      ),
    },
  );
  return { nonce, cspHeaders };
}

/** One hash per isolate: loadInlineAsset already caches the exact text, and
 * APP_VERSION-keys invalidate the edge cache on every deploy. */
let themeInitHashPromise: Promise<string> | null = null;

function themeInitScriptHash(script: string): Promise<string> {
  themeInitHashPromise ??= sha256Base64(script);
  return themeInitHashPromise;
}

function withHeaders(base: Headers, entries: Record<string, string>): Headers {
  const headers = new Headers(base);
  for (const [name, value] of Object.entries(entries)) {
    headers.set(name, value);
  }
  return headers;
}

/** Rewrites a cached edge copy into the browser-facing copy. The Cache API
 * keeps the `public` response; clients only ever see `private, no-store`. */
function clientCacheResponse(cached: Response): Response {
  const headers = new Headers(cached.headers);
  headers.set("Cache-Control", PRIVATE_NO_STORE);
  return new Response(cached.body, {
    status: cached.status,
    statusText: cached.statusText,
    headers,
  });
}

/**
 * Serves the published feeds. ETag and Last-Modified are seeded from
 * sync_state.last_success_at for the scope, so a successful refresh
 * invalidates both conditional requests and the Cache API copy (the key
 * includes the same stamp). Items come from the same listFeedItems path as
 * the home page, so the combined feed collapses story clusters exactly like
 * the All view.
 */
async function handleFeed(
  request: Request,
  env: Env,
  repo: D1Repository,
  sources: Source[],
  route: FeedRoute,
): Promise<Response> {
  let sourceLabel: string | undefined;
  if (route.source !== "") {
    const source = sources.find(
      (candidate) => candidate.key() === route.source,
    );
    if (!source) return new Response("not found", { status: 404 });
    sourceLabel = source.label();
  }

  const origin = new URL(request.url).origin;
  const states = await repo.listSourceStates();
  const lastSuccessAt =
    route.source !== ""
      ? (states[route.source]?.lastSuccessAt ?? "")
      : latestSuccessAt(states, "", []);
  const appVersion = currentAppVersion(env);
  const hubUrl = webSubHubUrl(env);
  const etag = feedEtag({
    format: route.format,
    source: route.source,
    lastSuccessAt,
    appVersion,
    hubUrl,
  });
  const lastModified = toHttpDate(lastSuccessAt);

  if (isFeedNotModified(request.headers, etag, lastSuccessAt)) {
    return new Response(null, {
      status: 304,
      headers: feedHeaders(
        route,
        origin,
        etag,
        lastModified,
        hubUrl,
        false,
      ),
    });
  }

  const cacheEnabled = appVersion !== "dev";
  const cacheRequest = feedCacheRequest(
    route,
    origin,
    lastSuccessAt,
    appVersion,
    hubUrl,
  );
  if (cacheEnabled) {
    const cached = await readEdgeCache(cacheRequest);
    if (cached) {
      return new Response(cached.body, {
        status: 200,
        headers: feedHeaders(route, origin, etag, lastModified, hubUrl, true),
      });
    }
  }

  const { items } = await feedItems(
    repo,
    FEED_ITEM_LIMIT,
    0,
    route.source,
    [],
    "",
  );
  const body = renderFeed(
    route.format,
    {
      origin,
      source: route.source || undefined,
      sourceLabel,
      updatedAt: lastSuccessAt || undefined,
      hubUrl,
      generator: `signal. ${appVersion}`,
      sourceLabels: Object.fromEntries(
        sources.map((source) => [source.key(), source.label()]),
      ),
    },
    items,
  );
  const headers = feedHeaders(route, origin, etag, lastModified, hubUrl, true);
  if (cacheEnabled) {
    await writeEdgeCache(
      cacheRequest,
      new Response(body, { headers }),
      FEED_CACHE_TTL_SECONDS,
    );
  }
  return new Response(body, { headers });
}

function feedHeaders(
  route: FeedRoute,
  origin: string,
  etag: string,
  lastModified: string | undefined,
  hubUrl: string | undefined,
  withContentType: boolean,
): Headers {
  const headers = new Headers({
    "Cache-Control": FEED_CACHE_CONTROL,
    ETag: etag,
    Link: feedLinkHeader(
      feedUrl(origin, route.format, route.source || undefined),
      hubUrl,
    ),
  });
  if (withContentType) {
    headers.set("Content-Type", feedContentType(route.format));
  }
  if (lastModified) headers.set("Last-Modified", lastModified);
  return headers;
}

/** Synthetic GET request used purely as a Cache API key — never fetched.
 * `.invalid` is reserved by RFC 2606 for exactly this kind of placeholder
 * use. The origin is part of the key so preview/workers.dev hostnames never
 * share a copy whose absolute links point elsewhere. */
function feedCacheRequest(
  route: FeedRoute,
  origin: string,
  lastSuccessAt: string,
  appVersion: string,
  hubUrl: string | undefined,
): Request {
  const hub = hubUrl ? stableHash(hubUrl) : "nohub";
  const raw = `feed:v1:${origin}:${route.format}:${route.source || "all"}:${lastSuccessAt || "never"}:${appVersion}:${hub}`;
  const cacheUrl = `https://signal-internal.invalid/feed-cache?k=${encodeURIComponent(raw)}`;
  return new Request(cacheUrl, { method: "GET" });
}

/** Server-rendered permalink for one stored item. Only rows present in D1
 * are renderable — the route never fetches the external URL. */
async function handleItemPage(
  url: URL,
  env: Env,
  repo: D1Repository,
  sources: Source[],
  route: ItemRoute,
): Promise<Response> {
  const source = sources.find((candidate) => candidate.key() === route.source);
  if (!source) return new Response("not found", { status: 404 });
  const item = await repo.findItemByKey(route.source, route.externalId);
  if (!item) return new Response("not found", { status: 404 });

  const [inlineCss, themeInitScript] = await Promise.all([
    loadInlineAsset(env, "/static/style.css"),
    loadInlineAsset(env, "/static/theme-init.js"),
  ]);
  const html = renderItemPage({
    item,
    canonicalUrl: itemPermalink(url.origin, item.source, item.externalId),
    siteUrl: url.origin,
    socialImageUrl: `${url.origin}/og-image.png?v=3`,
    appVersion: currentAppVersion(env),
    inlineCss,
    themeInitScript,
    currentYear: new Date().getUTCFullYear(),
  });
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": FEED_CACHE_CONTROL,
    },
  });
}

async function handleHealthz(
  sources: Source[],
  repo: D1Repository,
): Promise<Response> {
  const payload = await healthPayload(sources, repo);
  return Response.json(payload);
}

/** Lets the client (notably an installed PWA resuming from the background,
 * which never re-runs index.html's inline bootstrap) detect that a new
 * version has been deployed and prompt for a refresh — see
 * web-static/static/app.js's checkForUpdate(). Deliberately uncached: it
 * must always reflect the currently-deployed APP_VERSION. */
function handleVersion(env: Env): Response {
  return Response.json(
    { version: currentAppVersion(env) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

function currentAppVersion(env: Env): string {
  return env.APP_VERSION?.trim() || "dev";
}

/** Agent-facing API index: endpoints, parameters, response shapes, and the
 * MCP tools. Generated by core/llms.ts with the origin this request
 * actually arrived on, so previews and local dev document themselves. */
function handleLlmsTxt(url: URL, env: Env): Response {
  return new Response(
    buildLlmsTxt({ origin: url.origin, serverVersion: currentAppVersion(env) }),
    {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    },
  );
}

/** Crawl hints served by the Worker rather than a static file, so the
 * Sitemap URL follows the host the request actually arrived on (production,
 * a preview, or local dev). */
function handleRobotsTxt(url: URL): Response {
  const body = [
    "User-agent: *",
    "Allow: /",
    "",
    `Sitemap: ${url.origin}/sitemap.xml`,
    "",
  ].join("\n");
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": `public, max-age=${SITEMAP_CACHE_TTL_SECONDS}`,
    },
  });
}

/** Lists the home page and every stored item permalink. Item rows are pruned
 * weekly, so the sitemap only ever contains URLs that still return 200. */
async function handleSitemap(
  url: URL,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  const appVersion = currentAppVersion(env);
  const cacheRequest = sitemapCacheRequest(url.origin, appVersion);
  // Local `wrangler dev` pins APP_VERSION to "dev"; skipping the edge cache
  // there keeps newly ingested items visible without clearing it.
  if (appVersion !== "dev") {
    const cached = await readEdgeCache(cacheRequest);
    if (cached) return cached;
  }

  const entries = await repo.listSitemapEntries(SITEMAP_MAX_ENTRIES);
  const headers = new Headers({
    "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": `public, max-age=${SITEMAP_CACHE_TTL_SECONDS}`,
  });
  const xml = renderSitemap(url.origin, entries);
  if (appVersion !== "dev") {
    await writeEdgeCache(
      cacheRequest,
      new Response(xml, { headers }),
      SITEMAP_CACHE_TTL_SECONDS,
    );
  }
  return new Response(xml, { headers });
}

/** Synthetic GET request used purely as a Cache API key (see
 * homeCacheRequest); APP_VERSION invalidates it across deploys. */
function sitemapCacheRequest(origin: string, appVersion: string): Request {
  const raw = `sitemap:v1:${origin}|${appVersion}`;
  return new Request(
    `https://signal-internal.invalid/sitemap-cache?k=${encodeURIComponent(raw)}`,
    { method: "GET" },
  );
}

/**
 * Anonymous multi-device sync (issue #46). The sync key travels in the
 * X-Sync-Key header — never in a URL, which Cloudflare logs — and D1 stores
 * only its SHA-256 hash, so an unknown key returns no data and there is no
 * way to enumerate stored blobs. PUT normalizes the incoming blob, merges it
 * with the stored copy (core/sync.ts: bookmarks union by URL with removal
 * tombstones, interests/preferences last-write-wins), and returns the merged
 * blob, so the client never replaces the whole blob blind.
 *
 * The app is same-origin, so no Access-Control-Allow-Origin is emitted (the
 * key is a credential); OPTIONS still answers preflights for non-browser
 * clients.
 */
async function handleState(
  request: Request,
  repo: D1Repository,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        Allow: "GET, PUT, OPTIONS",
        "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
        "Access-Control-Allow-Headers": "X-Sync-Key, Content-Type",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (request.method !== "GET" && request.method !== "PUT") {
    return new Response("method not allowed", {
      status: 405,
      headers: { Allow: "GET, PUT, OPTIONS" },
    });
  }

  const syncKey = (request.headers.get("X-Sync-Key") ?? "").trim();
  if (!isValidSyncKey(syncKey)) {
    return stateJson({ error: "missing or invalid sync key" }, 400);
  }

  const reading = request.method === "GET";
  if (
    !(await takeRateLimit(caches.default, requestClientIp(request), {
      namespace: reading ? "sync-read" : "sync-write",
      limit: reading
        ? SYNC_READ_RATE_LIMIT_PER_MINUTE
        : SYNC_WRITE_RATE_LIMIT_PER_MINUTE,
    }))
  ) {
    console.warn(
      JSON.stringify({
        event: "sync_rate_limited",
        mode: reading ? "read" : "write",
      }),
    );
    return Response.json(
      { error: "too many sync requests", reason: "rate_limited" },
      {
        status: 429,
        headers: { "Cache-Control": PRIVATE_NO_STORE, "Retry-After": "60" },
      },
    );
  }

  const keyHash = await hashSyncKey(syncKey);

  if (reading) {
    const row = await repo.getClientState(keyHash);
    // A corrupt row behaves like a missing one so sync can recover by
    // writing a fresh blob instead of returning an unreadable payload.
    const blob = row ? parseStoredSyncBlob(row.blobJson) : null;
    return row && blob
      ? stateJson({ found: true, updated_at: row.updatedAt, blob })
      : stateJson({ found: false });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_SYNC_BLOB_BYTES + 2048
  ) {
    return stateTooLarge();
  }
  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).length > MAX_SYNC_BLOB_BYTES + 2048) {
    return stateTooLarge();
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return stateJson({ error: "invalid JSON body" }, 400);
  }
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  if (!record) {
    return stateJson({ error: "invalid JSON body" }, 400);
  }

  const incoming = normalizeSyncBlob(record.blob);
  if (!incoming) {
    // Distinguish "too big" from "not a blob" so clients get the documented
    // 413 rather than a generic 400.
    const rawBlobBytes = new TextEncoder().encode(
      JSON.stringify(record.blob),
    ).length;
    return rawBlobBytes > MAX_SYNC_BLOB_BYTES
      ? stateTooLarge()
      : stateJson({ error: "invalid state blob", reason: "invalid_blob" }, 400);
  }

  const existing = await repo.getClientState(keyHash);
  const stored = existing ? parseStoredSyncBlob(existing.blobJson) : null;
  const merged = mergeSyncBlobs(stored, incoming);
  const mergedJson = JSON.stringify(merged);
  if (new TextEncoder().encode(mergedJson).length > MAX_SYNC_BLOB_BYTES) {
    return stateTooLarge();
  }

  const updatedAt = new Date().toISOString();
  await repo.putClientState(keyHash, mergedJson, updatedAt);
  return stateJson({ ok: true, updated_at: updatedAt, blob: merged });
}

function stateJson(payload: unknown, status = 200): Response {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": PRIVATE_NO_STORE },
  });
}

function stateTooLarge(): Response {
  return stateJson(
    {
      error: "state blob too large",
      reason: "too_large",
      max_bytes: MAX_SYNC_BLOB_BYTES,
    },
    413,
  );
}

/**
 * Full-text read-later archive (issue #48). When a bookmark is saved, the
 * client PUTs the preview payload it already has (or fetched first); this
 * endpoint validates the blocks with core/saved.ts, stores them in D1, and
 * evicts the key's oldest archives past the per-key caps. All methods are
 * gated by the X-Sync-Key header and scoped to that key's SHA-256 hash, so
 * an archived body is never public and never readable with another key.
 * GET with `url` returns one payload (the client uses it before the live
 * preview so saved articles open offline); GET without `url` lists this
 * key's archive and supports full-text `q`; DELETE removes one archive.
 * Rows live in `saved_articles`, which the weekly prune never touches.
 */
async function handleSaved(
  request: Request,
  url: URL,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  try {
    return await handleSavedRequest(request, url, env, repo);
  } catch (error) {
    // Keep the failure visible: a corrupt row or D1 error must not present
    // as an ordinary empty archive.
    console.warn(
      JSON.stringify({
        event: "saved_request_failed",
        method: request.method,
        error: errorMessage(error),
      }),
    );
    return savedJson(
      {
        error: "saved archive is temporarily unavailable",
        reason: "unavailable",
      },
      503,
    );
  }
}

async function handleSavedRequest(
  request: Request,
  url: URL,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  if (
    request.method !== "GET" &&
    request.method !== "PUT" &&
    request.method !== "DELETE"
  ) {
    return new Response("method not allowed", {
      status: 405,
      headers: { Allow: "GET, PUT, DELETE" },
    });
  }

  const archiveKey = (request.headers.get("X-Sync-Key") ?? "").trim();
  if (!isValidSyncKey(archiveKey)) {
    return savedJson({ error: "missing or invalid sync key" }, 401);
  }

  const writing = request.method !== "GET";
  if (
    !(await takeRateLimit(caches.default, requestClientIp(request), {
      namespace: writing ? "saved-write" : "saved-read",
      limit: writing
        ? SAVED_WRITE_RATE_LIMIT_PER_MINUTE
        : SAVED_READ_RATE_LIMIT_PER_MINUTE,
    }))
  ) {
    console.warn(
      JSON.stringify({
        event: "saved_rate_limited",
        mode: writing ? "write" : "read",
      }),
    );
    return Response.json(
      { error: "too many saved requests", reason: "rate_limited" },
      {
        status: 429,
        headers: { "Cache-Control": PRIVATE_NO_STORE, "Retry-After": "60" },
      },
    );
  }

  const keyHash = await hashSyncKey(archiveKey);
  const config = loadConfig(env);

  if (request.method === "GET") {
    const requestedUrl = (url.searchParams.get("url") ?? "").trim();
    if (requestedUrl !== "") {
      const record = await repo.getSavedArticle(keyHash, requestedUrl);
      if (!record) {
        return savedJson({ error: "not archived", reason: "not_found" }, 404);
      }
      return savedJson({
        ...record.payload,
        url: record.url,
        title: record.title,
        source: record.source,
        archived_at: record.archivedAt,
        size_bytes: record.sizeBytes,
      });
    }
    const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
    const [items, stats] = await Promise.all([
      repo.listSavedArticles(keyHash, query, config.savedMaxItems),
      repo.savedArticleStats(keyHash),
    ]);
    return savedJson({
      items: items.map((item) => ({
        url: item.url,
        title: item.title,
        source: item.source,
        archived_at: item.archivedAt,
        size_bytes: item.sizeBytes,
      })),
      count: stats.count,
      total_bytes: stats.totalBytes,
      max_items: config.savedMaxItems,
      max_bytes: config.savedMaxBytes,
    });
  }

  if (request.method === "DELETE") {
    const requestedUrl = (url.searchParams.get("url") ?? "").trim();
    if (requestedUrl === "") {
      return savedJson({ error: "url is required" }, 400);
    }
    const removed = await repo.deleteSavedArticle(keyHash, requestedUrl);
    return savedJson({ ok: true, removed });
  }

  const maxBodyBytes = config.savedMaxArticleBytes + 4096;
  const declaredLength = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
    return savedTooLarge(config.savedMaxArticleBytes);
  }
  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).length > maxBodyBytes) {
    return savedTooLarge(config.savedMaxArticleBytes);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return savedJson({ error: "invalid JSON body" }, 400);
  }
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  if (!record) return savedJson({ error: "invalid JSON body" }, 400);

  const requestedUrl = typeof record.url === "string" ? record.url.trim() : "";
  if (requestedUrl === "") return savedJson({ error: "url is required" }, 400);
  // Same guard as /api/preview: only URLs that are currently stored feed
  // items can be archived, so this endpoint can't be used as arbitrary
  // storage or a URL oracle. A row already archived survives pruning.
  const item = await repo.findItemByUrl(requestedUrl);
  if (!item) return savedJson({ error: "unknown article" }, 404);

  const result = buildSavedArticlePayload(
    { ...record, url: item.url },
    item.title,
    {
      maxArticleBytes: config.savedMaxArticleBytes,
      maxItems: config.savedMaxItems,
      maxBytes: config.savedMaxBytes,
    },
  );
  if (!result.ok) {
    if (result.reason === "too_large") {
      return savedTooLarge(config.savedMaxArticleBytes);
    }
    return savedJson(
      {
        error: "preview has no readable content to archive",
        reason: result.reason,
      },
      422,
    );
  }

  const archivedAt = new Date().toISOString();
  await repo.putSavedArticle(
    {
      keyHash,
      url: item.url,
      itemKey: itemKey(item),
      title: result.payload.title,
      source: item.source,
      payload: result.payload,
      archivedAt,
      sizeBytes: result.sizeBytes,
    },
    { maxItems: config.savedMaxItems, maxBytes: config.savedMaxBytes },
  );
  return savedJson({
    ok: true,
    archived_at: archivedAt,
    size_bytes: result.sizeBytes,
  });
}

function savedJson(payload: unknown, status = 200): Response {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": PRIVATE_NO_STORE },
  });
}

function savedTooLarge(maxBytes: number): Response {
  return savedJson(
    {
      error: "archived article is too large",
      reason: "too_large",
      max_bytes: maxBytes,
    },
    413,
  );
}

/**
 * Article preview for the side panel. The client sends the card's href, but
 * this only fetches URLs that exactly match a stored feed item — otherwise
 * the endpoint would be an open proxy. Extraction returns plain-text blocks;
 * see core/preview.ts for the SSRF checks and byte cap.
 */
async function handlePreview(
  url: URL,
  env: Env,
  repo: D1Repository,
  request: Request,
): Promise<Response> {
  const requestedUrl = (url.searchParams.get("url") ?? "").trim();
  if (requestedUrl === "") {
    return Response.json({ error: "url is required" }, { status: 400 });
  }

  const item = await repo.findItemByUrl(requestedUrl);
  if (!item) {
    return Response.json({ error: "unknown article" }, { status: 404 });
  }

  const target = normalizePreviewUrl(item.url);
  if (!target) {
    return Response.json(
      {
        error: "preview is not available for this article",
        reason: "invalid_url",
      },
      { status: 422, headers: { "Cache-Control": "no-store" } },
    );
  }

  const cacheRequest = previewCacheRequest(target);
  const cached = await readEdgeCache(cacheRequest);
  if (cached) return clientCacheResponse(cached);

  // Only cache misses can hit the upstream/AI/Browser Run path; cached
  // previews stay unrestricted. The Cloudflare Rate Limiting binding is
  // configured in wrangler.toml (20 requests per 60s per key) and its
  // counters are managed per location; see docs/RUNBOOK.md.
  if (
    !(await takeBindingRateLimit(
      env.PREVIEW_RATE_LIMITER,
      rateLimitKey("preview", requestClientIp(request)),
    ))
  ) {
    console.warn(
      JSON.stringify({
        event: "preview_rate_limited",
        url: item.url,
      }),
    );
    return Response.json(
      {
        error: "too many preview requests",
        reason: "rate_limited",
      },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "60",
        },
      },
    );
  }

  try {
    // PDFs/Office documents go through Workers AI Markdown conversion; if an
    // HTML page still has no readable blocks, Browser Run can render a
    // JavaScript shell. Both are best-effort and preserve the original
    // failure when they return null.
    const fallback = createPreviewFallback(env, item.title);
    const preview = await fetchArticlePreview(target, {
      userAgent: loadConfig(env).userAgent,
      ...(fallback ? { fallback } : {}),
    });
    const payload = {
      url: item.url,
      title: preview.title || item.title,
      site_name: preview.siteName,
      byline: preview.byline ?? null,
      published_at: preview.publishedAt ?? null,
      reading_minutes: preview.readingMinutes ?? null,
      blocks: preview.blocks,
      ...(preview.blocks.length === 0 ? { reason: "no_content" } : {}),
    };
    const cacheTtl = previewCacheTtlSeconds(preview.blocks.length);
    const body = JSON.stringify(payload);
    const cacheResponse = new Response(body, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${cacheTtl}`,
      },
    });
    await writeEdgeCache(cacheRequest, cacheResponse, cacheTtl);
    if (preview.blocks.length === 0) {
      console.warn(
        JSON.stringify({
          event: "preview_empty",
          url: item.url,
          reason: "no_content",
          cache_ttl_seconds: cacheTtl,
        }),
      );
    }
    return new Response(body, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": PRIVATE_NO_STORE,
      },
    });
  } catch (error) {
    if (error instanceof PreviewUnavailableError) {
      const upstreamStatus = error.upstreamStatus ?? null;
      console.warn(
        JSON.stringify({
          event: "preview_unavailable",
          url: item.url,
          reason: error.reason,
          upstream_status: upstreamStatus,
        }),
      );
      const status =
        error.reason === "timeout"
          ? 504
          : error.reason === "invalid_url"
            ? 422
            : 502;
      return Response.json(
        {
          error: "preview is not available for this article",
          reason: error.reason,
          upstream_status: upstreamStatus,
        },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }
    console.warn(
      JSON.stringify({
        event: "preview_unavailable",
        url: item.url,
        reason: "unexpected",
      }),
    );
    return Response.json(
      {
        error: "preview is not available for this article",
        reason: "unexpected",
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

/**
 * Related reading for the article preview strip. Like /api/preview, the
 * requested URL must exactly match a stored item — this endpoint is a
 * cosine query over rows already in D1, never an open proxy or a fetcher.
 * Items are embedded once at ingestion time, so this path makes no Workers
 * AI call; the response is edge-cached per item URL + source freshness and
 * re-reads embeddings only on a cache miss.
 */
async function handleRelated(url: URL, repo: D1Repository): Promise<Response> {
  const requestedUrl = (url.searchParams.get("url") ?? "").trim();
  if (requestedUrl === "") {
    return Response.json({ error: "url is required" }, { status: 400 });
  }

  const item = await repo.findItemByUrl(requestedUrl);
  if (!item) {
    return Response.json({ error: "unknown article" }, { status: 404 });
  }

  const states = await repo.listSourceStates();
  const cacheRequest = relatedCacheRequest(
    item.url,
    latestSuccessAt(states, "", []),
  );
  const cached = await readEdgeCache(cacheRequest);
  if (cached) return clientCacheResponse(cached);

  const [{ items: pool, embeddings }, pivotEmbeddings] = await Promise.all([
    repo.listRelatedCandidatePool(RELATED_POOL_SIZE),
    repo.listItemEmbeddings([item]),
  ]);
  const related = relatedItems(
    item,
    pivotEmbeddings.get(itemKey(item)) ?? null,
    pool.map((candidate) => ({
      item: candidate,
      embedding: embeddings.get(itemKey(candidate)) ?? null,
    })),
    { limit: DEFAULT_RELATED_LIMIT },
  );

  const body = JSON.stringify({
    url: item.url,
    items: related.map((entry) => ({
      source: entry.source,
      title: entry.title,
      url: entry.url,
      host: hostLabel(entry.url),
    })),
  });
  const cacheTtl =
    related.length === 0
      ? RELATED_EMPTY_CACHE_TTL_SECONDS
      : RELATED_CACHE_TTL_SECONDS;
  await writeEdgeCache(
    cacheRequest,
    new Response(body, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${cacheTtl}`,
      },
    }),
    cacheTtl,
  );
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": PRIVATE_NO_STORE,
    },
  });
}

/** Synthetic GET request used purely as a Cache API key — never fetched.
 * `.invalid` is reserved by RFC 2606 for exactly this kind of placeholder
 * use, so it's guaranteed not to collide with a real host. */
function previewCacheRequest(target: string): Request {
  // v11 adds the Browser Run fallback, so previously cached empty previews
  // get a JavaScript-rendered attempt; v10 added the Workers AI Markdown
  // fallback, v9 added paper resource/citation sections, v8 added arXiv
  // links, and v7 covered author bylines.
  const raw = `preview:v11:${target}`;
  const url = `https://signal-internal.invalid/preview-cache?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

/** Synthetic GET request used purely as a Cache API key — never fetched.
 * The item URL keys the strip and the freshness stamp invalidates it on the
 * next successful source refresh, so embedding rows are re-read only on a
 * cache miss. */
function relatedCacheRequest(itemUrl: string, freshness: string): Request {
  const raw = `related:v1:${itemUrl} ${freshness}`;
  const url = `https://signal-internal.invalid/related-cache?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

/**
 * The data backing a given (source filter, search query, page) is fixed
 * until the next source refresh, so the full JSON response can be cached
 * as-is — unlike /api/personalize there's no per-request LLM step to avoid,
 * caching here is just sparing D1 the same paginated read on every poll.
 *
 * The cache key includes latestSuccessAt so it naturally invalidates
 * whenever the underlying sources next refresh (see personalize's same
 * pattern) — no manual purge needed, and `generated_at` in the cached body
 * reflects when that snapshot was actually produced.
 */
async function handleItemsApi(
  url: URL,
  env: Env,
  repo: D1Repository,
  request: Request,
): Promise<Response> {
  const source = normalizeSource(url.searchParams.get("source") ?? "");
  const searchQuery = normalizeSearchQuery(url.searchParams.get("q") ?? "");
  const sort = normalizeFeedSort(url.searchParams.get("sort"));
  const mode = normalizeSearchMode(url.searchParams.get("mode"));
  const selectedSources = normalizeSourceList(
    url.searchParams.get("sources") ?? "",
  );
  let limit = parsePositiveInt(url.searchParams.get("limit"), PAGE_SIZE);
  if (limit > 100) limit = 100;
  const offset = parseNonNegativeInt(url.searchParams.get("offset"), 0);
  const querySource = source === "all" ? "" : source;

  const states = await repo.listSourceStates();
  const freshness = latestSuccessAt(states, querySource, selectedSources);
  const cacheRequest = itemsCacheRequest({
    source: querySource,
    sources: selectedSources,
    query: searchQuery,
    sort,
    mode,
    limit,
    offset,
    freshness,
  });

  const cached = await readEdgeCache(cacheRequest);
  if (cached) return clientCacheResponse(cached);

  // The embedding call is the only metered work on this route, so only a
  // cache miss in a semantic mode consumes the rate-limit bucket; when the
  // bucket is empty the search degrades to FTS/LIKE instead of failing.
  let embedder: CloudflareEmbedder | null = null;
  if (shouldEmbedQuery(searchQuery, mode)) {
    if (
      await takeBindingRateLimit(
        env.SEARCH_RATE_LIMITER,
        rateLimitKey("search", requestClientIp(request)),
      )
    ) {
      embedder = new CloudflareEmbedder(env.AI);
    } else {
      console.warn(JSON.stringify({ event: "search_rate_limited", mode }));
    }
  }

  // An empty query, or `mode=lexical`, delegates to the original feed/LIKE
  // path inside searchFeedItems.
  const result = await searchFeedItems(repo, embedder, {
    limit,
    offset,
    source: querySource,
    sources: selectedSources,
    query: searchQuery,
    mode,
    sort,
  });
  // One structured event per degraded cache miss: `failures` distinguishes
  // FTS/D1 errors from embedder/AI failures, and paths that simply found
  // nothing report "empty". The raw query is not logged.
  if (
    searchQuery !== "" &&
    mode !== "lexical" &&
    result.ranking !== mode
  ) {
    console.warn(
      JSON.stringify({
        event: "search_degraded",
        mode,
        ranking: result.ranking,
        lexical: result.diagnostics.lexical,
        semantic: result.diagnostics.semantic,
        failures: result.diagnostics.failures,
      }),
    );
  }
  const cards = buildCards(result.items, offset);

  const payload = {
    generated_at: new Date().toISOString(),
    source,
    sources: selectedSources,
    query: searchQuery,
    sort,
    mode,
    ranking: result.ranking,
    offset,
    limit,
    has_next: result.hasNext,
    items: cardsToJson(cards),
  };
  const body = JSON.stringify(payload);
  // Without a query the request is a plain feed read, not a search: keep the
  // normal items TTL even if the caller passed a search mode.
  const cacheTtl = searchCacheTtl(
    searchQuery === "" ? "lexical" : mode,
    result.ranking,
    result.items.length,
  );
  const cacheResponse = new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${cacheTtl}`,
    },
  });
  await writeEdgeCache(cacheRequest, cacheResponse, cacheTtl);
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": PRIVATE_NO_STORE,
    },
  });
}

/**
 * The notifications dropdown's data: the latest notifications, newest first.
 * Every notification is currently a daily briefing derived from the digests
 * table; a future notification type only needs a producer added here. The
 * response is edge-cached like the notifications page — the key includes the
 * digest row count, so a briefing written by cron invalidates it without an
 * explicit purge.
 */
async function handleNotificationsApi(
  url: URL,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  if (!digestEnabled(env)) return new Response("not found", { status: 404 });

  let limit = parsePositiveInt(
    url.searchParams.get("limit"),
    NOTIFICATIONS_MENU_LIMIT,
  );
  if (limit > NOTIFICATIONS_MENU_LIMIT_MAX) {
    limit = NOTIFICATIONS_MENU_LIMIT_MAX;
  }

  const appVersion = currentAppVersion(env);
  const cacheEnabled = appVersion !== "dev";
  const stamp = await repo.latestDigestId();
  const cacheRequest = notificationsApiCacheRequest(limit, stamp, appVersion);
  if (cacheEnabled) {
    const cached = await readEdgeCache(cacheRequest);
    if (cached) return clientCacheResponse(cached);
  }

  const records = await repo.listDigests(limit, 0);
  const notifications = records.map((record, index) => {
    const id = record.id ?? index + 1;
    return {
      id,
      type: "briefing",
      title: record.body.headline,
      created_at: record.createdAt,
      href: `/notifications#briefing-${id}`,
    };
  });
  const body = JSON.stringify({ notifications });
  const clientHeaders = {
    "Content-Type": "application/json",
    "Cache-Control": PRIVATE_NO_STORE,
  };
  if (!cacheEnabled) return new Response(body, { headers: clientHeaders });
  const cacheResponse = new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${NOTIFICATIONS_CACHE_TTL_SECONDS}`,
    },
  });
  await writeEdgeCache(
    cacheRequest,
    cacheResponse,
    NOTIFICATIONS_CACHE_TTL_SECONDS,
  );
  return new Response(body, { headers: clientHeaders });
}

/** Synthetic GET request used purely as a Cache API key — never fetched. */
function notificationsApiCacheRequest(
  limit: number,
  stamp: number,
  appVersion: string,
): Request {
  const raw = `notifications:v2:${limit}|${stamp}|${appVersion}`;
  const url = `https://signal-internal.invalid/notifications-cache?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

/**
 * Server-rendered notifications list, newest first. Gated only by the server
 * flag. Entries expand with native `<details>`, so the page needs no client
 * JavaScript to read; the filter chip row currently offers only the daily
 * briefings type.
 */
async function handleNotifications(
  url: URL,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  if (!digestEnabled(env)) return new Response("not found", { status: 404 });

  const typeFilter = normalizeNotificationType(url.searchParams.get("type"));
  const offset = parseNonNegativeInt(url.searchParams.get("offset"), 0);
  const appVersion = currentAppVersion(env);
  const cacheEnabled = appVersion !== "dev";
  const stamp = await repo.latestDigestId();
  const cacheRequest = notificationsCacheRequest(
    typeFilter,
    offset,
    stamp,
    appVersion,
  );
  if (cacheEnabled) {
    const cached = await readEdgeCache(cacheRequest);
    if (cached) return clientCacheResponse(cached);
  }

  const { entries, hasOlder } = await loadNotificationEntries(repo, offset);
  const [inlineCss, themeInitScript, notificationsScriptUrl] =
    await Promise.all([
      loadInlineAsset(env, "/static/style.css"),
      loadInlineAsset(env, "/static/theme-init.js"),
      resolveAssetUrl(env, "/static/notifications.js"),
    ]);
  const { nonce, cspHeaders } = await htmlSecurityHeaders(env, themeInitScript);
  const html = renderNotificationsPage({
    entries,
    offset,
    pageSize: NOTIFICATIONS_PAGE_SIZE,
    hasOlder,
    typeFilter,
    currentYear: new Date().getUTCFullYear(),
    canonicalUrl: `${url.origin}${url.pathname}${url.search}`,
    appVersion,
    inlineCss,
    themeInitScript,
    notificationsScriptUrl,
    nonce,
  });
  const clientHeaders = withHeaders(cspHeaders, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": PRIVATE_NO_STORE,
  });
  if (!cacheEnabled) return new Response(html, { headers: clientHeaders });
  const cacheResponse = new Response(html, {
    headers: withHeaders(cspHeaders, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": `public, max-age=${NOTIFICATIONS_CACHE_TTL_SECONDS}`,
    }),
  });
  await writeEdgeCache(
    cacheRequest,
    cacheResponse,
    NOTIFICATIONS_CACHE_TTL_SECONDS,
  );
  return new Response(html, { headers: clientHeaders });
}

/** Synthetic GET request used purely as a Cache API key — never fetched. */
function notificationsCacheRequest(
  typeFilter: string,
  offset: number,
  stamp: number,
  appVersion: string,
): Request {
  const raw = `notifications:v2:${typeFilter}|${offset}|${stamp}|${appVersion}`;
  const url = `https://signal-internal.invalid/notifications-page-cache?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

/**
 * JSON fragment behind the notifications page's View more button: the next
 * page of entries, already rendered and escaped, plus enough state for the
 * client to decide whether to keep the button. Appending in place keeps
 * paging off the navigation stack, matching the feed's View more control.
 */
async function handleNotificationsList(
  url: URL,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  if (!digestEnabled(env)) return new Response("not found", { status: 404 });

  const typeFilter = normalizeNotificationType(url.searchParams.get("type"));
  const offset = parseNonNegativeInt(url.searchParams.get("offset"), 0);
  const appVersion = currentAppVersion(env);
  const cacheEnabled = appVersion !== "dev";
  const stamp = await repo.latestDigestId();
  const cacheRequest = notificationsListCacheRequest(
    typeFilter,
    offset,
    stamp,
    appVersion,
  );
  if (cacheEnabled) {
    const cached = await readEdgeCache(cacheRequest);
    if (cached) return clientCacheResponse(cached);
  }

  const { entries, hasOlder } = await loadNotificationEntries(repo, offset);
  const body = JSON.stringify({
    html: renderNotificationEntries(entries),
    count: entries.length,
    hasOlder,
  });
  const clientHeaders = {
    "Content-Type": "application/json",
    "Cache-Control": PRIVATE_NO_STORE,
  };
  if (!cacheEnabled) return new Response(body, { headers: clientHeaders });
  const cacheResponse = new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${NOTIFICATIONS_CACHE_TTL_SECONDS}`,
    },
  });
  await writeEdgeCache(
    cacheRequest,
    cacheResponse,
    NOTIFICATIONS_CACHE_TTL_SECONDS,
  );
  return new Response(body, { headers: clientHeaders });
}

/** Synthetic GET request used purely as a Cache API key — never fetched. */
function notificationsListCacheRequest(
  typeFilter: string,
  offset: number,
  stamp: number,
  appVersion: string,
): Request {
  const raw = `notifications-list:v2:${typeFilter}|${offset}|${stamp}|${appVersion}`;
  const url = `https://signal-internal.invalid/notifications-list-cache?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

/** The only notification type today is the daily briefing, so an absent or
 * unknown filter falls back to it. `all` is reserved for when more types
 * exist. */
function normalizeNotificationType(raw: string | null): string {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (trimmed === "all") return "all";
  return NOTIFICATION_TYPES.has(trimmed) ? trimmed : "briefing";
}

/** Loads one page of briefing entries and resolves their citations in one
 * batched lookup; shared by the page and the View more fragment. Fetches one
 * extra row to derive hasOlder without a COUNT(*) over the digests table. */
async function loadNotificationEntries(
  repo: D1Repository,
  offset: number,
): Promise<{ entries: BriefingEntryData[]; hasOlder: boolean }> {
  const records = await repo.listDigests(NOTIFICATIONS_PAGE_SIZE + 1, offset);
  const pageRecords = records.slice(0, NOTIFICATIONS_PAGE_SIZE);
  const items = await repo.findItemsByKeys(
    pageRecords.flatMap((record) =>
      record.body.bullets.flatMap((bullet) => bullet.itemKeys),
    ),
  );
  return {
    entries: pageRecords.map((record, index) => ({
      id: record.id ?? offset + index,
      createdAt: record.createdAt,
      headline: record.body.headline,
      bullets: resolveDigestHistory(record.body, items),
    })),
    hasOlder: records.length > NOTIFICATIONS_PAGE_SIZE,
  };
}

// The home page inlines style.css and theme-init.js so first paint doesn't
// wait on render-blocking requests. Both are read once per isolate from the
// ASSETS binding (the files stay the single source of truth) and reused by
// every subsequent render.
const inlineAssetCache = new Map<string, Promise<string>>();

// The bundled RSS glyph, read once per isolate for the feed-icon route's
// upstream-failure fallback.
let fallbackFeedIconBytes: Promise<ArrayBuffer> | null = null;

function loadFallbackIcon(env: Env): Promise<ArrayBuffer> {
  fallbackFeedIconBytes ??= env.ASSETS.fetch(
    `https://signal-internal.invalid${FEED_FALLBACK_ICON}`,
  )
    .then((response) => {
      if (!response.ok) {
        throw new Error(
          `asset ${FEED_FALLBACK_ICON} returned ${response.status}`,
        );
      }
      return response.arrayBuffer();
    })
    .catch((error) => {
      fallbackFeedIconBytes = null;
      throw error;
    });
  return fallbackFeedIconBytes;
}

// Content-hashed browser asset names, read once per isolate from the
// generated static/manifest.json. A checkout without a build has no manifest;
// every lookup then falls back to the unhashed filename, which still exists.
type AssetManifest = Readonly<Record<string, string>>;

let assetManifestPromise: Promise<AssetManifest> | null = null;

function loadAssetManifest(env: Env): Promise<AssetManifest> {
  assetManifestPromise ??= readAssetManifest(env).catch(() => {
    // A transient Assets failure must not degrade every later render for the
    // life of the isolate; retry on the next request.
    assetManifestPromise = null;
    return {};
  });
  return assetManifestPromise;
}

async function readAssetManifest(env: Env): Promise<AssetManifest> {
  const response = await env.ASSETS.fetch(
    "https://signal-internal.invalid/static/manifest.json",
  );
  if (!response.ok) return {};
  try {
    const parsed: unknown = await response.json();
    return isAssetManifest(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isAssetManifest(value: unknown): value is AssetManifest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every((entry) => typeof entry === "string");
}

/** Maps "/static/app.js" to its content-hashed sibling from the manifest, or
 * returns the path unchanged when the manifest has no entry for it. */
function resolveAssetPath(manifest: AssetManifest, path: string): string {
  const name = path.startsWith("/static/")
    ? path.slice("/static/".length)
    : path;
  const hashed = manifest[name];
  return hashed ? `/static/${hashed}` : path;
}

async function resolveAssetUrl(env: Env, path: string): Promise<string> {
  return resolveAssetPath(await loadAssetManifest(env), path);
}

async function loadInlineAsset(env: Env, path: string): Promise<string> {
  const resolved = resolveAssetPath(await loadAssetManifest(env), path);
  let pending = inlineAssetCache.get(resolved);
  if (!pending) {
    pending = env.ASSETS.fetch(`https://signal-internal.invalid${resolved}`)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`asset ${resolved} returned ${response.status}`);
        }
        return response.text();
      })
      .catch((error) => {
        inlineAssetCache.delete(resolved);
        throw error;
      });
    inlineAssetCache.set(resolved, pending);
  }
  return pending;
}

/** Synthetic GET request used purely as a Cache API key — never fetched.
 * `.invalid` is reserved by RFC 2606 for exactly this kind of placeholder
 * use, so it's guaranteed not to collide with a real host. The raw query
 * string is part of the key because it drives source/search filters and the
 * canonical URL; APP_VERSION invalidates the cache across deploys. */
function homeCacheRequest(url: URL, appVersion: string): Request {
  const raw = `home:v1:${url.origin}${url.pathname}${url.search}|${appVersion}`;
  const cacheUrl = `https://signal-internal.invalid/home-cache?k=${encodeURIComponent(raw)}`;
  return new Request(cacheUrl, { method: "GET" });
}

// @cloudflare/workers-types omits the runtime's `expirationTtl` put option, so
// declare the small Cache surface used here.
interface EdgeCache {
  match(request: Request): Promise<Response | null | undefined>;
  put(
    request: Request,
    response: Response,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

function defaultEdgeCache(): EdgeCache {
  return caches.default;
}

async function readEdgeCache(cacheRequest: Request): Promise<Response | null> {
  try {
    return (await defaultEdgeCache().match(cacheRequest)) ?? null;
  } catch {
    // Cache API is best-effort — any failure here is just a cache miss,
    // never an error.
    return null;
  }
}

async function writeEdgeCache(
  cacheRequest: Request,
  response: Response,
  expirationTtl?: number,
): Promise<void> {
  try {
    const cache = defaultEdgeCache();
    if (expirationTtl) {
      await cache.put(cacheRequest, response, { expirationTtl });
    } else {
      await cache.put(cacheRequest, response);
    }
  } catch {
    // Same as above — a failed write just means the next request re-queries D1.
  }
}

/**
 * Client sends only interests (plus the currently-active source filter and
 * normal limit/offset paging); the candidate pool and final ordering are
 * entirely server-decided — the client never supplies item ids.
 *
 * Retrieve-then-rerank: items are embedded once at ingestion time (see
 * core/service.ts's refreshOne), so the request-time path only embeds the
 * interests string and sorts the pool by cosine similarity
 * (core/personalize/similarity.ts) — no LLM call needed for this step, and
 * it's robust to paraphrased interests in a way a literal cache-key string
 * match isn't. The LLM ranker then runs only as an optional "polish" pass
 * over the SIGNAL_PERSONALIZE_POLISH_POOL_SIZE candidates (default 30,
 * 0 disables it) instead of the whole candidate pool. Candidate selection
 * reserves PAGE_SIZE slots for the newest items (selectCandidates), so a
 * freshly ingested story is actually considered by the ranker rather than
 * always being appended after the polished block.
 *
 * The polish step is only ever consulted for the *first* page request for a
 * given (interests, source filter, source-data freshness) combination — the
 * resulting ranked order is cached via the platform Cache API, keyed so it
 * naturally invalidates whenever the underlying sources next refresh (see
 * latestSuccessAt). Every page request — including the first — re-fetches
 * fresh item rows from D1 and reorders them according to that ranking, so
 * pagination never re-invokes the model and item content (title/score/etc.)
 * is never served stale from the cache, only the ordering is.
 *
 * `personalization` in the response tells the client which tier was
 * actually served: "llm" (similarity + LLM polish both succeeded),
 * "similarity" (similarity ranking served on its own — polish disabled, or
 * it failed but similarity is still a real personalized order, unlike
 * yesterday's flat chronological fallback), or "none" (interests embedding
 * itself failed, or the pool was empty — chronological order, same as
 * before). Only "none" is cached as a non-result (not cached at all), so
 * the next request retries rather than being stuck there.
 */
async function handlePersonalize(
  request: Request,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const { interests, source, sources, limit, offset } =
    parsePersonalizeBody(body);
  if (interests === "") {
    return Response.json({ error: "interests is required" }, { status: 400 });
  }

  const states = await repo.listSourceStates();
  const freshness = latestSuccessAt(states, source, sources);
  const itemsVersion = await repo.itemsVersion();
  const interestsHash = await hashInterests(interests);
  const responseCacheRequest = personalizeResponseCacheRequest(
    interestsHash,
    source,
    sources,
    limit,
    offset,
    freshness,
    itemsVersion,
  );
  const cachedResponse = await readPersonalizeResponseCache(
    responseCacheRequest,
  );
  if (cachedResponse) return cachedResponse;

  const { items: fullPool, embeddings } = await repo.listFeedItemsForRanking(
    PERSONALIZE_FULL_POOL_LIMIT,
    source,
    sources,
  );
  if (fullPool.length === 0) {
    return Response.json({
      generated_at: new Date().toISOString(),
      personalization: "none",
      has_next: false,
      items: [],
    });
  }

  const cacheRequest = personalizeCacheRequest(
    interestsHash,
    source,
    sources,
    freshness,
    itemsVersion,
  );

  const cached = await readRankedKeysCache(cacheRequest);
  let rankedKeys: string[];
  let personalization: "llm" | "similarity" | "none";
  if (cached) {
    rankedKeys = cached.rankedKeys;
    personalization = cached.personalization;
  } else {
    // Cache hits skip the AI work, so only misses consume this bucket. The
    // Cloudflare Rate Limiting binding is configured in wrangler.toml
    // (10 requests per 60s per key); see docs/RUNBOOK.md.
    if (
      !(await takeBindingRateLimit(
        env.PERSONALIZE_RATE_LIMITER,
        rateLimitKey("personalize", requestClientIp(request)),
      ))
    ) {
      console.warn(JSON.stringify({ event: "personalize_rate_limited" }));
      return Response.json(
        {
          error: "too many personalization requests",
          reason: "rate_limited",
        },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": "60",
          },
        },
      );
    }

    let interestsVector: number[] | null = null;
    try {
      const embedder = new CloudflareEmbedder(env.AI);
      const [vector] = await embedder.embed([interests]);
      interestsVector = vector ?? null;
    } catch {
      interestsVector = null;
    }

    if (interestsVector) {
      const bySimilarity = rankBySimilarity(
        fullPool,
        embeddings,
        interestsVector,
      );
      let polishPoolSize = parseNonNegativeInt(
        env.SIGNAL_PERSONALIZE_POLISH_POOL_SIZE ?? null,
        30,
      );
      if (polishPoolSize > 100) polishPoolSize = 100;

      if (polishPoolSize > 0) {
        const candidates = selectCandidates(
          bySimilarity,
          fullPool,
          polishPoolSize,
          PERSONALIZE_FRESH_CANDIDATES,
        );
        try {
          const ranker = new CloudflareLlmRanker(env.AI);
          const ranked = await ranker.rank(candidates, interests);
          if (ranked.length > 0) {
            rankedKeys = mergeRankedOrder(candidates, ranked).map(itemKey);
            personalization = "llm";
          } else {
            rankedKeys = bySimilarity.map(itemKey);
            personalization = "similarity";
          }
        } catch {
          rankedKeys = bySimilarity.map(itemKey);
          personalization = "similarity";
        }
      } else {
        rankedKeys = bySimilarity.map(itemKey);
        personalization = "similarity";
      }
      await writeRankedKeysCache(cacheRequest, { personalization, rankedKeys });
    } else {
      rankedKeys = [];
      personalization = "none";
    }
  }

  const ordered = mergeRankedKeysOrder(fullPool, rankedKeys);
  // Same collapse as the server-rendered All view: one card per story
  // cluster, while explicit source views keep every stored item.
  const collapsed = source === "" ? collapseClusterItems(ordered) : ordered;
  const page = paginate(collapsed, limit, offset);
  const hasNext = offset + page.length < collapsed.length;
  const cards = buildCards(page, offset);

  const payload = {
    generated_at: new Date().toISOString(),
    personalization,
    has_next: hasNext,
    items: cardsToJson(cards),
  };
  // "none" is a failed personalization, not a result: leave it uncached so
  // the next request retries instead of pinning chronological order.
  if (personalization !== "none") {
    await writePersonalizeResponseCache(
      responseCacheRequest,
      JSON.stringify(payload),
    );
  }
  return Response.json(payload);
}

function parsePersonalizeBody(body: unknown): {
  interests: string;
  source: string;
  sources: string[];
  limit: number;
  offset: number;
} {
  const record =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const interests = normalizeInterests(record.interests);
  const source = normalizeSource(
    typeof record.source === "string" ? record.source : "",
  );
  const querySource = source === "all" ? "" : source;
  const rawSources = Array.isArray(record.sources)
    ? record.sources
        .filter((value): value is string => typeof value === "string")
        .join(",")
    : "";
  const sources = querySource === "" ? normalizeSourceList(rawSources) : [];
  let limit = parsePositiveInt(bodyNumberAsString(record.limit), PAGE_SIZE);
  if (limit > 100) limit = 100;
  const offset = parseNonNegativeInt(bodyNumberAsString(record.offset), 0);
  return { interests, source: querySource, sources, limit, offset };
}

function bodyNumberAsString(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value;
  return null;
}

function normalizeInterests(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, MAX_INTERESTS_LENGTH);
}

/** Hashes free-text interests so raw user input never becomes a cache key. */
async function hashInterests(interests: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(interests),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Synthetic GET request used purely as a Cache API key — never fetched.
 * `.invalid` is reserved by RFC 2606 for exactly this kind of placeholder
 * use, so it's guaranteed not to collide with a real host. */
function personalizeCacheRequest(
  interestsHash: string,
  source: string,
  sources: string[],
  freshness: string,
  itemsVersion: number,
): Request {
  const raw = `rank:v3:${interestsHash} ${source} ${sources.join(",")} ${freshness} ${itemsVersion}`;
  const url = `https://signal-internal.invalid/personalize-rank?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

/** Synthetic Cache API key for a finished personalized page. Unlike the
 * ranking cache, this includes paging; both include the item version so
 * prune, feed removal, and embedding backfills invalidate rather than
 * serving stale item content. */
function personalizeResponseCacheRequest(
  interestsHash: string,
  source: string,
  sources: string[],
  limit: number,
  offset: number,
  freshness: string,
  itemsVersion: number,
): Request {
  const raw = `rank-response:v2:${interestsHash} ${source} ${sources.join(",")} ${limit} ${offset} ${freshness} ${itemsVersion}`;
  const url = `https://signal-internal.invalid/personalize-response?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

function defaultPersonalizeCache(): Cache {
  return caches.default;
}

interface CachedRanking {
  personalization: "llm" | "similarity";
  rankedKeys: string[];
}

async function readRankedKeysCache(
  cacheRequest: Request,
): Promise<CachedRanking | null> {
  try {
    const hit = await defaultPersonalizeCache().match(cacheRequest);
    if (!hit) return null;
    const data = (await hit.json()) as Partial<CachedRanking> | null;
    if (
      !data ||
      (data.personalization !== "llm" && data.personalization !== "similarity") ||
      !Array.isArray(data.rankedKeys)
    ) {
      return null;
    }
    return {
      personalization: data.personalization,
      rankedKeys: data.rankedKeys.filter(
        (value): value is string => typeof value === "string",
      ),
    };
  } catch {
    // Cache API is best-effort (and a documented no-op in local `wrangler
    // dev`) — any failure here is just a cache miss, never an error.
    return null;
  }
}

async function writeRankedKeysCache(
  cacheRequest: Request,
  cached: CachedRanking,
): Promise<void> {
  try {
    await defaultPersonalizeCache().put(
      cacheRequest,
      new Response(JSON.stringify(cached), {
        headers: {
          "content-type": "application/json",
          "cache-control": `max-age=${PERSONALIZE_CACHE_TTL_SECONDS}`,
        },
      }),
    );
  } catch {
    // Same as above — a failed write just means the next request re-ranks.
  }
}

async function readPersonalizeResponseCache(
  cacheRequest: Request,
): Promise<Response | null> {
  try {
    const hit = await defaultPersonalizeCache().match(cacheRequest);
    if (!hit) return null;
    return new Response(hit.body, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": PRIVATE_NO_STORE,
      },
    });
  } catch {
    // Best-effort, same as the ranking cache.
    return null;
  }
}

async function writePersonalizeResponseCache(
  cacheRequest: Request,
  body: string,
): Promise<void> {
  try {
    await defaultPersonalizeCache().put(
      cacheRequest,
      new Response(body, {
        headers: {
          "content-type": "application/json",
          "cache-control": `max-age=${PERSONALIZE_CACHE_TTL_SECONDS}`,
        },
      }),
    );
  } catch {
    // A failed write just means the next request recomputes the page.
  }
}

async function handleRefresh(
  env: Env,
  repo: D1Repository,
  sources: Source[],
): Promise<Response> {
  const attemptedAtIso = new Date().toISOString();
  const outcomes = await fanOutRefresh(env, sources);
  // Keep /status honest for failures that never reached an internal
  // invocation (see recordUnrecordedRefreshFailures).
  await recordUnrecordedRefreshFailures({
    outcomes,
    afterStates: await repo.listSourceStates(),
    attemptedAtIso,
    repo,
  });
  const allOk = outcomes.every((outcome) => outcome.ok);
  return Response.json({ ok: allOk, outcomes }, { status: allOk ? 200 : 502 });
}

async function handleInternalRefresh(
  request: Request,
  env: Env,
  repo: D1Repository,
  sources: Source[],
  url: URL,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!isInternalRefreshAuthorized(request, env.REFRESH_SECRET)) {
    return new Response("forbidden", { status: 403 });
  }
  const sourceKey = resolveInternalRefreshKey(
    url.pathname.slice("/internal/refresh/".length),
  );
  const source = sourceKey
    ? sources.find((s) => s.key() === sourceKey)
    : undefined;
  if (!source) return new Response("unknown source", { status: 404 });
  const config = loadConfig(env);
  const result = await refreshSourceGuarded(
    source,
    repo,
    new CloudflareEmbedder(env.AI),
    {
      poolSize: config.clusterPoolSize,
      options: {
        cosineThreshold: config.clusterCosineThreshold,
        tokenOverlapThreshold: config.clusterTokenOverlap,
      },
    },
  );
  if (result.status === "busy") {
    // The cron consumer holds the per-source lock. Report a per-source
    // outcome rather than running a second refresh that would race it.
    return Response.json({
      source: source.key(),
      ok: false,
      itemCount: 0,
      error: "refresh already in progress",
    });
  }
  if (result.outcome.ok) {
    // Queued through waitUntil and never awaited: a slow or unreachable hub
    // cannot block or fail the refresh.
    scheduleWebSubPing(env, ctx, source.key());
  }
  return Response.json(result.outcome);
}

/**
 * Manual refresh path: issues one fresh Worker invocation per source via the
 * SELF service binding, so each source's fetch+parse — especially GitHub's
 * DOM parse — gets its own 10ms CPU budget instead of sharing one
 * invocation's budget across all sources. The internal route takes the same
 * per-source lock as the Queue consumer, so this path and a cron run can
 * never refresh the same source concurrently. See docs/RUNBOOK.md.
 */
async function fanOutRefresh(
  env: Env,
  sources: Source[],
): Promise<RefreshOutcome[]> {
  const results = await Promise.allSettled(
    sources.map(async (source) => {
      const response = await env.SELF.fetch(
        `http://internal/internal/refresh/${source.key()}`,
        {
          method: "POST",
          headers: { "X-Refresh-Secret": env.REFRESH_SECRET },
        },
      );
      if (!response.ok) {
        throw new Error(
          `internal refresh for ${source.key()} returned ${response.status}`,
        );
      }
      return (await response.json()) as RefreshOutcome;
    }),
  );
  return results.map((result, i) =>
    result.status === "fulfilled"
      ? result.value
      : {
          source: sources[i]!.key(),
          ok: false,
          itemCount: 0,
          error: errorMessage(result.reason),
        },
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// User feeds API (issue #39). Feed management is instance configuration and
// deliberately unauthenticated, like POST /api/refresh: non-browser clients
// that can reach the Worker can change feeds. The same-origin check only
// stops a third-party page from mutating the instance through a visitor's
// browser; per-IP rate limits are the remaining abuse guard. Public
// deployments should gate the app at the edge (docs/RUNBOOK.md).
// URL handling shares the preview path's SSRF policy.
// ---------------------------------------------------------------------------

const FEEDS_WRITE_RATE_LIMIT_PER_MINUTE = 30;
const FEEDS_DISCOVERY_RATE_LIMIT_PER_MINUTE = 20;
const FEEDS_BODY_LIMIT_BYTES = 16_384;
const DISCOVERY_TIMEOUT_MS = 10_000;

function feedsJson(payload: unknown, status = 200): Response {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": PRIVATE_NO_STORE },
  });
}

function methodNotAllowed(allow: string): Response {
  return new Response("method not allowed", {
    status: 405,
    headers: { Allow: allow },
  });
}

function feedToJson(feed: FeedRecord) {
  return {
    id: feed.id,
    source: `feed:${feed.id}`,
    url: feed.url,
    title: feed.title,
    site_url: feed.siteUrl,
    enabled: feed.enabled,
    last_fetched_at: feed.lastFetchedAt ?? null,
    last_error: feed.lastError ?? null,
  };
}

async function handleListFeeds(repo: D1Repository): Promise<Response> {
  const feeds = await repo.listFeeds();
  return feedsJson({
    cap: MAX_FEEDS_PER_INSTANCE,
    feeds: feeds.map(feedToJson),
  });
}

async function handleAddFeed(
  request: Request,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  const allowed = await takeRateLimit(
    caches.default,
    requestClientIp(request),
    {
      namespace: "feeds-write",
      limit: FEEDS_WRITE_RATE_LIMIT_PER_MINUTE,
    },
  );
  if (!allowed) {
    return feedsJson({ error: "too many feed changes" }, 429);
  }
  if (!isSameOriginWrite(request)) {
    return feedsJson({ error: "cross-origin request rejected" }, 403);
  }
  const body = await readLimitedJsonBody(request);
  if (!body) return feedsJson({ error: "invalid JSON body" }, 400);

  const url = normalizeFeedUrl(typeof body.url === "string" ? body.url : "");
  if (!url) {
    return feedsJson({ error: "invalid feed URL", reason: "invalid_url" }, 400);
  }

  const title = normalizeFeedTitle(body.title) || feedTitleFromUrl(url);
  // The repository enforces dedupe and the cap at the write path, so the
  // outcome reflects actual inserts rather than a pre-read count.
  const outcome = await addFeedEntry(
    repo,
    { url, title, siteUrl: feedSiteUrlFromUrl(url) },
    MAX_FEEDS_PER_INSTANCE,
  );
  if (outcome.kind === "limit") {
    return feedsJson(
      {
        error: "feed limit reached",
        reason: "feed_limit",
        cap: MAX_FEEDS_PER_INSTANCE,
      },
      409,
    );
  }
  if (outcome.kind === "existing") {
    return feedsJson(
      { feed: feedToJson(outcome.feed), refresh_enqueued: false },
      200,
    );
  }

  // New feeds refresh promptly through the same one-message-per-source queue
  // the cron path uses; a send failure is surfaced to the client and the
  // next hourly run retries it.
  const enqueued = await enqueueFeedRefresh(env, outcome.feed.id);
  return feedsJson(
    {
      feed: feedToJson(outcome.feed),
      refresh_enqueued: enqueued.ok,
      ...(enqueued.ok
        ? {}
        : {
            warning:
              "Feed added, but its immediate refresh could not be queued; it will refresh on the next hourly run.",
          }),
    },
    201,
  );
}

async function handleImportOpml(
  request: Request,
  env: Env,
  repo: D1Repository,
): Promise<Response> {
  const allowed = await takeRateLimit(
    caches.default,
    requestClientIp(request),
    {
      namespace: "feeds-write",
      limit: FEEDS_WRITE_RATE_LIMIT_PER_MINUTE,
    },
  );
  if (!allowed) {
    return feedsJson({ error: "too many feed changes" }, 429);
  }
  if (!isSameOriginWrite(request)) {
    return feedsJson({ error: "cross-origin request rejected" }, 403);
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_OPML_BYTES + 1024
  ) {
    return feedsJson({ error: "OPML file too large" }, 413);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_OPML_BYTES) {
    return feedsJson({ error: "OPML file too large" }, 413);
  }

  let entries: Array<{ url: string; title: string }>;
  try {
    entries = parseOpmlFeeds(text);
  } catch (error) {
    return feedsJson(
      { error: errorMessage(error), reason: "invalid_opml" },
      400,
    );
  }

  // Counts come from the rows actually inserted; the feed list in the
  // response is re-read after the write, never a pre-import snapshot.
  const summary = await importOpmlEntries(
    repo,
    entries,
    MAX_FEEDS_PER_INSTANCE,
  );
  let enqueued = 0;
  for (const feed of summary.created) {
    if ((await enqueueFeedRefresh(env, feed.id)).ok) enqueued += 1;
  }
  return feedsJson({
    added: summary.added,
    duplicates: summary.duplicates,
    skipped: summary.skipped,
    cap: MAX_FEEDS_PER_INSTANCE,
    refresh_enqueued: enqueued,
    feeds: summary.feeds.map(feedToJson),
  });
}

async function handleDiscoverFeed(
  request: Request,
  env: Env,
): Promise<Response> {
  const allowed = await takeRateLimit(
    caches.default,
    requestClientIp(request),
    {
      namespace: "feeds-discover",
      limit: FEEDS_DISCOVERY_RATE_LIMIT_PER_MINUTE,
    },
  );
  if (!allowed) {
    return feedsJson({ error: "too many discovery requests" }, 429);
  }
  if (!isSameOriginWrite(request)) {
    return feedsJson({ error: "cross-origin request rejected" }, 403);
  }
  const body = await readLimitedJsonBody(request);
  if (!body) return feedsJson({ error: "invalid JSON body" }, 400);
  const url = normalizeFeedUrl(typeof body.url === "string" ? body.url : "");
  if (!url) {
    return feedsJson({ error: "invalid URL", reason: "invalid_url" }, 400);
  }

  let fetched: FeedFetchOutcome;
  try {
    fetched = await fetchFeedUrl(url, {
      headers: {
        Accept:
          "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/html;q=0.9, */*;q=0.5",
        "User-Agent": loadConfig(env).userAgent,
      },
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
  } catch {
    return feedsJson(
      { error: "could not fetch the URL", reason: "fetch_failed" },
      502,
    );
  }
  const { response, finalUrl } = fetched;
  if (!response.ok) {
    return feedsJson(
      { error: `upstream returned ${response.status}`, reason: "upstream_error" },
      502,
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  const document = await readLimitedText(response, MAX_DISCOVERY_BYTES);
  if (looksLikeFeedDocument(contentType, document)) {
    return feedsJson({
      feeds: [{ url: finalUrl, title: "", type: "feed" }],
    });
  }
  if (
    contentType.toLowerCase().includes("html") ||
    /<!doctype html|<html[\s>]/i.test(document.slice(0, 2048))
  ) {
    return feedsJson({ feeds: discoverFeedLinks(document, finalUrl) });
  }
  return feedsJson({ feeds: [] });
}

async function handleRemoveFeed(
  request: Request,
  repo: D1Repository,
  feedId: number,
): Promise<Response> {
  const allowed = await takeRateLimit(
    caches.default,
    requestClientIp(request),
    {
      namespace: "feeds-write",
      limit: FEEDS_WRITE_RATE_LIMIT_PER_MINUTE,
    },
  );
  if (!allowed) {
    return feedsJson({ error: "too many feed changes" }, 429);
  }
  if (!isSameOriginWrite(request)) {
    return feedsJson({ error: "cross-origin request rejected" }, 403);
  }
  // Hold the per-source refresh lock across the delete, so an in-flight
  // refresh cannot reinsert items or a sync_state row for this feed after
  // its rows are gone.
  const outcome = await removeFeedGuarded(
    repo,
    feedId,
    REFRESH_LOCK_TTL_SECONDS,
  );
  if (outcome === "busy") {
    return feedsJson(
      {
        error: "a refresh is in progress for this feed; try again",
        reason: "refresh_in_progress",
      },
      409,
    );
  }
  if (outcome === "missing") return new Response("not found", { status: 404 });
  return feedsJson({ ok: true, id: feedId });
}

async function readLimitedJsonBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  const declaredLength = Number(request.headers.get("content-length") ?? "");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > FEEDS_BODY_LIMIT_BYTES
  ) {
    return null;
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > FEEDS_BODY_LIMIT_BYTES) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Enqueues a one-off refresh for a freshly added feed. The queue consumer
 * keeps the one-source-per-invocation CPU budget and retry semantics; a
 * send failure is returned so the HTTP response can surface it (the next
 * hourly run still retries the feed). */
async function enqueueFeedRefresh(
  env: Env,
  feedId: number,
): Promise<EnqueueRefreshResult> {
  const result = await enqueueSourceRefresh(
    (message) => env.REFRESH_QUEUE.send(message),
    `feed:${feedId}`,
  );
  if (!result.ok) {
    console.warn(
      JSON.stringify({
        event: "feed_refresh_enqueue_failed",
        feed_id: feedId,
        error: result.error ?? "",
      }),
    );
  }
  return result;
}

function normalizeSource(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "all") return "all";
  return isKnownSourceKey(trimmed) ? trimmed : "all";
}

function normalizeSourceList(raw: string): string[] {
  if (raw.trim() === "") return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const normalized = normalizeSource(part);
    if (normalized === "all" || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function normalizeSearchQuery(raw: string): string {
  return raw.trim().split(/\s+/).filter(Boolean).join(" ");
}

function normalizeFeedSort(raw: string | null): FeedSort {
  return raw === "momentum" ? "momentum" : "date";
}

/** Search mode is opt-in: an absent or unknown value keeps the historical
 * LIKE behaviour, and the web client asks for `hybrid` explicitly. */
function normalizeSearchMode(raw: string | null): SearchMode {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (trimmed === "semantic" || trimmed === "hybrid") return trimmed;
  return "lexical";
}

function normalizeProtocolAction(raw: string | null): {
  source: string;
  query: string;
} {
  if (!raw || raw.trim() === "") {
    return { source: "", query: "" };
  }

  try {
    const url = new URL(raw);
    if (url.protocol !== "web+signal:") {
      return { source: "", query: "" };
    }

    if (url.hostname === "source") {
      return {
        source: decodeURIComponent(url.pathname.replace(/^\//, "")),
        query: "",
      };
    }

    if (url.hostname === "search") {
      return {
        source: "",
        query: decodeURIComponent(url.pathname.replace(/^\//, "")).replace(
          /\+/g,
          " ",
        ),
      };
    }
  } catch {
    return { source: "", query: "" };
  }

  return { source: "", query: "" };
}

function buildSourceFilters(
  current: string,
  sources: Source[],
  staleSources: ReadonlySet<string> = new Set(),
) {
  const defs = [
    {
      key: "all",
      label: "For You",
      iconPath: undefined as string | undefined,
    },
    ...sources.map((source) => ({
      key: source.key(),
      label: source.label(),
      iconPath: sourceIconPath(source),
    })),
  ];
  return defs.map((item) => ({
    ...item,
    active: item.key === current,
    stale: item.key !== "all" && staleSources.has(item.key),
  }));
}

/** The registry handed to the client so it can rebuild the filter bar and
 * Settings source toggles without a second request (app.js reads it from
 * body[data-source-registry]). */
function sourceRegistry(sources: Source[]) {
  return sources.map((source) => ({
    key: source.key(),
    label: source.label(),
    iconPath: sourceIconPath(source),
  }));
}

function buildEmptyMessage(
  source: string,
  searchQuery: string,
  sources: Source[],
): string {
  if (searchQuery !== "") {
    return source !== "" && source !== "all"
      ? `No matches found in ${sourceLabel(source, sources)}. Try a different query.`
      : "No matches found. Try a different query.";
  }
  return source !== "" && source !== "all"
    ? `No items found in ${sourceLabel(source, sources)} right now.`
    : "No items yet. The scheduler will populate the feed automatically.";
}

function sourceLabel(source: string, sources: Source[]): string {
  return (
    sources.find((candidate) => candidate.key() === source)?.label() ??
    "this source"
  );
}

function parsePositiveInt(raw: string | null, fallback: number): number {
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) || parsed < 1 ? fallback : parsed;
}

function parseNonNegativeInt(raw: string | null, fallback: number): number {
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) || parsed < 0 ? fallback : parsed;
}
