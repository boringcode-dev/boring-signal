// One guarded execution path for a single source refresh. The Queue consumer
// (cron path) and the synchronous /internal/refresh/:source route (manual
// path) both call this, so a cron refresh and a manual refresh for the same
// source can never run concurrently and interleave their sync_state writes.
// The lock expires on its own, so a crashed invocation cannot block a source
// forever.
//
// User feeds additionally write their own row state (validators, title,
// last_error) here, because that is where the source instance and the
// repository meet after a refresh.

import type { RefreshOutcome } from "../../../core/domain.ts";
import type { Embedder } from "../../../core/ports.ts";
import {
  refreshOne,
  type RefreshClusterConfig,
} from "../../../core/service.ts";
import type { Source } from "../../../core/sources/index.ts";
import { RssSource } from "../../../core/sources/rss.ts";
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

  const attemptedAtIso = new Date().toISOString();
  try {
    const outcome = await refreshOne(source, repo, embedder, clusterConfig);
    await saveFeedRefreshState(repo, source, attemptedAtIso, outcome);
    return { status: "refreshed", outcome };
  } catch (error) {
    // refreshOne records its own fetch failures, but an infrastructure
    // fault (for example a D1 error while saving the snapshot) throws. The
    // feed row still needs the failure so it surfaces in /api/feeds and the
    // retry is informed; the error is rethrown so the queue/manual caller
    // retries as before.
    await saveFeedRefreshFailure(
      repo,
      source,
      attemptedAtIso,
      error instanceof Error ? error.message : String(error),
    );
    throw error;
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

/** Records a thrown refresh failure on the feed row. Best effort: the
 * original error still propagates, and a failed write here only delays the
 * error's appearance in /api/feeds. */
async function saveFeedRefreshFailure(
  repo: D1Repository,
  source: Source,
  attemptedAtIso: string,
  message: string,
): Promise<void> {
  if (!(source instanceof RssSource)) return;
  try {
    await repo.saveFeedRefresh(source.feed.id, {
      attemptedAtIso,
      ok: false,
      error: message,
    });
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "feed_state_save_failed",
        source: source.key(),
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

/** Copies a feed refresh's outcome and captured validators onto its row.
 * Best effort: the snapshot is already saved, so failing to update the feed
 * metadata must not fail (or retry) the refresh itself. */
async function saveFeedRefreshState(
  repo: D1Repository,
  source: Source,
  attemptedAtIso: string,
  outcome: RefreshOutcome,
): Promise<void> {
  if (!(source instanceof RssSource)) return;
  const fetched = source.lastFetchState();
  try {
    await repo.saveFeedRefresh(source.feed.id, {
      attemptedAtIso,
      ok: outcome.ok,
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(fetched?.etag ? { etag: fetched.etag } : {}),
      ...(fetched?.lastModified
        ? { lastModified: fetched.lastModified }
        : {}),
      ...(fetched?.title ? { title: fetched.title } : {}),
      ...(fetched?.siteUrl ? { siteUrl: fetched.siteUrl } : {}),
    });
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "feed_state_save_failed",
        source: source.key(),
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
