// The momentum sort used to evaluate json_extract(metadata_json, ...) per
// row. A generated velocity column exposes the same value to an index while
// keeping the existing metadata contract.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { D1Repository } from "../src/repository.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const T0 = "2026-12-01T12:00:00.000Z";

function seed(
  db: DatabaseSync,
  source: string,
  externalId: string,
  metadata: string,
  publishedAt: string,
): void {
  db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at
    ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, 1, ?, ?, ?, ?)
  `).run(
    source,
    externalId,
    externalId,
    `https://example.com/${externalId}`,
    publishedAt,
    metadata,
    publishedAt,
    publishedAt,
    T0,
  );
}

describe("D1Repository velocity", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("derives velocity from metadata for GitHub and Hacker News", () => {
    seed(db, "github", "g1", '{"star_velocity":12}', "2026-11-20T00:00:00.000Z");
    seed(
      db,
      "hackernews",
      "h1",
      '{"points_velocity":30}',
      "2026-11-20T00:00:00.000Z",
    );
    seed(
      db,
      "huggingface",
      "p1",
      '{"upvotes":7}',
      "2026-11-20T00:00:00.000Z",
    );

    const rows = db
      .prepare(`SELECT external_id, velocity FROM items ORDER BY external_id`)
      .all();
    expect(rows).toEqual([
      { external_id: "g1", velocity: 12 },
      { external_id: "h1", velocity: 30 },
      { external_id: "p1", velocity: 0 },
    ]);
  });

  it("orders the momentum view by velocity, then the date tiebreak", async () => {
    // g400 is the oldest item, so this proves velocity is the primary key.
    seed(
      db,
      "github",
      "g400",
      '{"star_velocity":400}',
      "2026-11-20T00:00:00.000Z",
    );
    seed(
      db,
      "github",
      "g120",
      '{"star_velocity":120}',
      "2026-11-21T00:00:00.000Z",
    );
    seed(
      db,
      "github",
      "g5-old",
      '{"star_velocity":5}',
      "2026-11-22T00:00:00.000Z",
    );
    seed(
      db,
      "github",
      "g5-new",
      '{"star_velocity":5}',
      "2026-11-23T00:00:00.000Z",
    );
    seed(db, "github", "g0", "{}", "2026-11-24T00:00:00.000Z");

    const items = await repo.listFeedItems(10, 0, "github", [], "", "momentum");

    expect(items.map((item) => item.externalId)).toEqual([
      "g400",
      "g120",
      "g5-new",
      "g5-old",
      "g0",
    ]);
  });
});
