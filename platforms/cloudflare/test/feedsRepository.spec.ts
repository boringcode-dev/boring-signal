// D1Repository's feeds methods, exercised against the real migrations with
// Node's built-in SQLite: the write-path cap, dedupe, validator retention,
// unchanged-snapshot recording, and the removal cascade.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { D1Repository } from "../src/repository.ts";

function asD1(db: DatabaseSync): D1Database {
  const make = (sql: string, params: unknown[]) => ({
    bind: (...next: unknown[]) => make(sql, next),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => {
      const result = db.prepare(sql).run(...params);
      return { meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: Array<{ run(): Promise<unknown> }>) =>
      Promise.all(statements.map((statement) => statement.run())),
  } as unknown as D1Database;
}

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

function count(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).all()[0] as
    | { count: number }
    | undefined;
  return Number(row?.count ?? 0);
}

describe("D1Repository feeds", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  function insertFeed(url: string, title = ""): void {
    db.prepare(`INSERT INTO feeds (url, title, site_url) VALUES (?, ?, ?)`).run(
      url,
      title,
      "",
    );
  }

  it("enforces the cap at the write path", async () => {
    for (let i = 0; i < 19; i += 1) {
      insertFeed(`https://feed${i}.example.com/rss`);
    }
    const created = await repo.addFeeds(
      [
        { url: "https://a.example.com/rss", title: "A", siteUrl: "" },
        { url: "https://b.example.com/rss", title: "B", siteUrl: "" },
      ],
      20,
    );
    expect(created.map((feed) => feed.url)).toEqual([
      "https://a.example.com/rss",
    ]);
    expect(await repo.listFeeds()).toHaveLength(20);
  });

  it("skips configured URLs and returns only inserted rows", async () => {
    insertFeed("https://known.example.com/rss", "Known");
    const created = await repo.addFeeds(
      [
        { url: "https://known.example.com/rss", title: "Dup", siteUrl: "" },
        { url: "https://new.example.com/rss", title: "New", siteUrl: "" },
      ],
      20,
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      url: "https://new.example.com/rss",
      title: "New",
      enabled: true,
    });
    expect(await repo.listFeeds()).toHaveLength(2);
  });

  it("returns nothing when the cap is already reached", async () => {
    for (let i = 0; i < 20; i += 1) {
      insertFeed(`https://feed${i}.example.com/rss`);
    }
    await expect(
      repo.addFeeds(
        [{ url: "https://new.example.com/rss", title: "", siteUrl: "" }],
        20,
      ),
    ).resolves.toEqual([]);
    expect(await repo.listFeeds()).toHaveLength(20);
  });

  it("stores validators and self-description on success, keeping them on failure", async () => {
    insertFeed("https://blog.example.com/rss", "Stored");
    const attemptedAtIso = "2026-12-02T00:00:00.000Z";

    await repo.saveFeedRefresh(1, {
      attemptedAtIso,
      ok: false,
      error: "first failure",
    });
    let [feed] = await repo.listFeeds();
    expect(feed!.lastError).toBe("first failure");
    expect(feed!.lastFetchedAt).toBeUndefined();

    await repo.saveFeedRefresh(1, {
      attemptedAtIso,
      ok: true,
      etag: '"v2"',
      lastModified: "Tue, 03 Jun 2025 13:00:00 GMT",
      title: "Fetched Title",
      siteUrl: "https://blog.example.com/",
    });
    [feed] = await repo.listFeeds();
    expect(feed).toMatchObject({
      lastFetchedAt: attemptedAtIso,
      etag: '"v2"',
      lastModified: "Tue, 03 Jun 2025 13:00:00 GMT",
      title: "Fetched Title",
      siteUrl: "https://blog.example.com/",
    });
    expect(feed!.lastError).toBeUndefined();

    await repo.saveFeedRefresh(1, {
      attemptedAtIso,
      ok: false,
      error: "later failure",
    });
    [feed] = await repo.listFeeds();
    expect(feed!.lastError).toBe("later failure");
    expect(feed!.etag).toBe('"v2"');
    expect(feed!.lastModified).toBe("Tue, 03 Jun 2025 13:00:00 GMT");
    expect(feed!.lastFetchedAt).toBe(attemptedAtIso);
  });

  it("records an unchanged snapshot without touching items or item_count", async () => {
    db.prepare(
      `INSERT INTO items (source, external_id, title, url, first_seen_at, last_seen_at, updated_at)
       VALUES ('feed:1', 'a', 'A', 'https://example.com/a', ?, ?, ?)`,
    ).run("2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    db.prepare(
      `INSERT INTO sync_state (source, last_attempt_at, last_success_at, item_count)
       VALUES ('feed:1', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 1)`,
    ).run();

    await repo.recordUnchangedSnapshot("feed:1", "2026-12-02T00:00:00.000Z");

    const state = await repo.listSourceStates();
    expect(state["feed:1"]).toMatchObject({
      lastSuccessAt: "2026-12-02T00:00:00.000Z",
      itemCount: 1,
      consecutiveFailures: 0,
    });
    expect(count(db, "items")).toBe(1);
  });

  it("removes a feed together with its items, state, and lock", async () => {
    insertFeed("https://blog.example.com/rss", "Blog");
    db.prepare(
      `INSERT INTO items (source, external_id, title, url, first_seen_at, last_seen_at, updated_at)
       VALUES ('feed:1', 'a', 'A', 'https://example.com/a', 'x', 'x', 'x')`,
    ).run();
    db.prepare(
      `INSERT INTO sync_state (source, item_count) VALUES ('feed:1', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO refresh_locks (source, locked_until) VALUES ('feed:1', '2999-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO feed_icons (feed_id, content_type, data, fetched_at)
       VALUES (1, 'image/png', ?, 'x')`,
    ).run(new Uint8Array([1, 2, 3]));

    await expect(repo.removeFeed(1)).resolves.toBe(true);
    expect(count(db, "feeds")).toBe(0);
    expect(count(db, "items")).toBe(0);
    expect(count(db, "sync_state")).toBe(0);
    expect(count(db, "refresh_locks")).toBe(0);
    expect(count(db, "feed_icons")).toBe(0);

    await expect(repo.removeFeed(1)).resolves.toBe(false);
  });

  it("stores, replaces, and reads back a feed icon", async () => {
    insertFeed("https://blog.example.com/rss", "Blog");
    await expect(repo.getFeedIcon(1)).resolves.toBeNull();

    await repo.saveFeedIcon(1, {
      contentType: "image/png",
      data: new Uint8Array([1, 2, 3]).buffer,
    });
    let icon = await repo.getFeedIcon(1);
    expect(icon?.contentType).toBe("image/png");
    expect(new Uint8Array(icon!.data)).toEqual(new Uint8Array([1, 2, 3]));

    await repo.saveFeedIcon(1, {
      contentType: "image/x-icon",
      data: new Uint8Array([9, 8]).buffer,
    });
    icon = await repo.getFeedIcon(1);
    expect(icon?.contentType).toBe("image/x-icon");
    expect(new Uint8Array(icon!.data)).toEqual(new Uint8Array([9, 8]));
    expect(count(db, "feed_icons")).toBe(1);
  });
});
