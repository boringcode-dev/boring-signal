// D1-backed FeedRepository. SQL handles source/search filtering, ordering,
// and pagination: feedOrderBySql mirrors the shared comparator in
// core/sources/listInMemory.ts, and the unfiltered feed scans
// idx_items_feed_order in that exact order, so a page reads only the
// requested rows instead of every matching row. listFeedItemsForRanking
// still sorts in application memory because it returns every candidate's
// embedding, so it has to read the full pool anyway.

import type {
  DigestRecord,
  FeedItem,
  FeedRecord,
  FeedRefreshState,
  FeedSort,
  ItemStatObservation,
  SourceErrorKind,
  SourceHealthState,
  SyncState,
} from "../../../core/domain.ts";
import type { FeedRepository } from "../../../core/ports.ts";
import { isDigestBody } from "../../../core/digest.ts";
import {
  isSourceErrorKind,
  isSourceHealthState,
} from "../../../core/health.ts";
import {
  MOMENTUM_HISTORY_WINDOW_MS,
  momentumValue,
  type MomentumBaselineWindow,
} from "../../../core/momentum.ts";
import {
  parseStoredSavedPayload,
  type SavedArticleLimits,
  type SavedArticlePayload,
  type SavedArticleSummary,
} from "../../../core/saved.ts";
import { itemKey } from "../../../core/personalize/rank.ts";
import { fetchedAtForView } from "../../../core/sources/listInMemory.ts";
import type { StoredSummary } from "../../../core/summarize.ts";
import type { SitemapEntry } from "../../../core/sitemap.ts";
import { MODEL_ID as EMBEDDING_MODEL_ID } from "./embedder.ts";
import type { StoredFeedIcon } from "./feedIcons.ts";

interface ItemRow {
  source: string;
  external_id: string;
  title: string;
  url: string;
  summary: string | null;
  author: string | null;
  score: number | null;
  comments_url: string | null;
  published_at: string | null;
  source_rank: number;
  metadata_json: string;
  first_seen_at: string;
  last_seen_at: string;
  cluster_id: string | null;
  cluster_size: number;
}

interface RankingItemRow extends ItemRow {
  embedding_json: string | null;
}

interface SyncStateRow {
  source: string;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  last_error_kind: string | null;
  consecutive_failures: number;
  health_state: string | null;
  item_count: number;
}

interface DigestRow {
  id: number;
  window_start: string;
  window_end: string;
  source_scope: string;
  body_json: string;
  model: string;
  created_at: string;
}

interface ClientStateRow {
  key_hash: string;
  blob_json: string;
  updated_at: string;
  created_at: string;
}

interface FeedRow {
  id: number;
  url: string;
  title: string;
  title_override: string;
  site_url: string;
  etag: string | null;
  last_modified: string | null;
  enabled: number;
  last_fetched_at: string | null;
  last_error: string | null;
}

const FEED_COLUMNS =
  "id, url, title, title_override, site_url, etag, last_modified, enabled, last_fetched_at, last_error";

interface CategoryRow {
  id: number;
  name: string;
  sort_order: number;
}

interface CategorySourceRow {
  category_id: number;
  source: string;
}

/** A feed category with its assigned source keys (built-ins or `feed:<id>`). */
export interface CategoryRecord {
  id: number;
  name: string;
  sortOrder: number;
  sources: string[];
}

interface FeedIconRow {
  content_type: string;
  data: ArrayBuffer | Uint8Array | number[];
}

export interface ClientStateRecord {
  keyHash: string;
  blobJson: string;
  updatedAt: string;
  createdAt: string;
}

interface SavedArticleRow {
  key_hash: string;
  url: string;
  item_key: string;
  title: string;
  source: string;
  blocks_json: string;
  archived_at: string;
  size_bytes: number;
}

interface SavedArticleSummaryRow {
  url: string;
  title: string;
  source: string;
  archived_at: string;
  size_bytes: number;
}

export interface SavedArticleRecord {
  keyHash: string;
  url: string;
  itemKey: string;
  title: string;
  source: string;
  payload: SavedArticlePayload;
  archivedAt: string;
  sizeBytes: number;
}

export interface SavedArticleWrite {
  keyHash: string;
  url: string;
  itemKey: string;
  title: string;
  source: string;
  payload: SavedArticlePayload;
  archivedAt: string;
  sizeBytes: number;
}

const ITEM_COLUMN_LIST = [
  "source",
  "external_id",
  "title",
  "url",
  "summary",
  "author",
  "score",
  "comments_url",
  "published_at",
  "source_rank",
  "metadata_json",
  "first_seen_at",
  "last_seen_at",
  "cluster_id",
  "cluster_size",
] as const;
const ITEM_COLUMNS = ITEM_COLUMN_LIST.join(", ");
// Only listFeedItemsForRanking needs embedding_json - keeping it off the
// base ITEM_COLUMNS list means the home page and /api/items don't pay for
// reading every item's (multi-KB) vector on every request.
const RANKING_ITEM_COLUMNS = `${ITEM_COLUMNS}, embedding_json`;
// The FTS join makes title/summary/author/url ambiguous, so that query
// qualifies every column with the items table name.
const FTS_ITEM_COLUMNS = ITEM_COLUMN_LIST.map(
  (column) => `items.${column}`,
).join(", ");

export class D1Repository implements FeedRepository {
  constructor(private readonly db: D1Database) {}

