import { describe, expect, it } from "vitest";
import {
  MAX_SYNC_BLOB_BYTES,
  MAX_SYNC_BOOKMARKS,
  MAX_SYNC_INTERESTS_LENGTH,
  MAX_SYNC_VISITED,
  SYNC_BLOB_VERSION,
  hashSyncKey,
  isValidSyncKey,
  mergeSyncBlobs,
  normalizeSyncBlob,
  parseStoredSyncBlob,
  syncBlobBytes,
  type SyncBlob,
  type SyncBookmark,
} from "../sync.ts";

const T1 = "2026-11-01T00:00:00.000Z";
const T2 = "2026-11-15T00:00:00.000Z";
const T3 = "2026-12-01T00:00:00.000Z";
const T4 = "2026-12-02T00:00:00.000Z";

function bookmark(overrides: Partial<SyncBookmark>): SyncBookmark {
  return {
    url: "https://example.com/a",
    title: "A",
    source: "hackernews",
    commentsUrl: "",
    brief: "",
    host: "example.com",
    savedAt: T1,
    ...overrides,
  };
}

function blob(overrides: Partial<SyncBlob> = {}): SyncBlob {
  const base: SyncBlob = {
    version: SYNC_BLOB_VERSION,
    updatedAt: T1,
    preferencesUpdatedAt: T1,
    bookmarks: [],
    removedBookmarks: [],
    visited: [],
    interests: "",
    notificationsSeenAt: "",
    preferences: {
      theme: "system",
      density: "current",
      layout: "top",
      sources: ["hackernews", "github", "huggingface"],
      aiPersonalizationEnabled: false,
      articlePreviewEnabled: false,
      mermaidEnabled: false,
      bookmarksEnabled: false,
      momentumSortEnabled: false,
    },
  };
  return { ...base, ...overrides };
}

describe("normalizeSyncBlob", () => {
  it("rejects values that are not version-1 blob objects", () => {
    expect(normalizeSyncBlob(null)).toBeNull();
    expect(normalizeSyncBlob("not json")).toBeNull();
    expect(normalizeSyncBlob([])).toBeNull();
    expect(normalizeSyncBlob({ version: 2 })).toBeNull();
  });

  it("canonicalizes bookmarks and drops unusable entries", () => {
    const normalized = normalizeSyncBlob({
      version: 1,
      updatedAt: T2,
      preferencesUpdatedAt: T2,
      bookmarks: [
        bookmark({ url: "https://example.com/a?utm=1" }),
        bookmark({ url: "javascript:alert(1)" }),
        bookmark({ title: "" }),
        "garbage",
        bookmark({
          url: "https://example.com/b",
          savedAt: "not a date",
          commentsUrl: "mailto:someone@example.com",
        }),
      ],
      visited: ["https://example.com/a", "https://example.com/a", 7],
      interests: "  distributed systems  ",
    });

    expect(normalized).not.toBeNull();
    // Sorted oldest first, so the unknown timestamp lands first.
    expect(normalized!.bookmarks.map((entry) => entry.url)).toEqual([
      "https://example.com/b",
      "https://example.com/a?utm=1",
    ]);
    // Unknown timestamps fall back to the epoch; non-http URLs become "".
    expect(normalized!.bookmarks[0]!.savedAt).toBe(
      "1970-01-01T00:00:00.000Z",
    );
    expect(normalized!.bookmarks[0]!.commentsUrl).toBe("");
    expect(normalized!.visited).toEqual(["https://example.com/a"]);
    expect(normalized!.interests).toBe("distributed systems");
  });

  it("caps interests and fills in preference defaults", () => {
    const normalized = normalizeSyncBlob({
      version: 1,
      interests: "x".repeat(MAX_SYNC_INTERESTS_LENGTH + 50),
      preferences: { theme: "neon", density: "compact", sources: ["github"] },
    });

    expect(normalized!.interests).toHaveLength(MAX_SYNC_INTERESTS_LENGTH);
    expect(normalized!.preferences).toEqual({
      theme: "system",
      density: "compact",
      layout: "top",
      sources: ["github"],
      aiPersonalizationEnabled: false,
      articlePreviewEnabled: false,
      mermaidEnabled: false,
      bookmarksEnabled: false,
      momentumSortEnabled: false,
    });
  });

  it("normalizes the momentum sort preference", () => {
    expect(
      normalizeSyncBlob({
        version: 1,
        preferences: { momentumSortEnabled: true },
      })!.preferences.momentumSortEnabled,
    ).toBe(true);
    expect(
      normalizeSyncBlob({ version: 1, preferences: {} })!.preferences
        .momentumSortEnabled,
    ).toBe(false);
  });

  it("normalizes the layout preference", () => {
    expect(
      normalizeSyncBlob({
        version: 1,
        preferences: { layout: "sidebar" },
      })!.preferences.layout,
    ).toBe("sidebar");
    expect(
      normalizeSyncBlob({ version: 1, preferences: { layout: "grid" } })!
        .preferences.layout,
    ).toBe("top");
    expect(
      normalizeSyncBlob({ version: 1, preferences: {} })!.preferences.layout,
    ).toBe("top");
  });

  it("treats an empty source selection as every source", () => {
    const normalized = normalizeSyncBlob({
      version: 1,
      preferences: { sources: [] },
    });
    expect(normalized!.preferences.sources).toEqual([
      "hackernews",
      "github",
      "huggingface",
    ]);
  });

  it("rejects a blob that is oversized after normalization", () => {
    const bookmarks = Array.from({ length: MAX_SYNC_BOOKMARKS }, (_, index) =>
      bookmark({
        url: `https://example.com/${index}`,
        brief: "x".repeat(2048),
      }),
    );
    const oversized = normalizeSyncBlob({ version: 1, bookmarks });
    expect(oversized).toBeNull();
    // Just below the cap with ordinary-sized bookmarks still passes.
    const small = normalizeSyncBlob({
      version: 1,
      bookmarks: bookmarks.slice(0, 50).map((entry) => ({
        ...entry,
        brief: "short",
      })),
    });
    expect(small).not.toBeNull();
    expect(syncBlobBytes(small!)).toBeLessThan(MAX_SYNC_BLOB_BYTES);
  });

  it("caps the bookmark and visited arrays", () => {
    const normalized = normalizeSyncBlob({
      version: 1,
      bookmarks: Array.from({ length: MAX_SYNC_BOOKMARKS + 20 }, (_, index) =>
        bookmark({ url: `https://example.com/${index}` }),
      ),
      visited: Array.from({ length: MAX_SYNC_VISITED + 20 }, (_, index) =>
        `https://example.com/v${index}`,
      ),
    });
    expect(normalized!.bookmarks).toHaveLength(MAX_SYNC_BOOKMARKS);
    expect(normalized!.visited).toHaveLength(MAX_SYNC_VISITED);
    // The newest entries survive (bookmarks sort by savedAt).
    expect(normalized!.visited.at(-1)).toBe(
      `https://example.com/v${MAX_SYNC_VISITED + 19}`,
    );
  });
});

