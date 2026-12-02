// The maintenance Workflow checks for items missing embeddings every hour.
// A partial index on exactly those rows keeps the common "none missing"
// check from scanning the whole items table.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { D1Repository } from "../src/repository.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const T0 = "2026-12-01T12:00:00.000Z";

function seed(
  db: DatabaseSync,
  externalId: string,
  embedding: string | null,
): void {
  db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, embedding_json, first_seen_at,
      last_seen_at, updated_at
    ) VALUES ('hackernews', ?, ?, ?, NULL, NULL, NULL, NULL, NULL, 1, '{}', ?, ?, ?, ?)
  `).run(
    externalId,
    `Title ${externalId}`,
    `https://example.com/${externalId}`,
    embedding,
    T0,
    T0,
    T0,
  );
}

describe("missing-embedding backfill index", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openMigratedDb();
  });

  afterEach(() => {
    db.close();
  });

  it("uses the partial index for the backfill lookup", () => {
    seed(db, "embedded", "[1,0]");
    seed(db, "missing", null);

    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT source, external_id FROM items
         WHERE embedding_json IS NULL
         ORDER BY last_seen_at DESC LIMIT 100`,
      )
      .all()
      .map((row) => String((row as { detail: unknown }).detail));

    expect(
      plan.some((detail) => detail.includes("idx_items_missing_embedding")),
    ).toBe(true);
  });

  it("still returns only the rows without embeddings", async () => {
    seed(db, "embedded", "[1,0]");
    seed(db, "missing", null);

    const items = await new D1Repository(asD1(db))
      .listItemsMissingEmbeddings(100);

    expect(items.map((item) => item.externalId)).toEqual(["missing"]);
  });
});