  async saveSnapshot(
    source: string,
    fetchedAtIso: string,
    items: FeedItem[],
    embeddings: Map<string, number[]>,
  ): Promise<void> {
    const upsertItem = this.db.prepare(`
      INSERT INTO items (
        source, external_id, title, url, summary, author, score, comments_url,
        published_at, source_rank, metadata_json, embedding_json, embedding_model,
        cluster_id, first_seen_at, last_seen_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source, external_id) DO UPDATE SET
        title = excluded.title,
        url = excluded.url,
        summary = excluded.summary,
        author = excluded.author,
        score = excluded.score,
        comments_url = excluded.comments_url,
        published_at = coalesce(items.published_at, excluded.published_at),
        source_rank = excluded.source_rank,
        metadata_json = excluded.metadata_json,
        embedding_json = coalesce(excluded.embedding_json, items.embedding_json),
        embedding_model = coalesce(excluded.embedding_model, items.embedding_model),
        cluster_id = coalesce(items.cluster_id, excluded.cluster_id),
        last_seen_at = excluded.last_seen_at,
        updated_at = items.updated_at
    `);
    const statements = items.map((item) => {
      const vector = embeddings.get(itemKey(item));
      return upsertItem.bind(
        item.source,
        item.externalId,
        item.title,
        item.url,
        item.summary ?? null,
        item.author ?? null,
        item.score ?? null,
        item.commentsUrl ?? null,
        item.publishedAt ?? null,
        item.sourceRank,
        JSON.stringify(item.metadata ?? {}),
        vector ? JSON.stringify(vector) : null,
        vector ? EMBEDDING_MODEL_ID : null,
        item.clusterId ?? null,
        fetchedAtIso,
        fetchedAtIso,
        fetchedAtIso,
      );
    });
    const clusterIds = distinctClusterIds(items);
    const statStatements = this.statObservationStatements(
      source,
      fetchedAtIso,
      items,
    );
    const pruneStats = this.db
      .prepare(`DELETE FROM item_stats WHERE source = ? AND observed_at < ?`)
      .bind(source, statsCutoffIso(fetchedAtIso));

    const upsertSyncState = this.db
      .prepare(
        `
      INSERT INTO sync_state (source, last_attempt_at, last_success_at, last_error, last_error_kind, consecutive_failures, item_count)
      VALUES (?, ?, ?, NULL, NULL, 0, ?)
      ON CONFLICT(source) DO UPDATE SET
        last_attempt_at = excluded.last_attempt_at,
        last_success_at = excluded.last_success_at,
        last_error = NULL,
        last_error_kind = NULL,
        consecutive_failures = 0,
        item_count = excluded.item_count
    `,
      )
      .bind(source, fetchedAtIso, fetchedAtIso, items.length);

    await this.db.batch([
      ...statements,
      upsertSyncState,
      ...(clusterIds.length > 0
        ? [
            this.clusterSizeStatement(clusterIds),
            ...this.clusterPrimaryStatements(clusterIds),
          ]
        : []),
      ...statStatements,
      pruneStats,
    ]);
  }

  /** One observation per tracked item for this refresh. The service derives
   * deltas from earlier rows before saveSnapshot runs, so the row written
   * here is the baseline future refreshes compare against. */
  private statObservationStatements(
    source: string,
    observedAtIso: string,
    items: FeedItem[],
  ): D1PreparedStatement[] {
    const insert = this.db.prepare(`
      INSERT INTO item_stats (source, external_id, observed_at, value)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(source, external_id, observed_at) DO UPDATE SET
        value = excluded.value
    `);
    const statements: D1PreparedStatement[] = [];
    for (const item of items) {
      const value = momentumValue(item);
      if (value === undefined) continue;
      statements.push(
        insert.bind(source, item.externalId, observedAtIso, value),
      );
    }
    return statements;
  }

