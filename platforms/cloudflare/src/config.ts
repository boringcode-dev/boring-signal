// Port of the subset of internal/config/config.go that still applies on
// Workers. refreshIntervalHours/host/port/dbPath don't port: Cron Triggers
// replace the interval, and Workers has no host/port/dbpath concept.

import {
  DEFAULT_CLUSTER_OPTIONS,
  DEFAULT_CLUSTER_POOL_SIZE,
} from "../../../core/personalize/cluster.ts";
import type { Env } from "./env.d.ts";

export interface Config {
  itemsPerSource: number;
  maxItemsPerSource: number;
  userAgent: string;
  clusterPoolSize: number;
  clusterCosineThreshold: number;
  clusterTokenOverlap: number;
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
  };
}

/** `SIGNAL_AI_DIGEST=false` disables the daily AI briefing: the refresh path
 * stops generating and the notification routes return 404, so the client
 * hides the header bell. Enabled by default, matching the other SIGNAL_AI_*
 * flags. */
export function digestEnabled(env: Env): boolean {
  return (env.SIGNAL_AI_DIGEST ?? "true").trim().toLowerCase() !== "false";
}
