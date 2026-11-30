// D1-backed FeedRepository. Mirrors internal/repository/sqlite.go: SQL
// handles source/search filtering (same as the Go app's WHERE clause);
// sorting and pagination happen in application memory via the shared
// core/sources/listInMemory.ts helpers, not in SQL — same design as Go's
// ListFeedItems, for the same reason (the dataset is small).

import type {
  DigestRecord,
  FeedItem,
  SyncState,
} from "../../../core/domain.ts";
import type { FeedRepository } from "../../../core/ports.ts";
import { isDigestBody } from "../../../core/digest.ts";
import { itemKey } from "../../../core/personalize/rank.ts";
import {
  fetchedAtForView,
  paginate,
  sortFeedItems,
} from "../../../core/sources/listInMemory.ts";
import { MODEL_ID as EMBEDDING_MODEL_ID } from "./embedder.ts";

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
}

interface RankingItemRow extends ItemRow {
  embedding_json: string | null;
}

interface SyncStateRow {
  source: string;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  item_count: number;
}

interface DigestRow {
  window_start: string;
  window_end: string;
  source_scope: string;
  body_json: string;
  model: string;
  created_at: string;
}

const ITEM_COLUMNS =
  "source, external_id, title, url, summary, author, score, comments_url, published_at, source_rank, metadata_json, first_seen_at, last_seen_at";
// Only listFeedItemsForRanking needs embedding_json — keeping it off the
// base ITEM_COLUMNS list means the home page and /api/items don't pay for
// reading every item's (multi-KB) vector on every request.
const RANKING_ITEM_COLUMNS = `${ITEM_COLUMNS}, embedding_json`;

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
        first_seen_at, last_seen_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        fetchedAtIso,
        fetchedAtIso,
        fetchedAtIso,
      );
    });

    const upsertSyncState = this.db
      .prepare(
        `
      INSERT INTO sync_state (source, last_attempt_at, last_success_at, last_error, item_count)
      VALUES (?, ?, ?, NULL, ?)
      ON CONFLICT(source) DO UPDATE SET
        last_attempt_at = excluded.last_attempt_at,
        last_success_at = excluded.last_success_at,
        last_error = NULL,
        item_count = excluded.item_count
    `,
      )
      .bind(source, fetchedAtIso, fetchedAtIso, items.length);

    await this.db.batch([...statements, upsertSyncState]);
  }

  async recordFailure(
    source: string,
    attemptedAtIso: string,
    message: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `
      INSERT INTO sync_state (source, last_attempt_at, last_success_at, last_error, item_count)
      VALUES (?, ?, NULL, ?, 0)
      ON CONFLICT(source) DO UPDATE SET
        last_attempt_at = excluded.last_attempt_at,
        last_error = excluded.last_error
    `,
      )
      .bind(source, attemptedAtIso, message.slice(0, 500))
      .run();
  }

  async listSourceStates(): Promise<Record<string, SyncState>> {
    const { results } = await this.db
      .prepare(
        `SELECT source, last_attempt_at, last_success_at, last_error, item_count FROM sync_state`,
      )
      .all<SyncStateRow>();
    const out: Record<string, SyncState> = {};
    for (const row of results) {
      out[row.source] = {
        source: row.source,
        lastAttemptAt: row.last_attempt_at ?? undefined,
        lastSuccessAt: row.last_success_at ?? undefined,
        lastError: row.last_error ?? undefined,
        itemCount: row.item_count,
      };
    }
    return out;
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

  async listFeedItems(
    limit: number,
    offset: number,
    source: string,
    sources: string[],
    searchQuery: string,
  ): Promise<FeedItem[]> {
    let query = `SELECT ${ITEM_COLUMNS} FROM items`;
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

    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(" AND ")}`;
    }

    const { results } = await this.db
      .prepare(query)
      .bind(...args)
      .all<ItemRow>();
    const items = sortFeedItems(
      results.map((row) => rowToFeedItem(row, source)),
    );
    return paginate(items, limit, offset);
  }

  async countTotalItems(): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COUNT(*) as count FROM items`)
      .first<{ count: number }>();
    return row?.count ?? 0;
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

    const { results } = await this.db
      .prepare(query)
      .bind(...args)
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
          // Corrupt/legacy row — treat as unembedded rather than throwing.
        }
      }
    }
    return { items: paginate(sortFeedItems(items), limit, 0), embeddings };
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
      SELECT window_start, window_end, source_scope, body_json, model, created_at
      FROM digests
      WHERE source_scope = ?
      ORDER BY window_end DESC, id DESC
      LIMIT 1
    `,
      )
      .bind(sourceScope)
      .first<DigestRow>();
    if (!row) return null;
    let body: unknown;
    try {
      body = JSON.parse(row.body_json);
    } catch {
      return null;
    }
    if (!isDigestBody(body)) return null;
    return {
      windowStart: row.window_start,
      windowEnd: row.window_end,
      sourceScope: row.source_scope,
      body,
      model: row.model,
      createdAt: row.created_at,
    };
  }

  async findItemsByKeys(keys: string[]): Promise<FeedItem[]> {
    // D1 caps bound parameters per query (100); a digest can never produce
    // more than 5 bullets × 3 citations, but the cap keeps a hand-edited or
    // future-format row from exceeding the limit.
    const pairs = keys
      .slice(0, 45)
      .map(parseItemKey)
      .filter((pair): pair is [string, string] => pair !== null);
    if (pairs.length === 0) return [];
    const placeholders = pairs.map(() => "(?, ?)").join(", ");
    const { results } = await this.db
      .prepare(
        `
      SELECT ${ITEM_COLUMNS} FROM items
      WHERE (source, external_id) IN (${placeholders})
    `,
      )
      .bind(...pairs.flat())
      .all<ItemRow>();
    return results.map((row) => rowToFeedItem(row));
  }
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
): { conditions: string[]; args: unknown[] } {
  const trimmedSource = source.trim();
  if (trimmedSource !== "") {
    return { conditions: ["source = ?"], args: [trimmedSource] };
  }
  if (sources.length > 0) {
    return {
      conditions: [`source IN (${sources.map(() => "?").join(",")})`],
      args: [...sources],
    };
  }
  return { conditions: [], args: [] };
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
  };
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
