// The /healthz item total must not scan the whole items table. A counter
// row maintained by triggers keeps countTotalItems() a single-row read, and
// the migration backfills it from rows that already existed.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeedItem } from "../../../core/domain.ts";
import { D1Repository } from "../src/repository.ts";
import {
  applyRemainingMigrations,
  asD1,
  openMigratedDb,
} from "./testD1.ts";

const T0 = "2026-12-01T12:00:00.000Z";

function item(externalId: string): FeedItem {
  return {
    source: "github",
    externalId,
    title: externalId,
    url: `https://example.com/${externalId}`,
    sourceRank: 1,
    metadata: {},
  };
}

describe("D1Repository item counter", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("starts at zero and tracks inserts, upserts, and deletes", async () => {
    expect(await repo.countTotalItems()).toBe(0);

    await repo.saveSnapshot(
      "github",
      T0,
      [item("a"), item("b")],
      new Map(),
    );
    expect(await repo.countTotalItems()).toBe(2);

    // Re-saving an existing key updates it and must not double-count.
    await repo.saveSnapshot("github", T0, [item("a")], new Map());
    expect(await repo.countTotalItems()).toBe(2);

    db.prepare(`DELETE FROM items WHERE external_id = ?`).run("b");
    expect(await repo.countTotalItems()).toBe(1);
  });

  it("backfills the counter from rows that predate the migration", async () => {
    const legacy = openMigratedDb("0013");
    const insert = legacy.prepare(`
      INSERT INTO items (
        source, external_id, title, url, summary, author, score, comments_url,
        published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
        updated_at
      ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, '{}', ?, ?, ?)
    `);
    for (const id of ["a", "b", "c"]) {
      insert.run(
        "github",
        id,
        id,
        `https://example.com/${id}`,
        1,
        T0,
        T0,
        T0,
      );
    }

    applyRemainingMigrations(legacy, "0013");

    const counter = legacy
      .prepare(`SELECT value FROM item_counters WHERE name = 'items_total'`)
      .all()[0] as { value: number } | undefined;
    expect(counter?.value).toBe(3);
    expect(await new D1Repository(asD1(legacy)).countTotalItems()).toBe(3);
    legacy.close();
  });
});
