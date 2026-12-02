// D1Repository saved-article methods (issue #48): the read-later archive is
// keyed by the sync-key hash plus URL, capped per key with oldest-first
// eviction, and stored independently of `items` so the weekly prune never
// deletes it. The real migrations run through Node's built-in SQLite with a
// minimal D1-shaped adapter.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildSavedArticlePayload,
  type SavedArticlePayload,
} from "../../../core/saved.ts";
import { D1Repository } from "../src/repository.ts";

function openMigratedDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  return db;
}

function asD1(db: DatabaseSync): D1Database {
  const prepare = (sql: string) => {
    const statement = (params: unknown[]) => ({
      bind: (...next: unknown[]) => statement(next),
      all: async () => ({ results: db.prepare(sql).all(...params) }),
      first: async () => db.prepare(sql).all(...params)[0] ?? null,
      run: async () => {
        const result = db.prepare(sql).run(...params);
        return {
          success: true,
          meta: { changes: Number(result.changes ?? 0) },
        };
      },
    });
    return statement([]);
  };
  // D1 runs a batch as one atomic transaction; mirror that with SQLite.
  const batch = async (
    statements: Array<{ run: () => Promise<unknown> }>,
  ): Promise<unknown[]> => {
    const results: unknown[] = [];
    db.exec("BEGIN");
    try {
      for (const statement of statements) {
        results.push(await statement.run());
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return results;
  };
  return { prepare, batch } as unknown as D1Database;
}

function rawPreview(url: string, title: string, body: string) {
  return {
    url,
    title,
    site_name: "example.com",
    byline: null,
    published_at: null,
    reading_minutes: 1,
    blocks: [{ type: "paragraph", text: body }],
  };
}

function builtPayload(url: string, title: string, body: string): {
  payload: SavedArticlePayload;
  sizeBytes: number;
} {
  const result = buildSavedArticlePayload(rawPreview(url, title, body), title);
  if (!result.ok) throw new Error("fixture payload rejected");
  return { payload: result.payload, sizeBytes: result.sizeBytes };
}

function save(
  repo: D1Repository,
  keyHash: string,
  url: string,
  title: string,
  body: string,
  archivedAt: string,
  limits = { maxItems: 200, maxBytes: 16 * 1024 * 1024 },
): Promise<void> {
  const { payload, sizeBytes } = builtPayload(url, title, body);
  return repo.putSavedArticle(
    {
      keyHash,
      url,
      itemKey: `hackernews ${url}`,
      title,
      source: "hackernews",
      payload,
      archivedAt,
      sizeBytes,
    },
    limits,
  );
}

function seedItem(db: DatabaseSync, externalId: string, title: string): void {
  db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at, cluster_id, cluster_size
    ) VALUES ('hackernews', ?, ?, ?, NULL, NULL, NULL, NULL, NULL, 1, '{}',
      '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z',
      '2026-11-01T00:00:00.000Z', NULL, 1)
  `).run(externalId, title, `https://example.com/${externalId}`);
}

let db: DatabaseSync;
let repo: D1Repository;

beforeEach(() => {
  db = openMigratedDb();
  repo = new D1Repository(asD1(db));
});

describe("saved articles", () => {
  it("round-trips one article and isolates keys by their hash", async () => {
    const url = "https://example.com/a";
    await save(repo, "key-a", url, "Article A", "body a", "2026-12-01T00:00:00.000Z");
    await save(repo, "key-b", url, "Article B", "body b", "2026-12-02T00:00:00.000Z");

    const a = await repo.getSavedArticle("key-a", url);
    const b = await repo.getSavedArticle("key-b", url);
    expect(a?.title).toBe("Article A");
    expect(a?.payload.blocks).toEqual([
      { type: "paragraph", text: "body a" },
    ]);
    expect(b?.title).toBe("Article B");
    expect(await repo.getSavedArticle("key-c", url)).toBeNull();
  });

  it("lists newest first and searches titles and archived bodies", async () => {
    await save(repo, "key", "https://example.com/old", "Old", "rust async runtimes", "2026-12-01T00:00:00.000Z");
    await save(repo, "key", "https://example.com/new", "New", "cooking pasta", "2026-12-03T00:00:00.000Z");
    await save(repo, "key", "https://example.com/mid", "Rust guide", "systems", "2026-12-02T00:00:00.000Z");

    expect((await repo.listSavedArticles("key", "", 10)).map((r) => r.title)).toEqual([
      "New",
      "Rust guide",
      "Old",
    ]);
    expect(
      (await repo.listSavedArticles("key", "rust", 10)).map((r) => r.title).sort(),
    ).toEqual(["Old", "Rust guide"]);
    expect(
      (await repo.listSavedArticles("key", "pasta", 10)).map((r) => r.title),
    ).toEqual(["New"]);
  });

  it("reports the per-key count and stored bytes", async () => {
    await save(repo, "key", "https://example.com/a", "A", "one", "2026-12-01T00:00:00.000Z");
    await save(repo, "key", "https://example.com/b", "B", "two", "2026-12-02T00:00:00.000Z");
    await save(repo, "other", "https://example.com/c", "C", "three", "2026-12-03T00:00:00.000Z");

    const stats = await repo.savedArticleStats("key");
    expect(stats.count).toBe(2);
    expect(stats.totalBytes).toBeGreaterThan(0);
  });

  it("deletes one article idempotently", async () => {
    await save(repo, "key", "https://example.com/a", "A", "one", "2026-12-01T00:00:00.000Z");
    expect(await repo.deleteSavedArticle("key", "https://example.com/a")).toBe(1);
    expect(await repo.deleteSavedArticle("key", "https://example.com/a")).toBe(0);
    expect(await repo.getSavedArticle("key", "https://example.com/a")).toBeNull();
  });

  it("evicts the oldest archive once a key exceeds its article cap", async () => {
    const limits = { maxItems: 2, maxBytes: 16 * 1024 * 1024 };
    await save(repo, "key", "https://example.com/1", "One", "1", "2026-12-01T00:00:00.000Z", limits);
    await save(repo, "key", "https://example.com/2", "Two", "2", "2026-12-02T00:00:00.000Z", limits);
    await save(repo, "key", "https://example.com/3", "Three", "3", "2026-12-03T00:00:00.000Z", limits);

    const items = await repo.listSavedArticles("key", "", 10);
    expect(items.map((item) => item.title)).toEqual(["Three", "Two"]);
    expect(await repo.getSavedArticle("key", "https://example.com/1")).toBeNull();
  });

  it("evicts the oldest archive once a key exceeds its byte cap", async () => {
    const { sizeBytes } = builtPayload("https://example.com/x", "X", "x");
    // Two payloads fit; the third write pushes the oldest row over the cap.
    const limits = { maxItems: 200, maxBytes: sizeBytes * 2 + 64 };
    await save(repo, "key", "https://example.com/1", "One", "1", "2026-12-01T00:00:00.000Z", limits);
    await save(repo, "key", "https://example.com/2", "Two", "2", "2026-12-02T00:00:00.000Z", limits);
    await save(repo, "key", "https://example.com/3", "Three", "3", "2026-12-03T00:00:00.000Z", limits);

    expect(
      (await repo.listSavedArticles("key", "", 10)).map((item) => item.title),
    ).toEqual(["Three", "Two"]);
  });

  it("evicts as a newest-first prefix with varied payload sizes", async () => {
    const small = (url: string, title: string) =>
      builtPayload(url, title, "small body");
    const smallB = small("https://example.com/b", "B");
    const keep = small("https://example.com/d", "D");
    const large = builtPayload(
      "https://example.com/c",
      "C",
      "x".repeat(4_000),
    );
    // The newest small fits with the one below it; the large row would push
    // the prefix over the cap. Older smalls would fit individually after
    // dropping the large, but oldest-first eviction must drop them too.
    const limits = {
      maxItems: 200,
      maxBytes: keep.sizeBytes + smallB.sizeBytes * 2 + 64,
    };
    await save(repo, "key", "https://example.com/a", "A", "small body", "2026-12-01T00:00:00.000Z", limits);
    await save(repo, "key", "https://example.com/b", "B", "small body", "2026-12-02T00:00:00.000Z", limits);
    const largeState = { ...large };
    await repo.putSavedArticle(
      {
        keyHash: "key",
        url: "https://example.com/c",
        itemKey: "hackernews c",
        title: "C",
        source: "hackernews",
        payload: largeState.payload,
        archivedAt: "2026-12-03T00:00:00.000Z",
        sizeBytes: largeState.sizeBytes,
      },
      limits,
    );
    await save(repo, "key", "https://example.com/d", "D", "small body", "2026-12-04T00:00:00.000Z", limits);

    expect(
      (await repo.listSavedArticles("key", "", 10)).map((item) => item.title),
    ).toEqual(["D"]);
  });

  it("always keeps the article just written, even under a tiny byte cap", async () => {
    const limits = { maxItems: 200, maxBytes: 1 };
    await save(repo, "key", "https://example.com/old", "Old", "old", "2026-12-01T00:00:00.000Z", limits);
    await save(repo, "key", "https://example.com/new", "New", "new", "2026-12-02T00:00:00.000Z", limits);

    expect(await repo.getSavedArticle("key", "https://example.com/new")).not.toBeNull();
    expect(await repo.getSavedArticle("key", "https://example.com/old")).toBeNull();
  });

  it("upserts an existing URL instead of duplicating it", async () => {
    const url = "https://example.com/a";
    await save(repo, "key", url, "First", "old body", "2026-12-01T00:00:00.000Z");
    await save(repo, "key", url, "Second", "new body", "2026-12-02T00:00:00.000Z");

    expect((await repo.listSavedArticles("key", "", 10)).length).toBe(1);
    const record = await repo.getSavedArticle("key", url);
    expect(record?.title).toBe("Second");
    expect(record?.archivedAt).toBe("2026-12-02T00:00:00.000Z");
  });

  it("survives the weekly prune of feed items", async () => {
    seedItem(db, "new", "New story");
    seedItem(db, "old", "Old story");
    await save(repo, "key", "https://example.com/old", "Old story", "archived body", "2026-12-01T00:00:00.000Z");

    const pruned = await repo.pruneOldItems(1);
    expect(pruned).toBe(1);
    expect(await repo.getSavedArticle("key", "https://example.com/old")).not.toBeNull();
  });

  it("treats an unreadable stored payload as missing", async () => {
    await save(repo, "key", "https://example.com/a", "A", "body", "2026-12-01T00:00:00.000Z");
    db.prepare(
      `UPDATE saved_articles SET blocks_json = 'not json' WHERE key_hash = 'key'`,
    ).run();
    expect(await repo.getSavedArticle("key", "https://example.com/a")).toBeNull();
  });
});
