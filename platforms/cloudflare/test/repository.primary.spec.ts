// The All view needs one card per story cluster. Computing the survivor with
// ROW_NUMBER() over every item made each unfiltered home/feed cache miss scan
// the table; the materialized is_primary flag turns that into an index page
// read. Filtered views keep the window query so the survivor is still the
// top matching cluster member.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeedItem } from "../../../core/domain.ts";
import { D1Repository } from "../src/repository.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const SAVED = "2026-12-01T12:00:00.000Z";
const OLDER = "2026-11-20T10:00:00.000Z";
const NEWER = "2026-11-21T10:00:00.000Z";

function item(overrides: Partial<FeedItem>): FeedItem {
  return {
    source: "hackernews",
    externalId: "hn1",
    title: "Story",
    url: "https://example.com/story",
    sourceRank: 1,
    metadata: {},
    ...overrides,
  };
}

describe("D1Repository cluster primaries", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("marks the newest cluster member primary and pages the All view through it", async () => {
    await repo.saveSnapshot(
      "hackernews",
      SAVED,
      [
        item({
          externalId: "hn1",
          publishedAt: OLDER,
          clusterId: "cluster:test",
        }),
      ],
      new Map(),
    );
    await repo.saveSnapshot(
      "huggingface",
      SAVED,
      [
        item({
          source: "huggingface",
          externalId: "p1",
          url: "https://example.com/paper",
          publishedAt: NEWER,
          clusterId: "cluster:test",
        }),
      ],
      new Map(),
    );

    const flags = db
      .prepare(
        `SELECT external_id, feed_sort_at, is_primary FROM items ORDER BY external_id`,
      )
      .all();
    expect(flags).toEqual([
      { external_id: "hn1", feed_sort_at: OLDER, is_primary: 0 },
      { external_id: "p1", feed_sort_at: NEWER, is_primary: 1 },
    ]);

    const page = await repo.listFeedItems(10, 0, "", [], "", "date");
    expect(page.map((row) => row.externalId)).toEqual(["p1"]);
    expect(page[0]!.duplicates?.map((row) => row.externalId)).toEqual(["hn1"]);
  });

  it("re-elects a primary after the current one is deleted", async () => {
    await repo.saveSnapshot(
      "hackernews",
      SAVED,
      [
        item({
          externalId: "hn1",
          publishedAt: OLDER,
          clusterId: "cluster:test",
        }),
      ],
      new Map(),
    );
    await repo.saveSnapshot(
      "huggingface",
      SAVED,
      [
        item({
          source: "huggingface",
          externalId: "p1",
          url: "https://example.com/paper",
          publishedAt: NEWER,
          clusterId: "cluster:test",
        }),
      ],
      new Map(),
    );

    db.prepare(`DELETE FROM items WHERE external_id = 'p1'`).run();
    await repo.pruneOldItems(1000);

    const rows = db
      .prepare(`SELECT is_primary FROM items WHERE external_id = 'hn1'`)
      .all();
    expect(rows).toEqual([{ is_primary: 1 }]);
  });

  it("keeps the top matching member for a source-filtered All view", async () => {
    // hn1 is newer, so it is the global primary; the filtered view must
    // still surface the Hugging Face duplicate when only that source is
    // selected.
    await repo.saveSnapshot(
      "hackernews",
      SAVED,
      [
        item({
          externalId: "hn1",
          publishedAt: NEWER,
          clusterId: "cluster:test",
        }),
      ],
      new Map(),
    );
    await repo.saveSnapshot(
      "huggingface",
      SAVED,
      [
        item({
          source: "huggingface",
          externalId: "p1",
          url: "https://example.com/paper",
          publishedAt: OLDER,
          clusterId: "cluster:test",
        }),
      ],
      new Map(),
    );

    const page = await repo.listFeedItems(
      10,
      0,
      "",
      ["huggingface"],
      "",
      "date",
    );
    expect(page.map((row) => row.externalId)).toEqual(["p1"]);
  });
});