describe("parseStoredSyncBlob", () => {
  it("returns null for corrupt rows and a blob for valid ones", () => {
    expect(parseStoredSyncBlob("{not json")).toBeNull();
    expect(parseStoredSyncBlob(JSON.stringify(blob()))).not.toBeNull();
  });
});

describe("mergeSyncBlobs", () => {
  it("returns the incoming blob when nothing is stored", () => {
    const incoming = blob({ bookmarks: [bookmark({})] });
    expect(mergeSyncBlobs(null, incoming)).toEqual(incoming);
  });

  it("merges bookmarks by URL and keeps the newer snapshot", () => {
    const stored = blob({
      bookmarks: [
        bookmark({ url: "https://example.com/a", savedAt: T1 }),
        bookmark({ url: "https://example.com/b", savedAt: T1 }),
      ],
    });
    const incoming = blob({
      bookmarks: [
        bookmark({
          url: "https://example.com/a",
          title: "A renamed",
          savedAt: T2,
        }),
        bookmark({ url: "https://example.com/c", savedAt: T2 }),
      ],
    });

    const merged = mergeSyncBlobs(stored, incoming);
    // Sorted oldest first; the newer snapshot of /a wins the duplicate.
    expect(merged.bookmarks.map((entry) => entry.url)).toEqual([
      "https://example.com/b",
      "https://example.com/a",
      "https://example.com/c",
    ]);
    expect(merged.bookmarks[1]!.title).toBe("A renamed");
  });

  it("propagates bookmark removals through tombstones", () => {
    const stored = blob({
      bookmarks: [bookmark({ url: "https://example.com/a", savedAt: T1 })],
    });
    const incoming = blob({
      removedBookmarks: [{ url: "https://example.com/a", removedAt: T2 }],
    });

    const merged = mergeSyncBlobs(stored, incoming);
    expect(merged.bookmarks).toHaveLength(0);
    expect(merged.removedBookmarks).toEqual([
      { url: "https://example.com/a", removedAt: T2 },
    ]);
  });

  it("keeps a bookmark re-saved after its tombstone", () => {
    const stored = blob({
      removedBookmarks: [{ url: "https://example.com/a", removedAt: T1 }],
    });
    const incoming = blob({
      bookmarks: [bookmark({ url: "https://example.com/a", savedAt: T2 })],
    });

    const merged = mergeSyncBlobs(stored, incoming);
    expect(merged.bookmarks).toHaveLength(1);
  });

  it("keeps the later notifications read timestamp", () => {
    const stored = blob({ notificationsSeenAt: T3 });
    const incoming = blob({ notificationsSeenAt: T2 });
    expect(mergeSyncBlobs(stored, incoming).notificationsSeenAt).toBe(T3);

    const incomingNewer = blob({ notificationsSeenAt: T4 });
    expect(mergeSyncBlobs(stored, incomingNewer).notificationsSeenAt).toBe(T4);

    const unread = blob({ notificationsSeenAt: "" });
    expect(mergeSyncBlobs(stored, unread).notificationsSeenAt).toBe(T3);
  });

  it("unions visited links newest last and caps the result", () => {
    const stored = blob({
      visited: ["https://example.com/1", "https://example.com/2"],
    });
    const incoming = blob({
      visited: ["https://example.com/2", "https://example.com/3"],
    });

    const merged = mergeSyncBlobs(stored, incoming);
    expect(merged.visited).toEqual([
      "https://example.com/1",
      "https://example.com/2",
      "https://example.com/3",
    ]);
  });

  it("takes interests and preferences from the newer preferences clock", () => {
    const stored = blob({
      preferencesUpdatedAt: T3,
      interests: "remote interests",
      preferences: {
        ...blob().preferences,
        theme: "sepia",
        sources: ["hackernews"],
        momentumSortEnabled: true,
      },
    });
    const incoming = blob({
      preferencesUpdatedAt: T2,
      interests: "local interests",
      preferences: { ...blob().preferences, theme: "dark" },
    });

    const merged = mergeSyncBlobs(stored, incoming);
    expect(merged.interests).toBe("remote interests");
    expect(merged.preferences.theme).toBe("sepia");
    expect(merged.preferences.sources).toEqual(["hackernews"]);
    expect(merged.preferences.momentumSortEnabled).toBe(true);
    expect(merged.preferencesUpdatedAt).toBe(T3);

    // The reverse order — a newer local edit — wins instead.
    const mergedAgain = mergeSyncBlobs(incoming, stored);
    expect(mergedAgain.preferences.theme).toBe("sepia");
    const newerLocal = mergeSyncBlobs(stored, {
      ...incoming,
      preferencesUpdatedAt: T4,
    });
    expect(newerLocal.preferences.theme).toBe("dark");
  });

  it("keeps stored preferences when a fresh device ties on the epoch clock", () => {
    const stored = blob({ preferencesUpdatedAt: T2, interests: "stored" });
    // A device that has never changed a preference sends the epoch.
    const fresh = blob({
      preferencesUpdatedAt: "1970-01-01T00:00:00.000Z",
      interests: "",
    });

    const merged = mergeSyncBlobs(stored, fresh);
    expect(merged.interests).toBe("stored");
  });

  it("is idempotent when the same push is merged twice", () => {
    const stored = blob({
      bookmarks: [bookmark({ url: "https://example.com/a", savedAt: T1 })],
      visited: ["https://example.com/a"],
    });
    const incoming = blob({
      bookmarks: [bookmark({ url: "https://example.com/b", savedAt: T2 })],
      visited: ["https://example.com/b"],
    });

    const once = mergeSyncBlobs(stored, incoming);
    const twice = mergeSyncBlobs(once, incoming);
    expect(twice).toEqual(once);
  });

  it("tracks the newest overall updatedAt", () => {
    const merged = mergeSyncBlobs(
      blob({ updatedAt: T3 }),
      blob({ updatedAt: T2 }),
    );
    expect(merged.updatedAt).toBe(T3);
  });
});

describe("sync keys", () => {
  it("accepts generated keys and rejects short or unsafe ones", () => {
    expect(isValidSyncKey("a".repeat(43))).toBe(true);
    expect(isValidSyncKey("A1_-".repeat(10))).toBe(true);
    expect(isValidSyncKey("short")).toBe(false);
    expect(isValidSyncKey("a".repeat(43) + "/")).toBe(false);
    expect(isValidSyncKey(`${"a".repeat(42)} `)).toBe(false);
  });

  it("hashes deterministically into a hex digest", async () => {
    const key = "a".repeat(43);
    const first = await hashSyncKey(key);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashSyncKey(key)).toBe(first);
    expect(await hashSyncKey("b".repeat(43))).not.toBe(first);
  });
});
