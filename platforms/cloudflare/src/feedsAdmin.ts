// Testable core of the feeds management API (issue #39): adding one feed,
// importing an OPML feed list, and removing a feed under the refresh lock.
// The handlers in index.ts only parse requests and format responses; the
// behaviors the review cares about (cap at the write path, counts from
// actual inserts, lock-guarded removal) live here with structural repository
// types so they run in Node tests.

import type { FeedRecord } from "../../../core/domain.ts";
import { MAX_FEEDS_PER_INSTANCE, type OpmlFeed } from "../../../core/feeds.ts";

export interface FeedStore {
  listFeeds(): Promise<FeedRecord[]>;
  addFeeds(
    feeds: ReadonlyArray<{ url: string; title: string; siteUrl: string }>,
    cap: number,
  ): Promise<FeedRecord[]>;
  removeFeed(id: number): Promise<boolean>;
}

export interface FeedLockStore extends FeedStore {
  acquireRefreshLock(source: string, ttlSeconds: number): Promise<string | null>;
  releaseRefreshLock(source: string, token: string): Promise<void>;
}

export type AddFeedOutcome =
  | { kind: "created"; feed: FeedRecord }
  | { kind: "existing"; feed: FeedRecord }
  | { kind: "limit" };

/**
 * Adds one feed. `addFeeds` enforces the cap and dedupe at the write path,
 * so the outcome is decided by what was actually inserted: an empty insert
 * means either the URL already existed or the cap is full, and the URL
 * lookup tells those apart.
 */
export async function addFeedEntry(
  store: FeedStore,
  entry: { url: string; title: string; siteUrl: string },
  cap: number = MAX_FEEDS_PER_INSTANCE,
): Promise<AddFeedOutcome> {
  const created = await store.addFeeds([entry], cap);
  if (created.length > 0) return { kind: "created", feed: created[0]! };
  const existing = (await store.listFeeds()).find(
    (feed) => feed.url === entry.url,
  );
  return existing ? { kind: "existing", feed: existing } : { kind: "limit" };
}

export interface OpmlImportSummary {
  added: number;
  duplicates: number;
  skipped: number;
  /** Created rows, in insert order, for scheduling their first refresh. */
  created: FeedRecord[];
  /** Fresh full list after the import (not a pre-import snapshot). */
  feeds: FeedRecord[];
}

/**
 * Imports parsed OPML entries. The added count comes from the rows
 * `addFeeds` actually inserted; duplicates are requests for URLs already
 * configured before the import; everything else was skipped by the cap.
 * The returned feed list is re-read after the write, so the response never
 * reports a stale snapshot.
 */
export async function importOpmlEntries(
  store: FeedStore,
  entries: readonly OpmlFeed[],
  cap: number = MAX_FEEDS_PER_INSTANCE,
): Promise<OpmlImportSummary> {
  const before = await store.listFeeds();
  const knownBefore = new Set(before.map((feed) => feed.url));
  const created = await store.addFeeds(
    entries.map((entry) => ({
      url: entry.url,
      title: entry.title,
      siteUrl: siteUrlFor(entry.url),
    })),
    cap,
  );
  const createdUrls = new Set(created.map((feed) => feed.url));
  const duplicates = entries.filter(
    (entry) => !createdUrls.has(entry.url) && knownBefore.has(entry.url),
  ).length;
  const added = created.length;
  return {
    added,
    duplicates,
    skipped: Math.max(0, entries.length - added - duplicates),
    created,
    feeds: await store.listFeeds(),
  };
}

export type RemoveFeedOutcome = "removed" | "busy" | "missing";

/**
 * Removes a feed while holding its per-source refresh lock, so an in-flight
 * refresh can never reinsert items or a sync_state row for the deleted
 * `feed:<id>` after the delete batch. A held lock means a refresh is running
 * right now; the caller reports it as a retryable conflict.
 */
export async function removeFeedGuarded(
  store: FeedLockStore,
  feedId: number,
  lockTtlSeconds: number,
): Promise<RemoveFeedOutcome> {
  const source = `feed:${feedId}`;
  const token = await store.acquireRefreshLock(source, lockTtlSeconds);
  if (!token) return "busy";
  try {
    const removed = await store.removeFeed(feedId);
    return removed ? "removed" : "missing";
  } finally {
    try {
      // removeFeed deletes the lock row with the feed; this release only
      // cleans up when the feed was missing.
      await store.releaseRefreshLock(source, token);
    } catch {
      // The TTL releases it; nothing else to do.
    }
  }
}

function siteUrlFor(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}
