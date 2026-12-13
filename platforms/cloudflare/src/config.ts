// Port of the subset of internal/config/config.go that still applies on
// Workers. refreshIntervalHours/host/port/dbPath don't port: Cron Triggers
// replace the interval, and Workers has no host/port/dbpath concept.

import {
  DEFAULT_ALERT_FAILURE_THRESHOLD,
  DEFAULT_MAX_STALENESS_MS,
  parseMaxStalenessOverrides,
} from "../../../core/health.ts";
import {
  DEFAULT_CLUSTER_OPTIONS,
  DEFAULT_CLUSTER_POOL_SIZE,
} from "../../../core/personalize/cluster.ts";
import {
  MAX_SAVED_ARTICLES_PER_KEY,
  MAX_SAVED_ARTICLE_BYTES,
  MAX_SAVED_TOTAL_BYTES_PER_KEY,
} from "../../../core/saved.ts";
import type { Env } from "./env.d.ts";

export interface Config {
  itemsPerSource: number;
  maxItemsPerSource: number;
  userAgent: string;
  clusterPoolSize: number;
  clusterCosineThreshold: number;
  clusterTokenOverlap: number;
  /** Freshness SLO per source: core/health.ts defaults with any
   * SIGNAL_MAX_STALENESS_HOURS overrides applied. */
  sourceMaxStalenessMs: Record<string, number>;
  /** Consecutive failed refreshes after which a health transition also logs
   * an alert-level event (see docs/RUNBOOK.md). */
  healthFailureAlertThreshold: number;
  /** Read-later archive caps (issue #48): one stored article's JSON, one
   * archive key's row count, and one key's total stored bytes. Writes above
   * the item caps are rejected; the per-key caps evict the oldest archives. */
  savedMaxArticleBytes: number;
  savedMaxItems: number;
  savedMaxBytes: number;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function similarityRatio(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseFloat(raw ?? "");
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1
    ? parsed
    : fallback;
}

export function loadConfig(env: Env): Config {
  return {
    itemsPerSource: positiveInt(env.SIGNAL_ITEMS_PER_SOURCE, 20),
    maxItemsPerSource: positiveInt(env.SIGNAL_MAX_ITEMS_PER_SOURCE, 1000),
    userAgent: env.SIGNAL_USER_AGENT?.trim() || "signal/0.1",
    clusterPoolSize: positiveInt(
      env.SIGNAL_CLUSTER_POOL_SIZE,
      DEFAULT_CLUSTER_POOL_SIZE,
    ),
    clusterCosineThreshold: similarityRatio(
      env.SIGNAL_CLUSTER_COSINE_THRESHOLD,
      DEFAULT_CLUSTER_OPTIONS.cosineThreshold,
    ),
    clusterTokenOverlap: similarityRatio(
      env.SIGNAL_CLUSTER_TOKEN_OVERLAP,
      DEFAULT_CLUSTER_OPTIONS.tokenOverlapThreshold,
    ),
    sourceMaxStalenessMs: {
      ...DEFAULT_MAX_STALENESS_MS,
      ...parseMaxStalenessOverrides(env.SIGNAL_MAX_STALENESS_HOURS),
    },
    healthFailureAlertThreshold: positiveInt(
      env.SIGNAL_HEALTH_FAILURE_ALERT_THRESHOLD,
      DEFAULT_ALERT_FAILURE_THRESHOLD,
    ),
    savedMaxArticleBytes: positiveInt(
      env.SIGNAL_SAVED_MAX_ARTICLE_BYTES,
      MAX_SAVED_ARTICLE_BYTES,
    ),
    savedMaxItems: positiveInt(
      env.SIGNAL_SAVED_MAX_ITEMS,
      MAX_SAVED_ARTICLES_PER_KEY,
    ),
    savedMaxBytes: positiveInt(
      env.SIGNAL_SAVED_MAX_BYTES,
      MAX_SAVED_TOTAL_BYTES_PER_KEY,
    ),
  };
}

/** `SIGNAL_AI_DIGEST=false` disables the daily AI briefing: the refresh path
 * stops generating and the notification routes return 404, so the client
 * hides the header bell. Enabled by default, matching the other SIGNAL_AI_*
 * flags. */
export function digestEnabled(env: Env): boolean {
  return (env.SIGNAL_AI_DIGEST ?? "true").trim().toLowerCase() !== "false";
}

/** `SIGNAL_AI_SUMMARIZE=false` disables the preview panel's one-click
 * summary: `GET /api/summary` returns 404 and the button is not rendered.
 * Enabled by default, matching the other SIGNAL_AI_* flags. */
export function summarizeEnabled(env: Env): boolean {
  return (env.SIGNAL_AI_SUMMARIZE ?? "true").trim().toLowerCase() !== "false";
}
