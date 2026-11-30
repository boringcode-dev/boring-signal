// Port of the subset of internal/config/config.go that still applies on
// Workers. refreshIntervalHours/host/port/dbPath don't port: Cron Triggers
// replace the interval, and Workers has no host/port/dbpath concept.

import type { Env } from "./env.d.ts";

export interface Config {
  itemsPerSource: number;
  maxItemsPerSource: number;
  userAgent: string;
}

export function loadConfig(env: Env): Config {
  const itemsPerSource = Number.parseInt(
    env.SIGNAL_ITEMS_PER_SOURCE ?? "",
    10,
  );
  const maxItemsPerSource = Number.parseInt(
    env.SIGNAL_MAX_ITEMS_PER_SOURCE ?? "",
    10,
  );
  return {
    itemsPerSource:
      Number.isFinite(itemsPerSource) && itemsPerSource > 0
        ? itemsPerSource
        : 20,
    maxItemsPerSource:
      Number.isFinite(maxItemsPerSource) && maxItemsPerSource > 0
        ? maxItemsPerSource
        : 1000,
    userAgent: env.SIGNAL_USER_AGENT?.trim() || "signal/0.1",
  };
}

/** `SIGNAL_AI_DIGEST=false` disables the daily AI briefing: the refresh path
 * stops generating and GET /api/digest returns 404, so the client hides the
 * lead card. Enabled by default, matching the other SIGNAL_AI_* flags. */
export function digestEnabled(env: Env): boolean {
  return (env.SIGNAL_AI_DIGEST ?? "true").trim().toLowerCase() !== "false";
}
