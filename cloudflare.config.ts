import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "boring-signal",
    compatibilityDate: "2025-01-01",
    entrypoint: "platforms/cloudflare/src/index.ts",
    // Explicit (not relying on the workers.dev-matching default) so PR preview
    // uploads (.github/workflows/preview-cloudflare.yml, `cf workers versions
    // create --preview-alias`) always get a reachable *.workers.dev URL.
    previewUrls: true,
    observability: {
      enabled: true,
    },
    // Hourly, UTC. Asia/Ho_Chi_Minh (UTC+7, no DST) hourly wall-clock boundaries
    // are the same instants as UTC hourly wall-clock boundaries, so no offset
    // math is needed (see docs/RUNBOOK.md).
    //
    // A second cron entry for the weekly prune was tried and reverted —
    // Cloudflare's schedules API rejected the multi-cron deploy (see
    // platforms/cloudflare/src/index.ts's isWeeklyPruneWindow and
    // docs/RUNBOOK.md). The hourly trigger does double duty instead:
    // scheduled() checks the wall-clock on every firing.
    triggers: [
      triggers.scheduled({
        schedule: "0 * * * *",
      }),
      // One message per invocation: every source keeps its own CPU budget,
      // exactly like the per-source SELF fan-out this replaces.
      //
      // The handler retries a failing source up to REFRESH_MAX_ATTEMPTS (3)
      // deliveries before explicitly dead-lettering it; maxRetries is the
      // safety net for an unexpected thrown handler.
      triggers.queue({
        deadLetterQueue: "boring-signal-refresh-dlq",
        maxBatchSize: 1,
        maxBatchTimeout: 1,
        maxRetries: 3,
        name: "boring-signal-refresh",
      }),
    ],
    env: {
      // Overridden at deploy/upload time by setting the APP_VERSION env var:
      // the deploy workflow uses the short commit SHA, PR/branch previews
      // use "pr-<n>-<sha>" or "branch-<sha>", and local runs keep "dev".
      APP_VERSION: bindings.text(process.env.APP_VERSION ?? "dev"),
      SIGNAL_ITEMS_PER_SOURCE: bindings.text("20"),
      SIGNAL_USER_AGENT: bindings.text("signal/0.1"),
      // Per-source row cap enforced by the weekly prune step of the
      // maintenance Workflow (see platforms/cloudflare/src/index.ts's
      // isWeeklyPruneWindow and docs/RUNBOOK.md) — keeps the items table, and
      // every full-table-scan query against it, bounded as more sources are
      // added.
      SIGNAL_MAX_ITEMS_PER_SOURCE: bindings.text("1000"),
      // Size of the candidate pool the "For You" LLM polish pass sees per
      // /api/personalize call (0 disables the LLM polish pass, serving
      // similarity order on its own) — bounds prompt size and Workers AI
      // cost. The newest PAGE_SIZE items are always included so fresh content
      // is actually ranked; the remaining slots are filled from the top
      // similarity hits. See platforms/cloudflare/src/index.ts's
      // handlePersonalize and platforms/cloudflare/src/embedder.ts.
      SIGNAL_PERSONALIZE_POLISH_POOL_SIZE: bindings.text("30"),
      // Story clustering (core/personalize/cluster.ts): each per-source
      // refresh compares its snapshot against the most recently seen items
      // and merges only when BOTH signals clear their thresholds. The pool
      // size bounds the refresh invocation's CPU; false merges are worse than
      // duplicates, so keep the thresholds high.
      SIGNAL_CLUSTER_POOL_SIZE: bindings.text("150"),
      SIGNAL_CLUSTER_COSINE_THRESHOLD: bindings.text("0.86"),
      SIGNAL_CLUSTER_TOKEN_OVERLAP: bindings.text("0.5"),
      // Workers AI Markdown Conversion fallback for previews the built-in
      // extractor can't read (PDFs/Office documents, JavaScript shells,
      // truncated bodies). Set to "false" to disable it without a code change.
      SIGNAL_AI_PREVIEW_FALLBACK: bindings.text("true"),
      // Browser Run fallback for HTML pages that still have no readable
      // content after the static extractor and AI fallback. Runs only on a
      // preview cache miss and is cached for 30 minutes. Set to "false" to
      // disable it.
      SIGNAL_BROWSER_PREVIEW_FALLBACK: bindings.text("true"),
      // Daily AI briefing: one batched Workers AI call per refresh window
      // (never per visitor), stored in D1 and surfaced through the header
      // notifications dropdown and the /notifications page. Set to "false" to
      // disable generation and hide the header bell. See
      // platforms/cloudflare/src/digestGenerator.ts.
      SIGNAL_AI_DIGEST: bindings.text("true"),
      // Preview-panel AI summary: one Workers AI call per article per seven
      // days, stored in D1 and rendered as Markdown blocks above the article.
      // Set to "false" to reject GET /api/summary and hide the panel button.
      // See platforms/cloudflare/src/summarizer.ts.
      SIGNAL_AI_SUMMARIZE: bindings.text("true"),
      // Content Security Policy rollout. "true" (default) sends the policy as
      // Content-Security-Policy-Report-Only so violations appear in the
      // console without blocking; flip to "false" to enforce it. See
      // docs/RUNBOOK.md.
      SIGNAL_CSP_REPORT_ONLY: bindings.text("true"),
      // Trusted Types is report-only until the vendored Mermaid/DOMPurify DOM
      // code is migrated; first-party DOM sinks already use the "signal"
      // policy. Set to "false" to stop emitting the Trusted Types report-only
      // policy.
      SIGNAL_TRUSTED_TYPES_REPORT_ONLY: bindings.text("true"),
      // WebSub: set both to advertise the hub in every published feed and
      // ping it best-effort after each successful refresh.
      // SIGNAL_WEBSUB_HUB must be https. SIGNAL_PUBLIC_URL supplies the
      // absolute topic URLs for the ping (the cron path has no request
      // origin). Either one unset disables advertising and pings. See
      // platforms/cloudflare/src/webSub.ts and docs/RUNBOOK.md.
      // SIGNAL_WEBSUB_HUB: bindings.text("https://hub.example/"),
      // SIGNAL_PUBLIC_URL: bindings.text("https://signal.boringcode.dev"),
      // Source health (#55): freshness SLO per source in hours, as
      // source=hours pairs. The defaults in core/health.ts are 2h for Hacker
      // News and GitHub (hourly feeds) and 26h for Hugging Face daily papers
      // (one-hour grace over the daily window). Drives /status and the feed's
      // stale filter badges.
      SIGNAL_MAX_STALENESS_HOURS: bindings.text(
        "hackernews=2,github=2,huggingface=26",
      ),
      // Consecutive failed refreshes before a health transition also logs an
      // alert-level `source_health_alert` event. See docs/RUNBOOK.md.
      SIGNAL_HEALTH_FAILURE_ALERT_THRESHOLD: bindings.text("3"),
      // Full-text read-later archive (issue #48), stored in D1 scoped to the
      // client's sync key hash. One archived article's JSON must fit
      // SIGNAL_SAVED_MAX_ARTICLE_BYTES; a key keeps at most
      // SIGNAL_SAVED_MAX_ITEMS articles and SIGNAL_SAVED_MAX_BYTES total,
      // evicting the oldest archives first. See core/saved.ts and
      // docs/RUNBOOK.md.
      SIGNAL_SAVED_MAX_ARTICLE_BYTES: bindings.text("131072"),
      SIGNAL_SAVED_MAX_ITEMS: bindings.text("200"),
      SIGNAL_SAVED_MAX_BYTES: bindings.text("16777216"),
      // Migrations live in platforms/cloudflare/migrations/ and are applied
      // with `cf d1 migrations apply <database-id> --dir
      // platforms/cloudflare/migrations` (see the db:migrate:* package
      // scripts).
      DB: bindings.d1({
        name: "boring-signal",
        id: "085fdcd6-5e07-475c-979f-b89c7add0bc1",
      }),
      // Self-binding used by the manual refresh path (POST /api/refresh) to
      // fan out per-source refreshes as fresh Worker invocations (see
      // docs/RUNBOOK.md) rather than self-fetching over the public internet,
      // which would require hardcoding a hostname.
      SELF: bindings.worker({
        worker: "boring-signal",
      }),
      // Cron refresh fan-out. scheduled() publishes one message per source;
      // the queue() handler consumes it in a fresh invocation per message and
      // retries failures. Workers Free allows 10K queue operations/day and
      // fixes message retention at 24h. Both queues must exist before
      // `cf deploy` — it does not create them. See docs/DEPLOYMENT.md.
      REFRESH_QUEUE: bindings.queue({
        name: "boring-signal-refresh",
      }),
      // Dead-letter queue for malformed messages and sources that exhaust
      // their retry budget. Nothing consumes it; inspect its backlog from the
      // dashboard.
      REFRESH_DLQ: bindings.queue({
        name: "boring-signal-refresh-dlq",
      }),
      // Post-refresh maintenance. The Queue consumer starts one instance per
      // completed cron run (weekly prune -> embedding backfill -> digest); see
      // platforms/cloudflare/src/maintenanceWorkflow.ts. Workflows bills per
      // step, so each run stays at 2-3 steps.
      MAINTENANCE_WORKFLOW: bindings.workflow({
        name: "boring-signal-maintenance",
        worker: "boring-signal",
        exportName: "MaintenanceWorkflow",
      }),
      // Workers AI binding for the "For You" personalization ranker (see
      // platforms/cloudflare/src/llmRanker.ts). First-party binding — no
      // secret to provision; 10,000 Neurons/day free allocation.
      AI: bindings.ai({}),
      // Browser Run binding for the JavaScript-rendered preview fallback (see
      // platforms/cloudflare/src/browserPreviewFallback.ts). Workers Free
      // includes 10 browser-minutes/day and one Quick Action request per 10
      // seconds.
      BROWSER: bindings.browser({}),
      // Cloudflare Rate Limiting bindings for the expensive cache-miss routes
      // (platforms/cloudflare/src/rateLimitBinding.ts). Replaces the per-colo
      // Cache API limiter on /api/preview, /api/personalize, and
      // semantic/hybrid /api/items search; sync and MCP keep the Cache API
      // limiter because they only touch D1. Counters are maintained by
      // Cloudflare per location and are eventually consistent, so these are
      // abuse speed bumps, not a strict global quota — add a zone-level WAF
      // rate limiting rule for a hard limit (docs/RUNBOOK.md). `period` only
      // accepts 10 or 60; namespace values must stay unique per account.
      PREVIEW_RATE_LIMITER: bindings.rateLimit({
        namespace: "1001",
        simple: {
          limit: 20,
          period: 60,
        },
      }),
      PERSONALIZE_RATE_LIMITER: bindings.rateLimit({
        namespace: "1002",
        simple: {
          limit: 10,
          period: 60,
        },
      }),
      // Only a cache miss on a semantic/hybrid /api/items search embeds the
      // query (one Workers AI call), so this bucket guards exactly that path;
      // when it is exhausted the search degrades to lexical instead of
      // failing. The client debounces typing and requires two characters, so
      // a human search session stays well under the limit.
      SEARCH_RATE_LIMITER: bindings.rateLimit({
        namespace: "1003",
        simple: {
          limit: 30,
          period: 60,
        },
      }),
      // Preview-panel summaries spend Workers AI neurons only when no fresh
      // D1 row exists. Repeat clicks on the same article within seven days
      // never reach the limiter because the cached path returns first.
      SUMMARY_RATE_LIMITER: bindings.rateLimit({
        namespace: "1004",
        simple: {
          limit: 10,
          period: 60,
        },
      }),
      ASSETS: bindings.assets(),
    },
    exports: {
      MaintenanceWorkflow: exports.workflow({
        name: "boring-signal-maintenance",
      }),
    },
  },
});
