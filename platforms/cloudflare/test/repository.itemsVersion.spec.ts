// The personalized page cache keys on source freshness, but prune, feed
// removal, and embedding backfills mutate items without advancing
// sync_state. This counter changes on every item write so cache keys can
// include it.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeedItem } from "../../../core/domain.ts";
import { D1Repository } from "../src/repository.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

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

describe("D1Repository.itemsVersion", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("increments on insert, update, and delete", async () => {
    expect(await repo.itemsVersion()).toBe(0);

    await repo.saveSnapshot("github", T0, [item("a")], new Map());
    expect(await repo.itemsVersion()).toBe(1);

    await repo.saveSnapshot("github", T0, [item("a")], new Map());
    expect(await repo.itemsVersion()).toBe(2);

    db.prepare(`DELETE FROM items WHERE external_id = 'a'`).run();
    expect(await repo.itemsVersion()).toBe(3);
  });

  it("bumps on embedding backfill updates", async () => {
    await repo.saveSnapshot("github", T0, [item("a")], new Map());
    expect(await repo.itemsVersion()).toBe(1);

    await repo.updateItemEmbeddings([
      { source: "github", externalId: "a", vector: [1, 2] },
    ]);

    expect(await repo.itemsVersion()).toBe(2);
  });
});