  /** A 304 or a valid empty feed advances the success stamp and resets the
   * failure streak without touching items or item_count (see core/service.ts
   * refreshOne). */
  async recordUnchangedSnapshot(
    source: string,
    fetchedAtIso: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `
      INSERT INTO sync_state (source, last_attempt_at, last_success_at, last_error, last_error_kind, consecutive_failures, item_count)
      VALUES (?, ?, ?, NULL, NULL, 0, 0)
      ON CONFLICT(source) DO UPDATE SET
        last_attempt_at = excluded.last_attempt_at,
        last_success_at = excluded.last_success_at,
        last_error = NULL,
        last_error_kind = NULL,
        consecutive_failures = 0
    `,
      )
      .bind(source, fetchedAtIso, fetchedAtIso)
      .run();
  }

  async recordFailure(
    source: string,
    attemptedAtIso: string,
    message: string,
    errorKind?: SourceErrorKind,
  ): Promise<void> {
    await this.db
      .prepare(
        `
      INSERT INTO sync_state (source, last_attempt_at, last_success_at, last_error, last_error_kind, consecutive_failures, item_count)
      VALUES (?, ?, NULL, ?, ?, 1, 0)
      ON CONFLICT(source) DO UPDATE SET
        last_attempt_at = excluded.last_attempt_at,
        last_error = excluded.last_error,
        last_error_kind = excluded.last_error_kind,
        consecutive_failures = sync_state.consecutive_failures + 1
    `,
      )
      .bind(source, attemptedAtIso, message.slice(0, 500), errorKind ?? null)
      .run();
  }

  async listSourceStates(): Promise<Record<string, SyncState>> {
    const { results } = await this.db
      .prepare(
        `SELECT source, last_attempt_at, last_success_at, last_error, last_error_kind, consecutive_failures, health_state, item_count FROM sync_state`,
      )
      .all<SyncStateRow>();
    const out: Record<string, SyncState> = {};
    for (const row of results) {
      out[row.source] = {
        source: row.source,
        lastAttemptAt: row.last_attempt_at ?? undefined,
        lastSuccessAt: row.last_success_at ?? undefined,
        lastError: row.last_error ?? undefined,
        lastErrorKind: isSourceErrorKind(row.last_error_kind)
          ? row.last_error_kind
          : undefined,
        consecutiveFailures: row.consecutive_failures,
        healthState: isSourceHealthState(row.health_state)
          ? row.health_state
          : undefined,
        itemCount: row.item_count,
      };
    }
    return out;
  }

  /**
   * Persists the derived health state for the sources whose state changed.
   * The scheduler calls this only with transitions, so a stable source adds
   * no D1 write on an hourly cron tick; `health_state` exists solely so the
   * next tick can tell whether it already logged this state.
   */
  async saveSourceHealthStates(
    states: ReadonlyArray<{ source: string; healthState: SourceHealthState }>,
  ): Promise<void> {
    if (states.length === 0) return;
    await this.db.batch(
      states.map((state) =>
        this.db
          .prepare(`UPDATE sync_state SET health_state = ? WHERE source = ?`)
          .bind(state.healthState, state.source),
      ),
    );
  }

  async getCurrentItems(source: string, limit: number): Promise<FeedItem[]> {
    const { results } = await this.db
      .prepare(
        `
      SELECT ${ITEM_COLUMNS}
      FROM items
      WHERE source = ?
        AND last_seen_at = (SELECT last_success_at FROM sync_state WHERE source = ?)
      ORDER BY source_rank ASC
      LIMIT ?
    `,
      )
      .bind(source, source, limit)
      .all<ItemRow>();
    return results.map((row) => rowToFeedItem(row));
  }

  async findItemByUrl(url: string): Promise<FeedItem | null> {
    const row = await this.db
      .prepare(`SELECT ${ITEM_COLUMNS} FROM items WHERE url = ? LIMIT 1`)
      .bind(url)
      .first<ItemRow>();
    return row ? rowToFeedItem(row) : null;
  }

  async findItemByKey(
    source: string,
    externalId: string,
  ): Promise<FeedItem | null> {
    const row = await this.db
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE source = ? AND external_id = ? LIMIT 1`,
      )
      .bind(source, externalId)
      .first<ItemRow>();
    return row ? rowToFeedItem(row) : null;
  }

  /** Rows for /sitemap.xml: one per clustered story (is_primary), in the
   * same recency order the home feed uses, so only the columns the sitemap
   * serializer needs are read. */
  async listSitemapEntries(limit: number): Promise<SitemapEntry[]> {
    const { results } = await this.db
      .prepare(
        `SELECT source, external_id, feed_sort_at FROM items
         WHERE is_primary = 1
         ORDER BY feed_sort_at DESC, first_seen_at DESC,
           source_rank ASC, source ASC, external_id ASC
         LIMIT ?`,
      )
      .bind(limit)
      .all<{ source: string; external_id: string; feed_sort_at: string }>();
    return results.map((row) => ({
      source: row.source,
      externalId: row.external_id,
      lastmod: row.feed_sort_at,
    }));
  }

  async listFeedItems(
    limit: number,
    offset: number,
    source: string,
    sources: string[],
    searchQuery: string,
    sort: FeedSort = "date",
  ): Promise<FeedItem[]> {
    const { conditions, args } = sourceFilterClause(source, sources);

    for (const term of searchTermsSql(searchQuery)) {
      conditions.push(
        "(lower(title) LIKE ? ESCAPE '\\' OR lower(coalesce(summary, '')) LIKE ? ESCAPE '\\' " +
          "OR lower(coalesce(author, '')) LIKE ? ESCAPE '\\' OR lower(url) LIKE ? ESCAPE '\\' " +
          "OR lower(coalesce(metadata_json, '')) LIKE ? ESCAPE '\\')",
      );
      const pattern = likePattern(term);
      args.push(pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql =
      conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    // paginate() treats a non-positive limit as "everything from offset";
    // SQLite's -1 LIMIT has the same meaning.
    const pageArgs = [limit > 0 ? limit : -1, Math.max(offset, 0)];
    const orderBy = feedOrderBySql(source, sort);

    // Explicit source views keep every item, so the index-backed page query
    // reads only the requested rows.
    if (source.trim() !== "") {
      const { results } = await this.db
        .prepare(
          `SELECT ${ITEM_COLUMNS} FROM items${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        )
        .bind(...args, ...pageArgs)
        .all<ItemRow>();
      return results.map((row) => rowToFeedItem(row, source));
    }

    // The All view shows one card per cluster. On an unfiltered date read
    // the materialized is_primary flag yields the same survivors with an
    // index-backed page read. Filtered views below keep the window query so
    // the survivor is the top matching member, and momentum ranks them by
    // velocity.
    if (conditions.length === 0 && sort !== "momentum") {
      const { results } = await this.db
        .prepare(
          `
      SELECT ${ITEM_COLUMNS} FROM items
      WHERE is_primary = 1
      ORDER BY feed_sort_at DESC, first_seen_at DESC,
        source_rank ASC, source ASC, external_id ASC
      LIMIT ? OFFSET ?
    `,
        )
        .bind(...pageArgs)
        .all<ItemRow>();
      const survivors = results.map((row) => rowToFeedItem(row, source));
      return this.attachClusterDuplicates(
        survivors,
        conditions,
        args,
        source,
        sort,
      );
    }

    // Filtered/momentum fallback: rank members within a cluster (unclustered
    // rows partition alone), then page the rank-1 survivors - the same order
    // as collapsing the full sorted list in memory. The rank scans the
    // filtered set, so only these less-common views give up the index-only
    // page read that explicit source views keep.
    const { results } = await this.db
      .prepare(
        `
      SELECT ${ITEM_COLUMNS} FROM (
        SELECT ${ITEM_COLUMNS}${sort === "momentum" ? ", velocity" : ""},
          ROW_NUMBER() OVER (
            PARTITION BY coalesce(cluster_id, 'item:' || source || ':' || external_id)
            ORDER BY ${orderBy}
          ) AS cluster_rank
        FROM items${whereSql}
      )
      WHERE cluster_rank = 1
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `,
      )
      .bind(...args, ...pageArgs)
      .all<ItemRow>();
    const survivors = results.map((row) => rowToFeedItem(row, source));
    return this.attachClusterDuplicates(
      survivors,
      conditions,
      args,
      source,
      sort,
    );
  }

  /**
   * Lexical BM25 search over the FTS5 index (migration 0009). The MATCH
   * expression is rebuilt from alphanumeric tokens only, so FTS5 operator
   * characters in user input can never change the query's shape.
   */
  async searchItemsByFts(
    query: string,
    limit: number,
    source: string,
    sources: string[],
  ): Promise<FeedItem[]> {
    const match = ftsMatchExpression(query);
    if (match === "" || limit <= 0) return [];
    const { conditions, args } = sourceFilterClause(source, sources, "items.");
    conditions.unshift("items_fts MATCH ?");
    args.unshift(match);
    const { results } = await this.db
      .prepare(
        `
      SELECT ${FTS_ITEM_COLUMNS}
      FROM items
      JOIN items_fts ON items_fts.rowid = items.id
      WHERE ${conditions.join(" AND ")}
      ORDER BY bm25(items_fts, 20.0, 4.0, 1.0, 1.0) ASC,
        items.source_rank ASC, items.source ASC, items.external_id ASC
      LIMIT ?
    `,
      )
      .bind(...args, limit)
      .all<ItemRow>();
    return results.map((row) => rowToFeedItem(row));
  }

  /** Attaches the hidden members of the page's clusters to their survivors,
   * applying the same source/search filters as the page query. Chunked to
   * stay under D1's bound-parameter limit. */
  private async attachClusterDuplicates(
    survivors: FeedItem[],
    conditions: string[],
    args: unknown[],
    viewSource: string,
    sort: FeedSort,
  ): Promise<FeedItem[]> {
    const clusterIds = distinctClusterIds(survivors);
    if (clusterIds.length === 0) return survivors;
    const filterSql =
      conditions.length > 0 ? ` AND (${conditions.join(" AND ")})` : "";
    const byCluster = new Map<string, FeedItem[]>();
    // Leave room for the shared filter args under D1's bound-parameter cap.
    const chunkSize = Math.max(1, 80 - args.length);
    for (let start = 0; start < clusterIds.length; start += chunkSize) {
      const chunk = clusterIds.slice(start, start + chunkSize);
      const { results } = await this.db
        .prepare(
          `
        SELECT ${ITEM_COLUMNS} FROM items
        WHERE cluster_id IN (${chunk.map(() => "?").join(",")})${filterSql}
        ORDER BY ${feedOrderBySql(viewSource, sort)}
      `,
        )
        .bind(...chunk, ...args)
        .all<ItemRow>();
      for (const row of results) {
        const item = rowToFeedItem(row, viewSource);
        if (!item.clusterId) continue;
        const group = byCluster.get(item.clusterId);
        if (group) {
          group.push(item);
        } else {
          byCluster.set(item.clusterId, [item]);
        }
      }
    }
    return survivors.map((survivor) => {
      const clusterId = survivor.clusterId;
      if (!clusterId) return survivor;
      const duplicates = (byCluster.get(clusterId) ?? []).filter(
        (member) => itemKey(member) !== itemKey(survivor),
      );
      return duplicates.length > 0 ? { ...survivor, duplicates } : survivor;
    });
  }

  async countTotalItems(): Promise<number> {
    // Maintained by the items triggers in migration 0014; a single-row read
    // instead of a full-table COUNT(*) scan.
    const row = await this.db
      .prepare(`SELECT value FROM item_counters WHERE name = 'items_total'`)
      .first<{ value: number }>();
    return row?.value ?? 0;
  }

  /** Monotonic stamp bumped by every items INSERT/UPDATE/DELETE (migration
   * 0018). Cache keys include it so item mutations that do not touch
   * sync_state - prune, feed removal, embedding backfill - still invalidate. */
  async itemsVersion(): Promise<number> {
    const row = await this.db
      .prepare(`SELECT value FROM item_counters WHERE name = 'items_version'`)
      .first<{ value: number }>();
    return row?.value ?? 0;
  }

  async pruneOldItems(maxPerSource: number): Promise<number> {
    // GitHub retention follows the explicit GitHub view: keep the most
    // recently seen rows (and the current Trending order within a snapshot),
    // so a re-trending repository is not pruned while it is visible at the
    // top. Other sources keep the published/first-seen order.
    const { meta } = await this.db
      .prepare(
        `
      DELETE FROM items
      WHERE id IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
            PARTITION BY source
            ORDER BY
              CASE
                WHEN source = 'github' THEN last_seen_at
                ELSE coalesce(published_at, first_seen_at)
              END DESC,
              CASE WHEN source = 'github' THEN source_rank ELSE 0 END ASC,
              first_seen_at DESC,
              source_rank ASC,
              source ASC,
              external_id ASC
          ) AS rn
          FROM items
        )
        WHERE rn > ?
      )
    `,
      )
      .bind(maxPerSource)
      .run();
    // Dropping members can shrink or dissolve clusters; recompute the stored
    // sizes so the surviving cards stay accurate until the next refresh.
    await this.db
      .prepare(
        `
      UPDATE items SET cluster_size = (
        SELECT COUNT(*) FROM items AS member WHERE member.cluster_id = items.cluster_id
      )
      WHERE cluster_id IS NOT NULL
    `,
      )
      .run();
    // Deleting rows can remove a cluster's elected survivor, so re-elect
    // every clustered primary (and reset any unclustered rows).
    await this.db
      .prepare(
        `UPDATE items SET is_primary = CASE WHEN cluster_id IS NULL THEN 1 ELSE 0 END`,
      )
      .run();
    await this.db
      .prepare(
        `
      UPDATE items SET is_primary = 1
      WHERE id IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
            PARTITION BY cluster_id
            ORDER BY feed_sort_at DESC, first_seen_at DESC,
              source_rank ASC, source ASC, external_id ASC
          ) AS rn
          FROM items
          WHERE cluster_id IS NOT NULL
        )
        WHERE rn = 1
      )
    `,
      )
      .run();
    return meta.changes ?? 0;
  }

  /**
   * Acquires the per-source refresh lock used to keep the Queue consumer and
   * the manual refresh path from running `refreshOne` for the same source at
   * the same time. The conditional upsert is a single SQLite statement, so
   * concurrent callers cannot both win. Returns the lock token (this row's
   * `locked_until` stamp) when acquired, or null when another unexpired lock
   * is held.
   */
  async acquireRefreshLock(
    source: string,
    ttlSeconds: number,
  ): Promise<string | null> {
    const nowIso = new Date().toISOString();
    const lockedUntil = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    const { meta } = await this.db
      .prepare(
        `
      INSERT INTO refresh_locks (source, locked_until)
      VALUES (?, ?)
      ON CONFLICT(source) DO UPDATE SET locked_until = excluded.locked_until
      WHERE refresh_locks.locked_until <= ?
    `,
      )
      .bind(source, lockedUntil, nowIso)
      .run();
    return (meta.changes ?? 0) > 0 ? lockedUntil : null;
  }

  /** Releases the lock only when `token` is still the current holder's stamp,
   * so an expired-and-reacquired lock is never deleted by the previous
   * owner. */
  async releaseRefreshLock(source: string, token: string): Promise<void> {
    await this.db
      .prepare(
        `DELETE FROM refresh_locks WHERE source = ? AND locked_until = ?`,
      )
      .bind(source, token)
      .run();
  }

  /** Rows that never got an embedding (ingestion-time embedding is
   * best-effort), newest first, for the maintenance Workflow's backfill. */
  async listItemsMissingEmbeddings(limit: number): Promise<FeedItem[]> {
    const { results } = await this.db
      .prepare(
        `
      SELECT ${ITEM_COLUMNS} FROM items
      WHERE embedding_json IS NULL
      ORDER BY last_seen_at DESC
      LIMIT ?
    `,
      )
      .bind(limit)
      .all<ItemRow>();
    return results.map((row) => rowToFeedItem(row));
  }

  /** Writes backfilled embeddings. `updateItemClusters`-style chunking keeps
   * each `batch()` well under D1's statement limit. */
  async updateItemEmbeddings(
    entries: ReadonlyArray<{
      source: string;
      externalId: string;
      vector: number[];
    }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const updatedAt = new Date().toISOString();
    const statements = entries.map((entry) =>
      this.db
        .prepare(
          `
        UPDATE items SET embedding_json = ?, embedding_model = ?, updated_at = ?
        WHERE source = ? AND external_id = ?
      `,
        )
        .bind(
          JSON.stringify(entry.vector),
          EMBEDDING_MODEL_ID,
          updatedAt,
          entry.source,
          entry.externalId,
        ),
    );
    const chunkSize = 50;
    for (let offset = 0; offset < statements.length; offset += chunkSize) {
      await this.db.batch(statements.slice(offset, offset + chunkSize));
    }
  }

  /** Sync blob for `keyHash` (SHA-256 of the client's sync key), or null. */
  async getClientState(keyHash: string): Promise<ClientStateRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT key_hash, blob_json, updated_at, created_at FROM client_sync_state WHERE key_hash = ?`,
      )
      .bind(keyHash)
      .first<ClientStateRow>();
    return row
      ? {
          keyHash: row.key_hash,
          blobJson: row.blob_json,
          updatedAt: row.updated_at,
          createdAt: row.created_at,
        }
      : null;
  }

  /** Upserts the blob; `updatedAt` is the server's write clock (LWW ordering
   * inside the blob is the client's `preferencesUpdatedAt`). */
  async putClientState(
    keyHash: string,
    blobJson: string,
    updatedAt: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `
      INSERT INTO client_sync_state (key_hash, blob_json, updated_at, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key_hash) DO UPDATE SET
        blob_json = excluded.blob_json,
        updated_at = excluded.updated_at
    `,
      )
      .bind(keyHash, blobJson, updatedAt, updatedAt)
      .run();
  }

  /**
   * Upserts one archived article and applies the per-key caps in the same
   * `DB.batch` (D1's atomic unit; there is no app-level BEGIN/COMMIT).
   *
   * Eviction is a deterministic newest-first prefix: rows are ranked by
   * `archived_at DESC, url DESC` and the key keeps that prefix while both
   * the running byte total and the row count stay within their caps. The
   * first row that would exceed either cap is evicted together with
   * everything older, so a run of old small archives can never outlive a
   * newer large one. The just-written URL is excluded from deletion even if
   * a misconfigured per-key byte cap is smaller than one article.
   * `saved_articles` is independent of `items`, so the weekly prune never
   * touches archive rows.
   */
  async putSavedArticle(
    write: SavedArticleWrite,
    limits: Pick<SavedArticleLimits, "maxItems" | "maxBytes">,
  ): Promise<void> {
    const upsert = this.db
      .prepare(
        `
      INSERT INTO saved_articles (
        key_hash, url, item_key, title, source, blocks_json, archived_at, size_bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key_hash, url) DO UPDATE SET
        item_key = excluded.item_key,
        title = excluded.title,
        source = excluded.source,
        blocks_json = excluded.blocks_json,
        archived_at = excluded.archived_at,
        size_bytes = excluded.size_bytes
    `,
      )
      .bind(
        write.keyHash,
        write.url,
        write.itemKey,
        write.title,
        write.source,
        JSON.stringify(write.payload),
        write.archivedAt,
        write.sizeBytes,
      );
    const evictOverflow = this.db
      .prepare(
        `
      DELETE FROM saved_articles
      WHERE key_hash = ?
        AND url <> ?
        AND url NOT IN (
          SELECT url FROM (
            SELECT url,
              ROW_NUMBER() OVER (ORDER BY archived_at DESC, url DESC) AS saved_rank,
              SUM(size_bytes) OVER (
                ORDER BY archived_at DESC, url DESC
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
              ) AS running_bytes
            FROM saved_articles
            WHERE key_hash = ?
          )
          WHERE saved_rank <= ? AND running_bytes <= ?
        )
    `,
      )
      .bind(
        write.keyHash,
        write.url,
        write.keyHash,
        limits.maxItems,
        limits.maxBytes,
      );
    await this.db.batch([upsert, evictOverflow]);
  }

  /** One archived article, or null when this key has none (or the stored
   * payload no longer validates). */
  async getSavedArticle(
    keyHash: string,
    url: string,
  ): Promise<SavedArticleRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT key_hash, url, item_key, title, source, blocks_json, archived_at, size_bytes
         FROM saved_articles WHERE key_hash = ? AND url = ? LIMIT 1`,
      )
      .bind(keyHash, url)
      .first<SavedArticleRow>();
    if (!row) return null;
    const payload = parseStoredSavedPayload(row.blocks_json);
    if (!payload) {
      // The client falls back to the live preview, but a corrupt row should
      // be visible in logs rather than presenting as an ordinary cache miss.
      console.warn(
        JSON.stringify({ event: "saved_payload_corrupt", url: row.url }),
      );
      return null;
    }
    return {
      keyHash: row.key_hash,
      url: row.url,
      itemKey: row.item_key,
      title: row.title,
      source: row.source,
      payload,
      archivedAt: row.archived_at,
      sizeBytes: row.size_bytes,
    };
  }

  /** This key's archive, newest first, optionally filtered by a search over
   * titles and archived block text. */
  async listSavedArticles(
    keyHash: string,
    query: string,
    limit: number,
  ): Promise<SavedArticleSummary[]> {
    const conditions = ["key_hash = ?"];
    const args: unknown[] = [keyHash];
    for (const term of searchTermsSql(query)) {
      conditions.push(
        "(lower(title) LIKE ? ESCAPE '\\' OR lower(blocks_json) LIKE ? ESCAPE '\\')",
      );
      const pattern = likePattern(term);
      args.push(pattern, pattern);
    }
    const { results } = await this.db
      .prepare(
        `
      SELECT url, title, source, archived_at, size_bytes FROM saved_articles
      WHERE ${conditions.join(" AND ")}
      ORDER BY archived_at DESC, url DESC
      LIMIT ?
    `,
      )
      .bind(...args, limit > 0 ? limit : -1)
      .all<SavedArticleSummaryRow>();
    return results.map((row) => ({
      url: row.url,
      title: row.title,
      source: row.source,
      archivedAt: row.archived_at,
      sizeBytes: row.size_bytes,
    }));
  }

  /** Row count and stored bytes for one key, for the caps shown to clients. */
  async savedArticleStats(
    keyHash: string,
  ): Promise<{ count: number; totalBytes: number }> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS total_bytes
         FROM saved_articles WHERE key_hash = ?`,
      )
      .bind(keyHash)
      .first<{ count: number; total_bytes: number }>();
    return { count: row?.count ?? 0, totalBytes: row?.total_bytes ?? 0 };
  }

  /** Removes one archived article. Idempotent; returns the deleted row count. */
  async deleteSavedArticle(keyHash: string, url: string): Promise<number> {
    const { meta } = await this.db
      .prepare(`DELETE FROM saved_articles WHERE key_hash = ? AND url = ?`)
      .bind(keyHash, url)
      .run();
    return meta.changes ?? 0;
  }

  async listEmbeddedKeys(
    source: string,
    externalIds: string[],
  ): Promise<Set<string>> {
    if (externalIds.length === 0) return new Set();
    const { results } = await this.db
      .prepare(
        `
      SELECT external_id FROM items
      WHERE source = ? AND embedding_json IS NOT NULL
        AND external_id IN (${externalIds.map(() => "?").join(",")})
    `,
      )
      .bind(source, ...externalIds)
      .all<{ external_id: string }>();
    return new Set(results.map((row) => row.external_id));
  }

  async listFeedItemsForRanking(
    limit: number,
    source: string,
    sources: string[],
  ): Promise<{ items: FeedItem[]; embeddings: Map<string, number[]> }> {
    let query = `SELECT ${RANKING_ITEM_COLUMNS} FROM items`;
    const { conditions, args } = sourceFilterClause(source, sources);
    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(" AND ")}`;
    }

    // The cap belongs in SQL: rows read are metered, and embedding_json is
    // multi-KB per row. The generic date order matches sortFeedItems here
    // because rowToFeedItem uses first_seen_at rather than the GitHub
    // last_seen view for this method.
    query += ` ORDER BY ${feedOrderBySql("", "date")} LIMIT ?`;

    const { results } = await this.db
      .prepare(query)
      .bind(...args, limit > 0 ? limit : -1)
      .all<RankingItemRow>();

    const embeddings = new Map<string, number[]>();
    const items: FeedItem[] = [];
    for (const row of results) {
      const item = rowToFeedItem(row);
      items.push(item);
      if (row.embedding_json) {
        try {
          embeddings.set(itemKey(item), JSON.parse(row.embedding_json));
        } catch {
          // Corrupt/legacy row - treat as unembedded rather than throwing.
        }
      }
    }
    return { items, embeddings };
  }

  async listClusterPool(limit: number): Promise<FeedItem[]> {
    const { results } = await this.db
      .prepare(
        `
      SELECT ${ITEM_COLUMNS} FROM items
      WHERE embedding_json IS NOT NULL
      ORDER BY last_seen_at DESC
      LIMIT ?
    `,
      )
      .bind(limit)
      .all<ItemRow>();
    return results.map((row) => rowToFeedItem(row));
  }

  async listRelatedCandidatePool(
    limit: number,
  ): Promise<{ items: FeedItem[]; embeddings: Map<string, number[]> }> {
    // LIMIT is applied by SQLite against idx_items_last_seen, so the
    // endpoint never reads every row's (multi-KB) vector; rows without an
    // embedding are filtered before the sort.
    const { results } = await this.db
      .prepare(
        `
      SELECT ${RANKING_ITEM_COLUMNS} FROM items
      WHERE embedding_json IS NOT NULL
      ORDER BY last_seen_at DESC
      LIMIT ?
    `,
      )
      .bind(limit)
      .all<RankingItemRow>();
    const items: FeedItem[] = [];
    const embeddings = new Map<string, number[]>();
    for (const row of results) {
      const item = rowToFeedItem(row);
      items.push(item);
      if (!row.embedding_json) continue;
      try {
        const vector = JSON.parse(row.embedding_json);
        if (Array.isArray(vector)) {
          embeddings.set(itemKey(item), vector);
        }
      } catch {
        // Corrupt/legacy row - treat as unembedded rather than throwing.
      }
    }
    return { items, embeddings };
  }

  async listItemEmbeddings(
    items: ReadonlyArray<Pick<FeedItem, "source" | "externalId">>,
  ): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    // D1 caps bound parameters per query; chunk the requested keys.
    const chunkSize = 30;
    for (let offset = 0; offset < items.length; offset += chunkSize) {
      const chunk = items.slice(offset, offset + chunkSize);
      const bySource = new Map<string, string[]>();
      for (const item of chunk) {
        const ids = bySource.get(item.source);
        if (ids) {
          ids.push(item.externalId);
        } else {
          bySource.set(item.source, [item.externalId]);
        }
      }
      const conditions: string[] = [];
      const args: unknown[] = [];
      for (const [source, externalIds] of bySource) {
        conditions.push(
          `(source = ? AND external_id IN (${externalIds.map(() => "?").join(",")}))`,
        );
        args.push(source, ...externalIds);
      }
      const { results } = await this.db
        .prepare(
          `
        SELECT source, external_id, embedding_json FROM items
        WHERE embedding_json IS NOT NULL AND (${conditions.join(" OR ")})
      `,
        )
        .bind(...args)
        .all<{
          source: string;
          external_id: string;
          embedding_json: string | null;
        }>();
      for (const row of results) {
        if (!row.embedding_json) continue;
        try {
          const vector = JSON.parse(row.embedding_json);
          if (Array.isArray(vector)) {
            out.set(
              itemKey({ source: row.source, externalId: row.external_id }),
              vector,
            );
          }
        } catch {
          // Corrupt/legacy row - treat as unembedded rather than throwing.
        }
      }
    }
    return out;
  }

  async listItemStatHistory(
    source: string,
    externalIds: string[],
    windows: ReadonlyArray<MomentumBaselineWindow>,
  ): Promise<Map<string, ItemStatObservation[]>> {
    const out = new Map<string, ItemStatObservation[]>();
    if (externalIds.length === 0 || windows.length === 0) return out;
    // D1 caps bound parameters per query; chunk the requested keys.
    const chunkSize = 40;
    for (const window of windows) {
      for (let offset = 0; offset < externalIds.length; offset += chunkSize) {
        const chunk = externalIds.slice(offset, offset + chunkSize);
        const { results } = await this.db
          .prepare(
            `
        SELECT external_id, observed_at, value FROM item_stats
        WHERE source = ? AND observed_at >= ? AND observed_at <= ?
          AND external_id IN (${chunk.map(() => "?").join(",")})
        ORDER BY observed_at ASC
      `,
          )
          .bind(source, window.startIso, window.endIso, ...chunk)
          .all<{ external_id: string; observed_at: string; value: number }>();
        for (const row of results) {
          const history = out.get(row.external_id);
          const observation = { observedAt: row.observed_at, value: row.value };
          if (history) {
            history.push(observation);
          } else {
            out.set(row.external_id, [observation]);
          }
        }
      }
    }
    // Windows do not overlap, but keep the ascending-time contract.
    for (const history of out.values()) {
      history.sort((a, b) => (a.observedAt < b.observedAt ? -1 : 1));
    }
    return out;
  }

  async updateItemClusters(
    assignments: ReadonlyArray<{
      source: string;
      externalId: string;
      clusterId: string;
    }>,
  ): Promise<void> {
    const chunkSize = 40;
    for (let offset = 0; offset < assignments.length; offset += chunkSize) {
      const chunk = assignments.slice(offset, offset + chunkSize);
      const statements = chunk.map((assignment) =>
        this.db
          .prepare(
            `
        UPDATE items SET cluster_id = coalesce(cluster_id, ?)
        WHERE source = ? AND external_id = ?
      `,
          )
          .bind(assignment.clusterId, assignment.source, assignment.externalId),
      );
      const clusterIds = [...new Set(chunk.map((entry) => entry.clusterId))];
      statements.push(this.clusterSizeStatement(clusterIds));
      statements.push(...this.clusterPrimaryStatements(clusterIds));
      await this.db.batch(statements);
    }
  }

  /** Recomputes `cluster_size` for every stored member of the given
   * clusters, so joining items update the rows already on disk too. */
  private clusterSizeStatement(clusterIds: string[]): D1PreparedStatement {
    return this.db
      .prepare(
        `
      UPDATE items SET cluster_size = (
        SELECT COUNT(*) FROM items AS member WHERE member.cluster_id = items.cluster_id
      )
      WHERE cluster_id IN (${clusterIds.map(() => "?").join(",")})
    `,
      )
      .bind(...clusterIds);
  }

  /** Re-elects the All-view survivor for the given clusters after their
   * membership or ordering changed: clear the flags, then mark the rank-1
   * member using the same order as the All-view page query. */
  private clusterPrimaryStatements(
    clusterIds: string[],
  ): D1PreparedStatement[] {
    if (clusterIds.length === 0) return [];
    const placeholders = clusterIds.map(() => "?").join(",");
    return [
      this.db
        .prepare(
          `UPDATE items SET is_primary = 0 WHERE cluster_id IN (${placeholders})`,
        )
        .bind(...clusterIds),
      this.db
        .prepare(
          `
      UPDATE items SET is_primary = 1
      WHERE id IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
            PARTITION BY cluster_id
            ORDER BY feed_sort_at DESC, first_seen_at DESC,
              source_rank ASC, source ASC, external_id ASC
          ) AS rn
          FROM items
          WHERE cluster_id IN (${placeholders})
        )
        WHERE rn = 1
      )
    `,
        )
        .bind(...clusterIds),
    ];
  }

  async saveDigest(digest: DigestRecord): Promise<void> {
    await this.db
      .prepare(
        `
      INSERT INTO digests (window_start, window_end, source_scope, body_json, model, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
      )
      .bind(
        digest.windowStart,
        digest.windowEnd,
        digest.sourceScope,
        JSON.stringify(digest.body),
        digest.model,
        digest.createdAt,
      )
      .run();
  }

  async getLatestDigest(sourceScope: string): Promise<DigestRecord | null> {
    const row = await this.db
      .prepare(
        `
      SELECT id, window_start, window_end, source_scope, body_json, model, created_at
      FROM digests
      WHERE source_scope = ?
      ORDER BY window_end DESC, id DESC
      LIMIT 1
    `,
      )
      .bind(sourceScope)
      .first<DigestRow>();
    return row ? rowToDigestRecord(row) : null;
  }

  async listDigests(limit: number, offset: number): Promise<DigestRecord[]> {
    const { results } = await this.db
      .prepare(
        `
      SELECT id, window_start, window_end, source_scope, body_json, model, created_at
      FROM digests
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `,
      )
      .bind(limit, offset)
      .all<DigestRow>();
    const out: DigestRecord[] = [];
    for (const row of results) {
      const record = rowToDigestRecord(row);
      // A corrupt row should hide itself, not blank the whole history page.
      if (record) out.push(record);
    }
    return out;
  }

  async getItemSummary(url: string): Promise<StoredSummary | null> {
    const row = await this.db
      .prepare(
        `
      SELECT url, summary_markdown, model, created_at
      FROM item_summaries
      WHERE url = ?
      LIMIT 1
    `,
      )
      .bind(url)
      .first<{
        url: string;
        summary_markdown: string;
        model: string;
        created_at: string;
      }>();
    return row
      ? {
          url: row.url,
          summaryMarkdown: row.summary_markdown,
          model: row.model,
          createdAt: row.created_at,
        }
      : null;
  }

  async upsertItemSummary(summary: StoredSummary): Promise<void> {
    await this.db
      .prepare(
        `
      INSERT INTO item_summaries (url, summary_markdown, model, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET
        summary_markdown = excluded.summary_markdown,
        model = excluded.model,
        created_at = excluded.created_at
    `,
      )
      .bind(
        summary.url,
        summary.summaryMarkdown,
        summary.model,
        summary.createdAt,
      )
      .run();
  }

  async latestDigestId(): Promise<number> {
    const row = await this.db
      .prepare(`SELECT MAX(id) AS id FROM digests`)
      .first<{ id: number | null }>();
    return row?.id ?? 0;
  }

  async findItemsByKeys(keys: string[]): Promise<FeedItem[]> {
    const pairs = keys
      .map(parseItemKey)
      .filter((pair): pair is [string, string] => pair !== null);
    if (pairs.length === 0) return [];
    // D1 caps bound parameters per query (100); chunk so a full history page
    // (many digests × citations) resolves in a handful of queries.
    const chunkSize = 45;
    const seen = new Set<string>();
    const out: FeedItem[] = [];
    for (let offset = 0; offset < pairs.length; offset += chunkSize) {
      const chunk = pairs.slice(offset, offset + chunkSize);
      const placeholders = chunk.map(() => "(?, ?)").join(", ");
      const { results } = await this.db
        .prepare(
          `
        SELECT ${ITEM_COLUMNS} FROM items
        WHERE (source, external_id) IN (${placeholders})
      `,
        )
        .bind(...chunk.flat())
        .all<ItemRow>();
      for (const row of results) {
        const key = `${row.source} ${row.external_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(rowToFeedItem(row));
      }
    }
    return out;
  }

  async listFeeds(): Promise<FeedRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${FEED_COLUMNS} FROM feeds ORDER BY sort_order ASC, id ASC`,
      )
      .all<FeedRow>();
    return results.map(rowToFeedRecord);
  }

  async listCategories(): Promise<CategoryRecord[]> {
    const [{ results: rows }, { results: links }] = await Promise.all([
      this.db
        .prepare(
          `SELECT id, name, sort_order FROM categories ORDER BY sort_order ASC, id ASC`,
        )
        .all<CategoryRow>(),
      this.db
        .prepare(
          `SELECT category_id, source FROM category_sources ORDER BY category_id ASC, source ASC`,
        )
        .all<CategorySourceRow>(),
    ]);
    const sourcesByCategory = new Map<number, string[]>();
    for (const link of links) {
      const sources = sourcesByCategory.get(link.category_id) ?? [];
      sources.push(link.source);
      sourcesByCategory.set(link.category_id, sources);
    }
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      sortOrder: row.sort_order,
      sources: sourcesByCategory.get(row.id) ?? [],
    }));
  }

  async getFeedIcon(feedId: number): Promise<StoredFeedIcon | null> {
    const row = await this.db
      .prepare(`SELECT content_type, data FROM feed_icons WHERE feed_id = ?`)
      .bind(feedId)
      .first<FeedIconRow>();
    if (!row) return null;
    return {
      data: blobToArrayBuffer(row.data),
      contentType: row.content_type,
    };
  }

  async saveFeedIcon(feedId: number, icon: StoredFeedIcon): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO feed_icons (feed_id, content_type, data, fetched_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(
        feedId,
        icon.contentType,
        new Uint8Array(icon.data),
        new Date().toISOString(),
      )
      .run();
  }

  async saveFeedRefresh(
    feedId: number,
    state: FeedRefreshState,
  ): Promise<void> {
    if (!state.ok) {
      await this.db
        .prepare(`UPDATE feeds SET last_error = ? WHERE id = ?`)
        .bind((state.error ?? "refresh failed").slice(0, 500), feedId)
        .run();
      return;
    }
    await this.db
      .prepare(
        `
      UPDATE feeds SET
        last_fetched_at = ?,
        last_error = NULL,
        etag = coalesce(?, etag),
        last_modified = coalesce(?, last_modified),
        title = CASE WHEN ? <> '' THEN ? ELSE title END,
        site_url = CASE WHEN ? <> '' THEN ? ELSE site_url END
      WHERE id = ?
    `,
      )
      .bind(
        state.attemptedAtIso,
        state.etag ?? null,
        state.lastModified ?? null,
        state.title ?? "",
        state.title ?? "",
        state.siteUrl ?? "",
        state.siteUrl ?? "",
        feedId,
      )
      .run();
  }
}

/** D1 returns BLOB columns as ArrayBuffers; Node's test SQLite returns
 * Uint8Arrays. Normalize both (and the number[] fallback older runtimes can
 * produce) to the ArrayBuffer the icon response serves. */
function blobToArrayBuffer(
  value: ArrayBuffer | Uint8Array | number[],
): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(
      value.byteOffset,
      value.byteOffset + value.byteLength,
    ) as ArrayBuffer;
  }
  return new Uint8Array(value).buffer;
}

function rowToFeedRecord(row: FeedRow): FeedRecord {
  return {
    id: row.id,
    url: row.url,
    // An admin-edited name wins; otherwise the feed document's own title.
    title: row.title_override.trim() || row.title,
    siteUrl: row.site_url,
    etag: row.etag ?? undefined,
    lastModified: row.last_modified ?? undefined,
    enabled: row.enabled !== 0,
    lastFetchedAt: row.last_fetched_at ?? undefined,
    lastError: row.last_error ?? undefined,
  };
}

/** Shared row mapping for the digest reads. Returns null for a row whose
 * stored body no longer validates, so callers can skip it. */
function rowToDigestRecord(row: DigestRow): DigestRecord | null {
  let body: unknown;
  try {
    body = JSON.parse(row.body_json);
  } catch {
    return null;
  }
  if (!isDigestBody(body)) return null;
  return {
    id: row.id,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    sourceScope: row.source_scope,
    body,
    model: row.model,
    createdAt: row.created_at,
  };
}

/**
 * SQL equivalent of core/sources/listInMemory.ts's sortFeedItems. The date
 * order dates a card by last_seen_at in the explicit GitHub view and by
 * first_seen_at everywhere else; its non-GitHub clause is byte-for-byte the
 * expression order of idx_items_feed_order (migrations/0001_init.sql), so the
 * planner can satisfy ORDER BY with that index; keep the two in sync.
 * Momentum prepends the velocity expression (see momentumRankValue) and then
 * falls back to the same date order.
 */
export function feedOrderBySql(
  viewSource: string,
  sort: FeedSort = "date",
): string {
  const dateOrder =
    viewSource.trim().toLowerCase() === "github"
      ? "coalesce(published_at, last_seen_at) DESC, last_seen_at DESC, source_rank ASC, source ASC, external_id ASC"
      : "coalesce(published_at, first_seen_at) DESC, first_seen_at DESC, source_rank ASC, source ASC, external_id ASC";
  if (sort !== "momentum") return dateOrder;
  // Must stay in sync with momentumRankValue() in core/momentum.ts: velocity
  // desc, then the same date tiebreak. velocity is generated from the same
  // metadata fields, so explicit source views can use its index.
  return `velocity DESC, ${dateOrder}`;
}

/** Oldest observation kept after each save. The extra day past the 7-day
 * window absorbs hourly refresh jitter so the 7d baseline always exists. */
function statsCutoffIso(observedAtIso: string): string {
  const observedAt = Date.parse(observedAtIso);
  const cutoff = Number.isNaN(observedAt)
    ? Date.now() - MOMENTUM_HISTORY_WINDOW_MS
    : observedAt - MOMENTUM_HISTORY_WINDOW_MS;
  return new Date(cutoff).toISOString();
}

/** Splits an `itemKey()` ("source externalId") back into its parts. */
function parseItemKey(key: string): [string, string] | null {
  const space = key.indexOf(" ");
  if (space <= 0 || space === key.length - 1) return null;
  return [key.slice(0, space), key.slice(space + 1)];
}

function sourceFilterClause(
  source: string,
  sources: string[],
  columnPrefix = "",
): { conditions: string[]; args: unknown[] } {
  const trimmedSource = source.trim();
  if (trimmedSource !== "") {
    return {
      conditions: [`${columnPrefix}source = ?`],
      args: [trimmedSource],
    };
  }
  if (sources.length > 0) {
    return {
      conditions: [
        `${columnPrefix}source IN (${sources.map(() => "?").join(",")})`,
      ],
      args: [...sources],
    };
  }
  return { conditions: [], args: [] };
}

// Tokens as the unicode61 tokenizer sees them. Every FTS5 operator character
// (quotes, parentheses, '-', '*', NEAR/OR/AND) is a separator, so user input
// can only produce a conjunction of quoted prefix terms.
const FTS_TOKEN = /[\p{L}\p{N}]+/gu;

/** Builds the MATCH expression for a raw user query; "" when there is no
 * searchable token. */
function ftsMatchExpression(raw: string): string {
  const tokens = raw.toLowerCase().match(FTS_TOKEN) ?? [];
  return tokens.map((token) => `"${token}"*`).join(" AND ");
}

function rowToFeedItem(row: ItemRow, viewSource = ""): FeedItem {
  return {
    source: row.source,
    externalId: row.external_id,
    title: row.title,
    url: row.url,
    summary: row.summary ?? undefined,
    author: row.author ?? undefined,
    score: row.score ?? undefined,
    commentsUrl: row.comments_url ?? undefined,
    publishedAt: row.published_at ?? undefined,
    fetchedAt: fetchedAtForView(
      row.source,
      row.first_seen_at,
      row.last_seen_at,
      viewSource,
    ),
    sourceRank: row.source_rank,
    metadata: row.metadata_json ? JSON.parse(row.metadata_json) : {},
    clusterId: row.cluster_id ?? undefined,
    clusterSize: row.cluster_size,
  };
}

function distinctClusterIds(items: FeedItem[]): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.clusterId) ids.add(item.clusterId);
  }
  return [...ids];
}

function searchTermsSql(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  return trimmed
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== "");
}

function likePattern(term: string): string {
  const escaped = term
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
  return `%${escaped}%`;
}
