// The personalization/search candidate pool must apply its cap in SQL. The
// old implementation fetched every matching row (embedding_json included)
// and paginated in memory, which is what drove D1 rows-read.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { D1Repository } from "../src/repository.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const T0 = "2026-12-01T12:00:00.000Z";

function seed(
  db: DatabaseSync,
  externalId: string,
  publishedAt: string,
  embedding: string,
): void {
  db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, embedding_json, first_seen_at,
      last_seen_at, updated_at
    ) VALUES ('hackernews', ?, ?, ?, NULL, NULL, NULL, NULL, ?, 1, '{}', ?, ?, ?, ?)
  `).run(
    externalId,
    `Title ${externalId}`,
    `https://example.com/${externalId}`,
    publishedAt,
    embedding,
    publishedAt,
    publishedAt,
    T0,
  );
}

function recordingDb(db: DatabaseSync): { d1: D1Database; sql: string[] } {
  const sql: string[] = [];
  const inner = asD1(db) as unknown as {
    prepare(statement: string): unknown;
    batch(statements: unknown[]): Promise<unknown>;
  };
  return {
    d1: {
      prepare(statement: string) {
        sql.push(statement);
        return inner.prepare(statement);
      },
      batch(statements: unknown[]) {
        return inner.batch(statements);
      },
    } as unknown as D1Database,
    sql,
  };
}

describe("D1Repository.listFeedItemsForRanking", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openMigratedDb();
  });

  afterEach(() => {
    db.close();
  });

  it("caps the pool and its embeddings in SQL, newest first", async () => {
    seed(db, "hn-old", "2026-11-20T00:00:00.000Z", "[9,9]");
    seed(db, "hn-mid", "2026-11-21T00:00:00.000Z", "[2,2]");
    seed(db, "hn-new", "2026-11-22T00:00:00.000Z", "[1,1]");
    const { d1, sql } = recordingDb(db);
    const repo = new D1Repository(d1);

    const result = await repo.listFeedItemsForRanking(2, "", []);

    expect(result.items.map((item) => item.externalId)).toEqual([
      "hn-new",
      "hn-mid",
    ]);
    expect([...result.embeddings.keys()]).toEqual([
      "hackernews hn-new",
      "hackernews hn-mid",
    ]);
    expect(
      sql.some(
        (statement) => /ORDER BY/i.test(statement) && /LIMIT/i.test(statement),
      ),
    ).toBe(true);
  });
});
