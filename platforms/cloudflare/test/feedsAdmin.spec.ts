// Feeds management behaviors (issue #39): cap enforced at the write path,
// counts taken from actual inserts, and lock-guarded removal.

import { describe, expect, it } from "vitest";
import type { FeedRecord } from "../../../core/domain.ts";
import {
  addFeedEntry,
  importOpmlEntries,
  removeFeedGuarded,
  type FeedLockStore,
} from "../src/feedsAdmin.ts";

/** In-memory store with the same dedupe/cap semantics as D1Repository. */
class MemoryStore implements FeedLockStore {
  feeds: FeedRecord[] = [];
  readonly locks = new Map<string, string>();
  readonly removeCalls: number[] = [];
  listFeedsCalls = 0;
  /** Simulates a stale read: listFeeds omits rows the write path still sees. */
  staleRead = false;

  async listFeeds(): Promise<FeedRecord[]> {
    this.listFeedsCalls += 1;
    if (this.staleRead && this.listFeedsCalls <= 1) return [];
    return this.feeds.map((feed) => ({ ...feed }));
  }

  async addFeeds(
    entries: ReadonlyArray<{ url: string; title: string; siteUrl: string }>,
    cap: number,
  ): Promise<FeedRecord[]> {
    const known = new Set(this.feeds.map((feed) => feed.url));
    const created: FeedRecord[] = [];
    for (const entry of entries) {
      if (this.feeds.length >= cap) break;
      if (known.has(entry.url)) continue;
      known.add(entry.url);
      const feed: FeedRecord = {
        id: this.feeds.length + 1,
        url: entry.url,
        title: entry.title,
        siteUrl: entry.siteUrl,
        enabled: true,
      };
      this.feeds.push(feed);
      created.push(feed);
    }
    return created;
  }

  async removeFeed(id: number): Promise<boolean> {
    this.removeCalls.push(id);
    const before = this.feeds.length;
    this.feeds = this.feeds.filter((feed) => feed.id !== id);
    if (this.feeds.length !== before) {
      this.locks.delete(`feed:${id}`);
      return true;
    }
    return false;
  }

  async acquireRefreshLock(
    source: string,
    _ttlSeconds: number,
  ): Promise<string | null> {
    if (this.locks.has(source)) return null;
    const token = `token-${this.locks.size + 1}`;
    this.locks.set(source, token);
    return token;
  }

  async releaseRefreshLock(source: string, token: string): Promise<void> {
    if (this.locks.get(source) === token) this.locks.delete(source);
  }
}

function seeded(count: number): MemoryStore {
  const store = new MemoryStore();
  for (let i = 1; i <= count; i += 1) {
    store.feeds.push({
      id: i,
      url: `https://feed${i}.example.com/rss`,
      title: `Feed ${i}`,
      siteUrl: `https://feed${i}.example.com`,
      enabled: true,
    });
  }
  return store;
}

const ENTRY = {
  url: "https://new.example.com/rss",
  title: "New Feed",
  siteUrl: "https://new.example.com",
};

describe("addFeedEntry", () => {
  it("creates a feed", async () => {
    const store = seeded(3);
    const outcome = await addFeedEntry(store, ENTRY, 20);
    expect(outcome.kind).toBe("created");
    expect(store.feeds).toHaveLength(4);
  });

  it("returns the existing row for a duplicate URL", async () => {
    const store = seeded(3);
    const outcome = await addFeedEntry(
      store,
      { ...ENTRY, url: store.feeds[0]!.url },
      20,
    );
    expect(outcome).toMatchObject({
      kind: "existing",
      feed: { url: store.feeds[0]!.url },
    });
    expect(store.feeds).toHaveLength(3);
  });

  it("reports the limit at the cap, off by one exactly", async () => {
    const atCap = seeded(20);
    expect((await addFeedEntry(atCap, ENTRY, 20)).kind).toBe("limit");

    const justBelow = seeded(19);
    expect((await addFeedEntry(justBelow, ENTRY, 20)).kind).toBe("created");
  });
});

describe("importOpmlEntries", () => {
  it("counts added, duplicates, and cap-skipped entries", async () => {
    const store = seeded(19);
    store.feeds[0]!.url = "https://dup.example.com/rss";
    const summary = await importOpmlEntries(
      store,
      [
        { url: "https://dup.example.com/rss", title: "Dup" },
        { url: "https://new-a.example.com/rss", title: "A" },
        { url: "https://new-b.example.com/rss", title: "B" },
      ],
      20,
    );
    expect(summary.added).toBe(1);
    expect(summary.duplicates).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.feeds).toHaveLength(20);
  });

  it("derives counts from inserts even when the pre-read is stale", async () => {
    const store = seeded(20);
    store.staleRead = true; // first listFeeds reports zero rows
    const summary = await importOpmlEntries(
      store,
      [{ url: "https://new.example.com/rss", title: "New" }],
      20,
    );
    // The write path refuses the insert; the response must not claim it.
    expect(summary.added).toBe(0);
    expect(summary.skipped).toBe(1);
    expect(summary.feeds).toHaveLength(20);
  });

  it("returns the post-write feed list, not the pre-read snapshot", async () => {
    const store = seeded(1);
    const summary = await importOpmlEntries(
      store,
      [{ url: "https://new.example.com/rss", title: "New" }],
      20,
    );
    expect(summary.feeds.map((feed) => feed.url)).toContain(
      "https://new.example.com/rss",
    );
  });
});

describe("removeFeedGuarded", () => {
  it("removes under the refresh lock and releases it", async () => {
    const store = seeded(2);
    await expect(removeFeedGuarded(store, 1, 120)).resolves.toBe("removed");
    expect(store.removeCalls).toEqual([1]);
    expect(store.locks.has("feed:1")).toBe(false);
  });

  it("refuses while a refresh holds the lock", async () => {
    const store = seeded(2);
    await store.acquireRefreshLock("feed:2", 120);
    await expect(removeFeedGuarded(store, 2, 120)).resolves.toBe("busy");
    expect(store.removeCalls).toEqual([]);
    expect(store.feeds).toHaveLength(2);
  });

  it("reports a missing feed and still releases the lock", async () => {
    const store = seeded(1);
    await expect(removeFeedGuarded(store, 99, 120)).resolves.toBe("missing");
    expect(store.locks.has("feed:99")).toBe(false);
  });
});

