// D1Repository.searchItemsByFts and the 0010 FTS5 migration. These tests
// drive the real migration SQL and production query through Node's built-in
// SQLite, so the external-content triggers, the delete-before-update order,
// bm25 weighting, and query sanitization are checked against SQLite itself
// rather than a hand-written fake.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeedItem } from "../../../core/domain.ts";
import { D1Repository } from "../src/repository.ts";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

/** Applies every migration up to and including `last`. */
function openMigratedDb(last = "9999"): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const file of migrationFiles()) {
    if (file > last) break;
    db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), "utf8"));
  }
  return db;
}

function applyRemainingMigrations(db: DatabaseSync, after: string): void {
  for (const file of migrationFiles()) {
    if (file <= after) continue;
    db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), "utf8"));
  }
}

/** Minimal D1Database surface used by D1Repository. */
function asD1(db: DatabaseSync): D1Database {
  const wrap = (sql: string, params: unknown[]) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => ({
      meta: { changes: Number(db.prepare(sql).run(...params).changes) },
    }),
  });
  return {
    prepare: (sql: string) => wrap(sql, []),
    batch: async (statements: unknown[]) =>
      Promise.all(
        (statements as Array<{ run: () => Promise<unknown> }>).map(
          (statement) => statement.run(),
        ),
      ),
  } as unknown as D1Database;
}

function item(
  overrides: Partial<FeedItem> &
    Pick<FeedItem, "source" | "externalId" | "title">,
): FeedItem {
  return {
    url: `https://example.com/${overrides.externalId}`,
    sourceRank: 1,
    metadata: {},
    ...overrides,
  };
}

/** Runs the external-content integrity check; a diverged index or the
 * SQLITE_CORRUPT_VTAB path throws here. */
function expectIndexIntact(db: DatabaseSync): void {
  expect(() =>
    db.exec(`INSERT INTO items_fts(items_fts) VALUES ('integrity-check')`),
  ).not.toThrow();
}

describe("0010 FTS migration", () => {
  it("backfills rows that existed before the migration ran", async () => {
    const db = openMigratedDb("0008");
    db.prepare(
      `INSERT INTO items (
        source, external_id, title, url, summary, author, score, comments_url,
        published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
        updated_at
      ) VALUES (
        'hackernews', 'legacy-1', 'Legacy Rust ownership story',
        'https://example.com/legacy', NULL, NULL, NULL, NULL, NULL, 1, '{}',
        '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z'
      )`,
    ).run();

    applyRemainingMigrations(db, "0008");

    const repo = new D1Repository(asD1(db));
    const items = await repo.searchItemsByFts("rust ownership", 10, "", []);
    expect(items.map((entry) => entry.externalId)).toEqual(["legacy-1"]);
  });
});

