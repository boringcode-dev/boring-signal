// Platform port for persistence. Maps 1:1 to SQLiteRepository's public
// methods in internal/repository/sqlite.go. Implemented by:
//   - platforms/cloudflare/src/repository.ts (D1)
//   - platforms/deno/src/repository.ts (Deno KV) — phase 2
//
// core/ never imports a concrete implementation of this interface.

import type {
  DigestRecord,
  FeedItem,
  FeedRecord,
  FeedRefreshState,
  FeedSort,
  ItemStatObservation,
  SourceErrorKind,
  SyncState,
} from "./domain.ts";
import type { MomentumBaselineWindow } from "./momentum.ts";

export interface FeedRepository {
  /**
   * Upserts `items` for `source`. `embeddings` is keyed by `itemKey()`
   * (see core/personalize/rank.ts) and may be empty or a partial subset of
   * `items` — a key's absence means "leave that item's stored embedding
   * untouched" (preserve whatever is already on the row), not "clear it".
   * Embedding generation is best-effort at the call site, so this must
   * accept an empty map without complaint.
   */
  saveSnapshot(
    source: string,
    fetchedAtIso: string,
    items: FeedItem[],
    embeddings: Map<string, number[]>,
  ): Promise<void>;
  /**
   * `errorKind` is classified from the raw error by core/service.ts before
   * the implementation stores its truncated message (see core/health.ts), so
   * the /status page keeps the failure category even after the 500-character
   * cap. Optional so older callers/tests without a classification still work.
   */
  recordFailure(
    source: string,
    attemptedAtIso: string,
    message: string,
    errorKind?: SourceErrorKind,
  ): Promise<void>;
  listSourceStates(): Promise<Record<string, SyncState>>;
  getCurrentItems(source: string, limit: number): Promise<FeedItem[]>;
  /**
   * Returns the stored item whose `url` exactly matches, or null. Used by
   * /api/preview to confirm the requested article is actually in the feed —
   * the preview endpoint must not become an open proxy for arbitrary URLs.
   */
  findItemByUrl(url: string): Promise<FeedItem | null>;
  /**
   * Returns the stored item whose (source, externalId) pair matches, or
   * null. Used by the MCP get_item tool's `item_key` lookup; like
   * findItemByUrl it only ever answers from stored rows.
   */
  findItemByKey(source: string, externalId: string): Promise<FeedItem | null>;
  /**
   * `sort` defaults to the reverse-chronological order. `momentum` ranks by
   * the velocity fields core/momentum.ts stores in item metadata and uses the
   * date order as its tiebreak.
   */
  listFeedItems(
    limit: number,
    offset: number,
    source: string,
    sources: string[],
    searchQuery: string,
    sort?: FeedSort,
  ): Promise<FeedItem[]>;
  /**
   * Observations for `externalIds` inside the given baseline windows,
   * ascending by time. Missing items are absent from the map, never an
   * error — the caller treats "no history" as "no delta yet".
   */
  listItemStatHistory(
    source: string,
    externalIds: string[],
    windows: ReadonlyArray<MomentumBaselineWindow>,
  ): Promise<Map<string, ItemStatObservation[]>>;
  /**
   * Lexical BM25 search over the stored items, best match first, honoring
   * the same source scope as `listFeedItems`. Implemented with a full-text
   * index where the platform provides one (the Cloudflare adapter uses
   * FTS5). Implementations may throw when the index is unavailable —
   * callers treat a throw as "lexical search is unavailable" and fall back
   * to `listFeedItems`' LIKE scan.
   */
  searchItemsByFts(
    query: string,
    limit: number,
    source: string,
    sources: string[],
  ): Promise<FeedItem[]>;
  countTotalItems(): Promise<number>;
  /**
   * Deletes all but the `maxPerSource` most recent items per source (same
   * effective ordering as the feed itself), so the table can't grow
   * unbounded. Returns the number of rows deleted.
   */
  pruneOldItems(maxPerSource: number): Promise<number>;
  /**
   * Of the given `externalIds` for `source`, returns the subset that
   * already have a stored embedding — used at ingestion time to embed only
   * items that don't have one yet, instead of re-embedding the whole batch
   * every refresh cycle.
   */
  listEmbeddedKeys(
    source: string,
    externalIds: string[],
  ): Promise<Set<string>>;
  /**
   * Like `listFeedItems`, but for the /api/personalize candidate pool:
   * always starts at offset 0, ignores search, and also returns each
   * item's stored embedding (keyed by `itemKey()`) alongside the items
   * themselves in one round trip. An item with no stored embedding yet is
   * simply absent from the map — callers must treat that as "no vector",
   * not an error.
   */
  listFeedItemsForRanking(
    limit: number,
    source: string,
    sources: string[],
  ): Promise<{ items: FeedItem[]; embeddings: Map<string, number[]> }>;
  /**
   * Most recently seen items across all sources (`last_seen_at` descending),
   * without embeddings — the clustering pass's candidate pool
   * (core/personalize/cluster.ts). Callers shortlist it by title overlap
   * before requesting embeddings, so the whole pool is never parsed.
   */
  listClusterPool(limit: number): Promise<FeedItem[]>;
  /**
   * Bounded "related reading" candidate pool for GET /api/related: the
   * newest `limit` items that have a stored embedding, with the embeddings
   * keyed by `itemKey()` in one round trip. Implementations must apply the
   * cap in the query itself — reading `embedding_json` is rows-read heavy,
   * so this must never scan the whole table, and unembedded items are
   * absent from both lists rather than an error.
   */
  listRelatedCandidatePool(
    limit: number,
  ): Promise<{ items: FeedItem[]; embeddings: Map<string, number[]> }>;
  /**
   * Stored embeddings for the given items, keyed by `itemKey()`. Items
   * without a stored embedding are simply absent; corrupt stored vectors may
   * be skipped as well.
   */
  listItemEmbeddings(
    items: ReadonlyArray<Pick<FeedItem, "source" | "externalId">>,
  ): Promise<Map<string, number[]>>;
  /**
   * Fills in `cluster_id` for existing rows that do not have one yet, and
   * never overwrites a stored id — this both backfills rows clustered during
   * a refresh but not upserted by it, and keeps cluster history stable.
   * Implementations must also refresh `cluster_size` for the affected
   * clusters.
   */
  updateItemClusters(
    assignments: ReadonlyArray<{
      source: string;
      externalId: string;
      clusterId: string;
    }>,
  ): Promise<void>;
  /**
   * Appends one generated briefing. Digests are immutable once written, so
   * the latest row for a scope is the current one.
   */
  saveDigest(digest: DigestRecord): Promise<void>;
  /** Most recent digest for `sourceScope`, or null when none was generated
   * yet (or the stored body is unreadable). */
  getLatestDigest(sourceScope: string): Promise<DigestRecord | null>;
  /** Briefing history, newest first. Rows whose stored body is unreadable
   * are skipped rather than failing the whole page. */
  listDigests(limit: number, offset: number): Promise<DigestRecord[]>;
  /**
   * Highest digest row id, or 0 when none exist. Notification caches key on
   * this rather than a COUNT(*): it changes whenever a briefing is added and
   * is a single-row lookup.
   */
  latestDigestId(): Promise<number>;
  /**
   * Resolves digest citations (`itemKey()` values) back to stored items.
   * Keys that no longer resolve — the item was pruned — are simply absent
   * from the result, never an error.
   */
  findItemsByKeys(keys: string[]): Promise<FeedItem[]>;
  /**
   * Every configured user feed (issue #39), disabled rows included, oldest
   * first. The registry (core/sources/index.ts build()) turns enabled rows
   * into RssSource adapters; disabled ones stay stored but are not fetched.
   */
  listFeeds(): Promise<FeedRecord[]>;
  /**
   * Inserts feed rows for URLs that are not configured yet, in one batch;
   * already-configured URLs are left untouched, so re-importing an OPML file
   * never duplicates feeds. Enforces `cap` at the write path — only as many
   * rows as fit under the cap are inserted — and returns the rows that were
   * actually created, so callers can report added/skipped from inserts
   * rather than a possibly stale pre-read count.
   */
  addFeeds(
    feeds: ReadonlyArray<{ url: string; title: string; siteUrl: string }>,
    cap: number,
  ): Promise<FeedRecord[]>;
  /**
   * Deletes the feed row together with its stored items, sync_state row, and
   * refresh lock, so a removed feed disappears from every surface. Returns
   * false when no row matched.
   */
  removeFeed(id: number): Promise<boolean>;
  /**
   * Persists the outcome of one feed refresh attempt. Success stores the new
   * validators, refreshes the feed's self-description, and clears
   * last_error; failure stores the truncated error and keeps the previous
   * validators.
   */
  saveFeedRefresh(feedId: number, state: FeedRefreshState): Promise<void>;
  /**
   * Records a successful refresh that produced no snapshot to write — a
   * conditional-GET 304, or a valid feed document with zero entries:
   * last_success_at advances and consecutive failures reset, but stored
   * items and item_count are left untouched (unlike saveSnapshot, which
   * would zero the count).
   */
  recordUnchangedSnapshot(source: string, fetchedAtIso: string): Promise<void>;
}

/**
 * Ranks `items` by relevance to a free-text `interests` description.
 * Returns a best-effort ordering of 0-based indices into `items`, most
 * relevant first — FeedItem has no stable numeric id, so position in the
 * input array is the only identifier the ranker needs. The result may be a
 * subset (the caller appends any indices the ranker omitted, in their
 * original order) and may be empty if ranking failed entirely; it must
 * never throw for a malformed model response, only for genuine
 * transport/availability failures.
 */
export interface LlmRanker {
  rank(items: FeedItem[], interests: string): Promise<number[]>;
}

/**
 * Embeds free-text into vectors for similarity ranking. One vector per
 * input string, same order as `texts`, on success. Must throw only for
 * genuine transport/availability failures (never return a partial or
 * malformed result silently) — callers treat a thrown error as "skip
 * embedding for this batch/request", the same resilience posture as
 * LlmRanker.
 */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}
