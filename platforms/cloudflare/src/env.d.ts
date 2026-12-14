export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Service binding to this same Worker - used by the manual refresh path
   * to fan out per-source refreshes as fresh invocations (fresh 10ms CPU
   * budget each), instead of a public-internet self-fetch that would need a
   * known hostname. */
  SELF: Fetcher;
  /** Producer for the cron refresh fan-out; the same Worker consumes it. */
  REFRESH_QUEUE: Queue<unknown>;
  /** Dead-letter queue for malformed or repeatedly failing refresh
   * messages. No consumer - inspect it from the dashboard/API. */
  REFRESH_DLQ: Queue<unknown>;
  /** Post-refresh maintenance Workflow (weekly prune -> embedding backfill
   * -> digest). */
  MAINTENANCE_WORKFLOW: Workflow<{ runId: number; prune: boolean }>;
  /** Workers AI binding backing the "For You" LlmRanker - see
   * platforms/cloudflare/src/llmRanker.ts. No secret needed. */
  AI: Ai;
  /** Browser Run binding backing the JavaScript-rendered preview fallback. */
  BROWSER: BrowserRun;
  /** Cloudflare Rate Limiting bindings for the expensive cache-miss routes
   * (worker.env in cloudflare.config.ts). Counters are per Cloudflare
   * location; see platforms/cloudflare/src/rateLimitBinding.ts. */
  PREVIEW_RATE_LIMITER: RateLimit;
  PERSONALIZE_RATE_LIMITER: RateLimit;
  /** Buckets summary generation only (never D1 cache hits). */
  SUMMARY_RATE_LIMITER: RateLimit;
  /** Buckets cache-miss semantic/hybrid search embedding calls only. */
  SEARCH_RATE_LIMITER: RateLimit;
  REFRESH_SECRET: string;
  APP_VERSION?: string;
  SIGNAL_ITEMS_PER_SOURCE?: string;
  SIGNAL_USER_AGENT?: string;
  SIGNAL_MAX_ITEMS_PER_SOURCE?: string;
  /** Size of the top-similarity slice the LLM polishes per /api/personalize
   * call - 0 disables the LLM polish pass entirely, serving the
   * embedding-similarity order on its own. See src/index.ts's
   * handlePersonalize. */
  SIGNAL_PERSONALIZE_POLISH_POOL_SIZE?: string;
  /** Story clustering knobs (see core/personalize/cluster.ts): the recent
   * pool size each refresh compares against, the minimum embedding cosine,
   * and the minimum title-token Jaccard overlap. Defaults: 150, 0.86, 0.5. */
  SIGNAL_CLUSTER_POOL_SIZE?: string;
  SIGNAL_CLUSTER_COSINE_THRESHOLD?: string;
  SIGNAL_CLUSTER_TOKEN_OVERLAP?: string;
  /** Set to "false" to disable the Workers AI toMarkdown fallback for
   * non-HTML and empty/truncated article previews. */
  SIGNAL_AI_PREVIEW_FALLBACK?: string;
  /** Set to "false" to disable the Browser Run fallback for JavaScript-
   * rendered HTML previews. */
  SIGNAL_BROWSER_PREVIEW_FALLBACK?: string;
  /** Set to "false" to disable the daily AI briefing: no Workers AI digest
   * generation in the refresh path, and the notification routes return 404
   * so the header bell is not rendered. See src/digestGenerator.ts. */
  SIGNAL_AI_DIGEST?: string;
  /** "false" disables the preview panel's one-click AI summary: no
   * Workers AI generation and `GET /api/summary` returns 404, so the button
   * is not rendered. See src/summarizer.ts. */
  SIGNAL_AI_SUMMARIZE?: string;
  /** "true" (default) serves the CSP as Content-Security-Policy-Report-Only;
   * "false" enforces it. See docs/RUNBOOK.md. */
  SIGNAL_CSP_REPORT_ONLY?: string;
  /** "true" (default) adds the Trusted Types report-only policy. */
  SIGNAL_TRUSTED_TYPES_REPORT_ONLY?: string;
  /** WebSub hub URL (https). When set, the RSS/Atom/JSON feeds advertise it
   * and each successful refresh pings it best-effort. Unset disables both.
   * See src/webSub.ts and docs/RUNBOOK.md. */
  SIGNAL_WEBSUB_HUB?: string;
  /** Public origin used to build the topic URLs in a WebSub publish ping
   * (e.g. https://signal.boringcode.dev). Required when SIGNAL_WEBSUB_HUB is
   * set; the cron path has no request origin. */
  SIGNAL_PUBLIC_URL?: string;
  /** Freshness SLO overrides in hours, comma-separated source=hours pairs
   * (for example "hackernews=3,github=2,huggingface=26"). Defaults live in
   * core/health.ts: 2h for Hacker News and GitHub, 26h for Hugging Face. */
  SIGNAL_MAX_STALENESS_HOURS?: string;
  /** Consecutive failed refreshes before a health transition also logs an
   * alert-level event. Default 3. See docs/RUNBOOK.md. */
  SIGNAL_HEALTH_FAILURE_ALERT_THRESHOLD?: string;
  /** Read-later archive caps (issue #48): per-article JSON bytes (default
   * 131072), per-key article count (default 200), and per-key total stored
   * bytes (default 16777216). See core/saved.ts and docs/RUNBOOK.md. */
  SIGNAL_SAVED_MAX_ARTICLE_BYTES?: string;
  SIGNAL_SAVED_MAX_ITEMS?: string;
  SIGNAL_SAVED_MAX_BYTES?: string;
}