describe("D1Repository.searchItemsByFts", () => {
  let db: DatabaseSync;
  let repo: D1Repository;
  const fetchedAt = "2026-12-01T00:00:00.000Z";

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("ranks a title match above a summary-only match", async () => {
    await repo.saveSnapshot(
      "hackernews",
      fetchedAt,
      [
        item({
          source: "hackernews",
          externalId: "title-match",
          title: "Rust ownership guide",
          summary: "A deep dive.",
        }),
        item({
          source: "hackernews",
          externalId: "summary-match",
          title: "Memory safety guide",
          summary: "rust rust rust ownership explained",
        }),
      ],
      new Map(),
    );

    const items = await repo.searchItemsByFts("rust", 10, "", []);
    expect(items.map((entry) => entry.externalId)).toEqual([
      "title-match",
      "summary-match",
    ]);
  });

  it("scopes matches to the active source or source set", async () => {
    await repo.saveSnapshot(
      "hackernews",
      fetchedAt,
      [
        item({
          source: "hackernews",
          externalId: "hn-rust",
          title: "Rust on Hacker News",
        }),
      ],
      new Map(),
    );
    await repo.saveSnapshot(
      "github",
      fetchedAt,
      [
        item({
          source: "github",
          externalId: "gh-rust",
          title: "Rust repository",
        }),
      ],
      new Map(),
    );

    const all = await repo.searchItemsByFts("rust", 10, "", []);
    expect(all.map((entry) => entry.externalId).sort()).toEqual([
      "gh-rust",
      "hn-rust",
    ]);

    const one = await repo.searchItemsByFts("rust", 10, "github", []);
    expect(one.map((entry) => entry.externalId)).toEqual(["gh-rust"]);

    const subset = await repo.searchItemsByFts("rust", 10, "", ["hackernews"]);
    expect(subset.map((entry) => entry.externalId)).toEqual(["hn-rust"]);
  });

  it("matches hostnames from the item URL", async () => {
    await repo.saveSnapshot(
      "huggingface",
      fetchedAt,
      [
        item({
          source: "huggingface",
          externalId: "2411.00001",
          title: "A paper with no host in its title",
          url: "https://arxiv.org/abs/2411.00001",
        }),
      ],
      new Map(),
    );

    const items = await repo.searchItemsByFts("arxiv", 10, "", []);
    expect(items.map((entry) => entry.externalId)).toEqual(["2411.00001"]);
  });

  it("treats FTS operators in the query as plain search terms", async () => {
    await repo.saveSnapshot(
      "hackernews",
      fetchedAt,
      [
        item({
          source: "hackernews",
          externalId: "rust-1",
          title: "Rust ownership guide",
        }),
      ],
      new Map(),
    );

    const items = await repo.searchItemsByFts(
      'rust "ownership" (guide) - *',
      10,
      "",
      [],
    );
    expect(items.map((entry) => entry.externalId)).toEqual(["rust-1"]);

    // Operator words are quoted as literal terms, never interpreted.
    await expect(
      repo.searchItemsByFts('AND OR NOT NEAR "(*)', 10, "", []),
    ).resolves.toEqual([]);
  });

  it("returns no results for a query with no searchable tokens", async () => {
    expect(await repo.searchItemsByFts('"(*)', 10, "", [])).toEqual([]);
  });

  it("keeps the index in sync when the snapshot upsert rewrites a row", async () => {
    const original = item({
      source: "hackernews",
      externalId: "morphing",
      title: "Rust async runtime",
      summary: "Tokio internals.",
    });
    await repo.saveSnapshot("hackernews", fetchedAt, [original], new Map());
    expect(
      (await repo.searchItemsByFts("rust", 10, "", [])).map(
        (entry) => entry.externalId,
      ),
    ).toEqual(["morphing"]);

    // Same (source, external_id) upsert path saveSnapshot uses on every
    // refresh; the update trigger must delete the old FTS row first.
    const updated = { ...original, title: "Actix actor runtime" };
    await repo.saveSnapshot("hackernews", fetchedAt, [updated], new Map());
    expect(await repo.searchItemsByFts("rust", 10, "", [])).toEqual([]);
    expect(
      (await repo.searchItemsByFts("actix", 10, "", [])).map(
        (entry) => entry.externalId,
      ),
    ).toEqual(["morphing"]);
    expectIndexIntact(db);
  });

  it("removes pruned rows from the index", async () => {
    await repo.saveSnapshot(
      "hackernews",
      fetchedAt,
      [
        item({
          source: "hackernews",
          externalId: "staying",
          title: "Rust today",
          publishedAt: "2026-12-01T00:00:00.000Z",
        }),
        item({
          source: "hackernews",
          externalId: "pruned",
          title: "Rust yesterday",
          publishedAt: "2026-11-30T00:00:00.000Z",
        }),
      ],
      new Map(),
    );

    await repo.pruneOldItems(1);

    const items = await repo.searchItemsByFts("rust", 10, "", []);
    expect(items.map((entry) => entry.externalId)).toEqual(["staying"]);
    expectIndexIntact(db);
  });
});
