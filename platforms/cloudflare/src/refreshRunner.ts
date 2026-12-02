// One guarded execution path for a single source refresh. The Queue consumer
// (cron path) and the synchronous /internal/refresh/:source route (manual
// path) both call this, so a cron refresh and a manual refresh for the same
// source can never run concurrently and interleave their sync_state writes.
// The lock expires on its own, so a crashed invocation cannot block a source
// forever.

import type { Embedder } from "../../../core/ports.ts";
import {
  refreshOne,
  type RefreshClusterConfig,
} from "../../../core/service.ts";
import type { Source } from "../../../core/sources/index.ts";
import type { RefreshAttempt } from "./refreshQueue.ts";
import type { D1Repository } from "./repository.ts";

/** Comfortably longer than a source fetch + parse + embed cycle; short
 * enough that a crashed invocation does not skip more than one hourly run. */
export const REFRESH_LOCK_TTL_SECONDS = 120;

export async function refreshSourceGuarded(
  source: Source,
  repo: D1Repository,
  embedder: Embedder,
  clusterConfig: RefreshClusterConfig = {},
): Promise<RefreshAttempt> {
  const lockToken = await repo.acquireRefreshLock(
    source.key(),
    REFRESH_LOCK_TTL_SECONDS,
  );
  if (!lockToken) return { status: "busy" };

  try {
    const outcome = await refreshOne(source, repo, embedder, clusterConfig);
    return { status: "refreshed", outcome };
  } finally {
    try {
      await repo.releaseRefreshLock(source.key(), lockToken);
    } catch (error) {
      // The TTL releases the lock; failing to delete it only delays the next
      // refresh of this source by at most REFRESH_LOCK_TTL_SECONDS.
      console.warn(
        JSON.stringify({
          event: "refresh_lock_release_failed",
          source: source.key(),
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
}
