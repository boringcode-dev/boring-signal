// D1Repository.listRelatedCandidatePool: the related-reading endpoint needs
// a bounded, newest-first pool of embedded items. These tests drive the real
// production query through the migrations with Node's built-in SQLite, so
// the LIMIT/ordering/embedding parsing behavior is checked against SQLite
// itself rather than a hand-written fake.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { itemKey } from "../../../core/personalize/rank.ts";
import { D1Repository } from "../src/repository.ts";

interface FixtureRow {
  source: string;
  external_id: string;
  title: string;
  url: string;
  embedding_json: string | null;
  last_seen_at: string;
  cluster_id: string | null;
}

function fixture(
  overrides: Partial<FixtureRow> &
    Pick<FixtureRow, "source" | "external_id" | "title">,
): FixtureRow {
  return {
    url: `https://example.com/${overrides.external_id}`,
    embedding_json: "[1,0]",
    last_seen_at: "2026-11-01T00:00:00.000Z",
    cluster_id: null,
    ...overrides,
  };
}

const ROWS: FixtureRow[] = [
  fixture({
    source: "hackernews",
    external_id: "hn-old",
    title: "Old embedded story",
    embedding_json: "[1,0]",
    last_seen_at: "2026-11-01T00:00:00.000Z",
    cluster_id: "cluster:hackernews:hn-old",
  }),
  fixture({
    source: "huggingface",
    external_id: "hf-middle",
    title: "Middle embedded paper",
    embedding_json: "[0.5,0.5]",
    last_seen_at: "2026-11-02T00:00:00.000Z",
    cluster_id: "cluster:huggingface:hf-middle",
  }),
  fixture({
    source: "github",
    external_id: "gh-new",
    title: "New embedded repository",
    embedding_json: "[0,1]",
    last_seen_at: "2026-11-03T00:00:00.000Z",
  }),
  // Newest row overall, but never embedded: must not consume the pool.
  fixture({
    source: "hackernews",
    external_id: "hn-no-embedding",
    title: "New unembedded story",
    embedding_json: null,
    last_seen_at: "2026-11-04T00:00:00.000Z",
  }),
  // Corrupt vector: stays in `items` but is absent from the embeddings map,
  // so the pure ranking treats it as unembedded.
  fixture({
    source: "huggingface",
    external_id: "hf-corrupt",
    title: "Corrupt embedding paper",
    embedding_json: "not-json",
    last_seen_at: "2026-10-30T00:00:00.000Z",
  }),
];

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

function seed(db: DatabaseSync): void {
  const insert = db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at, cluster_id, cluster_size, embedding_json, embedding_model
    ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, 1, '{}', ?, ?, ?, ?, 1, ?, ?)
  `);
  for (const row of ROWS) {
    insert.run(
      row.source,
      row.external_id,
      row.title,
      row.url,
      row.last_seen_at,
      row.last_seen_at,
      row.last_seen_at,
      row.cluster_id,
      row.embedding_json,
      row.embedding_json ? "@cf/baai/bge-base-en-v1.5" : null,
    );
  }
}

// D1Repository only needs prepare(...).bind(...).all(...) for this method.
function asD1(db: DatabaseSync): D1Database {
  const prepare = (sql: string) => {
    const statement = (params: unknown[]) => ({
      bind: (...next: unknown[]) => statement(next),
      all: async () => ({ results: db.prepare(sql).all(...params) }),
    });
    return statement([]);
  };
  return { prepare } as unknown as D1Database;
}

describe("D1Repository.listRelatedCandidatePool", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    seed(db);
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("caps the pool at the requested limit, newest first", async () => {
    const { items } = await repo.listRelatedCandidatePool(2);
    expect(items.map((item) => item.externalId)).toEqual([
      "gh-new",
      "hf-middle",
    ]);
  });

  it("skips rows without a stored embedding before applying the limit", async () => {
    const { items } = await repo.listRelatedCandidatePool(10);
    expect(items.map((item) => item.externalId)).toEqual([
      "gh-new",
      "hf-middle",
      "hn-old",
      "hf-corrupt",
    ]);
    expect(items.map((item) => item.externalId)).not.toContain(
      "hn-no-embedding",
    );
  });

  it("returns embeddings keyed by itemKey and cluster ids on the items", async () => {
    const { items, embeddings } = await repo.listRelatedCandidatePool(10);
    const gh = items.find((item) => item.externalId === "gh-new");
    const hn = items.find((item) => item.externalId === "hn-old");
    expect(gh?.clusterId).toBeUndefined();
    expect(hn?.clusterId).toBe("cluster:hackernews:hn-old");
    expect(embeddings.get(itemKey(gh!))).toEqual([0, 1]);
    expect(embeddings.get(itemKey(hn!))).toEqual([1, 0]);
    // A corrupt vector is absent rather than an error.
    const corrupt = items.find((item) => item.externalId === "hf-corrupt");
    expect(embeddings.has(itemKey(corrupt!))).toBe(false);
  });

  it("returns an empty pool for a non-positive limit", async () => {
    const { items, embeddings } = await repo.listRelatedCandidatePool(0);
    expect(items).toEqual([]);
    expect(embeddings.size).toBe(0);
  });
});
