// The home page edge cache keys on feed configuration, but refresh bookkeeping
// does not change what the source registry renders. This counter changes only
// when a rendered feeds column changes, so an admin reorder invalidates the
// cached HTML on the next request.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { D1Repository } from "../src/repository.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

function insertFeed(db: DatabaseSync, url: string, title = "Feed"): void {
  db.prepare(`INSERT INTO feeds (url, title, site_url) VALUES (?, ?, ?)`).run(
    url,
    title,
    "",
  );
}

describe("D1Repository.feedsVersion", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("increments on feed insert, configuration update, and delete", async () => {
    expect(await repo.feedsVersion()).toBe(0);

    insertFeed(db, "https://a.example/rss");
    expect(await repo.feedsVersion()).toBe(1);

    db.prepare(`UPDATE feeds SET sort_order = 2`).run();
    expect(await repo.feedsVersion()).toBe(2);

    db.prepare(`UPDATE feeds SET enabled = 0`).run();
    expect(await repo.feedsVersion()).toBe(3);

    db.prepare(`DELETE FROM feeds`).run();
    expect(await repo.feedsVersion()).toBe(4);
  });

  it("ignores refresh bookkeeping updates", async () => {
    insertFeed(db, "https://a.example/rss", "Feed");
    expect(await repo.feedsVersion()).toBe(1);

    await repo.saveFeedRefresh(1, {
      attemptedAtIso: "2026-12-05T00:00:00.000Z",
      ok: true,
      etag: '"v2"',
      lastModified: "Fri, 05 Dec 2026 00:00:00 GMT",
      title: "Feed",
      siteUrl: "",
    });
    expect(await repo.feedsVersion()).toBe(1);

    await repo.saveFeedRefresh(1, {
      attemptedAtIso: "2026-12-05T00:00:00.000Z",
      ok: false,
      error: "nope",
    });
    expect(await repo.feedsVersion()).toBe(1);
  });
});
