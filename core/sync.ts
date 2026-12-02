// Anonymous multi-device sync state (issue #46).
//
// The browser keeps localStorage as the offline-first source of truth and
// pushes its blob to PUT /api/state; the Worker normalizes that blob, merges
// it with the stored copy using the rules below, and returns the merged
// result. Keeping normalize/merge here — platform-free, pure, and unit
// tested — means the client never replaces the whole blob blind: bookmark
// arrays merge by URL, and preferences follow last-write-wins on
// `preferencesUpdatedAt`.
//
// The sync key itself is never stored. The Worker stores only its SHA-256
// hash in D1, and the key travels in the X-Sync-Key request header (never in
// a URL, which would land in access logs).

export const SYNC_BLOB_VERSION = 1;
// Hard cap shared with PUT /api/state; oversized blobs are rejected, not
// truncated, so a client never silently loses data.
export const MAX_SYNC_BLOB_BYTES = 256 * 1024;
export const MAX_SYNC_BOOKMARKS = 500;
export const MAX_SYNC_VISITED = 500;
export const MAX_SYNC_TOMBSTONES = 200;
export const MAX_SYNC_INTERESTS_LENGTH = 300;
export const MAX_SYNC_FIELD_LENGTH = 2048;
// 32 base64url characters is already 192 bits of entropy; the client
// generates the 43-character form (32 random bytes).
export const SYNC_KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

const KNOWN_SOURCES = ["hackernews", "github", "huggingface"];
// User-managed feeds (issue #39) are instance-wide, so a synced source
// selection may reference them even on a device that has not loaded the
// feed registry yet.
const CUSTOM_SOURCE_PATTERN = /^feed:\d+$/;
/** Upper bound for the synced feed order; the instance itself caps feeds at
 * 20, so this only guards against a hand-crafted blob. */
const MAX_SYNC_FEED_ORDER = 100;
const THEME_PREFERENCES = [
  "system",
  "dark",
  "light",
  "sepia",
  "terminal",
  "glacier",
  "ember",
];
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";

export interface SyncBookmark {
  url: string;
  title: string;
  source: string;
  /** Empty string when the item has no discussion link. */
  commentsUrl: string;
  brief: string;
  host: string;
  savedAt: string;
}

/** Records that a bookmark was removed, so the removal beats an older copy
 * of the same bookmark still present on another device. */
export interface SyncBookmarkTombstone {
  url: string;
  removedAt: string;
}

export interface SyncPreferences {
  theme: string;
  density: "current" | "compact";
  sources: string[];
  /** Display order for user feeds as `feed:<id>` keys, first to last. A
   * device preference: it rides with the last-write-wins preferences half of
   * the blob, so the reader's arrangement follows them across devices. */
  feedOrder: string[];
  aiPersonalizationEnabled: boolean;
  articlePreviewEnabled: boolean;
  mermaidEnabled: boolean;
  bookmarksEnabled: boolean;
  momentumSortEnabled: boolean;
}

export interface SyncBlob {
  version: typeof SYNC_BLOB_VERSION;
  /** Newest change of any kind (informational; stored row updated_at is the
   * server's clock). */
  updatedAt: string;
  /** Last change to `interests` or `preferences` — the last-write-wins
   * clock for the scalar part of the blob. Bookmark and visited arrays are
   * merged by set union, so they never need it. */
  preferencesUpdatedAt: string;
  bookmarks: SyncBookmark[];
  removedBookmarks: SyncBookmarkTombstone[];
  visited: string[];
  interests: string;
  /** Newest notification timestamp this account has seen. Merged by taking
   * the later value, so reading on one device clears the dot on all of them
   * and an older device can never roll it back. Empty when nothing is read. */
  notificationsSeenAt: string;
  preferences: SyncPreferences;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function normalizeIsoTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
}

function normalizeHttpUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (trimmed === "") return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function normalizeSyncBookmark(raw: unknown): SyncBookmark | null {
  const record = asRecord(raw);
  if (!record) return null;
  const url = normalizeHttpUrl(record.url);
  const title = normalizeText(record.title, 300);
  if (url === "" || title === "") return null;
  return {
    url,
    title,
    source: normalizeText(record.source, 64),
    commentsUrl: normalizeHttpUrl(record.commentsUrl),
    brief: normalizeText(record.brief, MAX_SYNC_FIELD_LENGTH),
    host: normalizeText(record.host, 255),
    savedAt: normalizeIsoTimestamp(record.savedAt, EPOCH_ISO),
  };
}

function normalizeTombstone(raw: unknown): SyncBookmarkTombstone | null {
  const record = asRecord(raw);
  if (!record) return null;
  const url = normalizeHttpUrl(record.url);
  if (url === "") return null;
  return {
    url,
    removedAt: normalizeIsoTimestamp(record.removedAt, EPOCH_ISO),
  };
}

function normalizeUrlList(raw: unknown, limit: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of raw) {
    const url = normalizeHttpUrl(value);
    if (url === "" || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out.slice(-limit);
}

function normalizeFeedOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of raw) {
    if (
      typeof value !== "string" ||
      !CUSTOM_SOURCE_PATTERN.test(value) ||
      seen.has(value)
    ) {
      continue;
    }
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_SYNC_FEED_ORDER) break;
  }
  return out;
}

export function normalizeSyncPreferences(raw: unknown): SyncPreferences {
  const record = asRecord(raw) ?? {};
  const theme =
    typeof record.theme === "string" && THEME_PREFERENCES.includes(record.theme)
      ? record.theme
      : "system";
  const sources = new Set<string>();
  if (Array.isArray(record.sources)) {
    for (const value of record.sources) {
      if (
        typeof value === "string" &&
        (KNOWN_SOURCES.includes(value) || CUSTOM_SOURCE_PATTERN.test(value))
      ) {
        sources.add(value);
      }
    }
  }
  return {
    theme,
    density: record.density === "compact" ? "compact" : "current",
    // Mirrors the client's loadSelectedSources: an empty selection means
    // "every source", never "no sources".
    sources: sources.size > 0 ? [...sources] : [...KNOWN_SOURCES],
    feedOrder: normalizeFeedOrder(record.feedOrder),
    aiPersonalizationEnabled: record.aiPersonalizationEnabled === true,
    articlePreviewEnabled: record.articlePreviewEnabled === true,
    mermaidEnabled: record.mermaidEnabled === true,
    bookmarksEnabled: record.bookmarksEnabled === true,
    momentumSortEnabled: record.momentumSortEnabled === true,
  };
}

function dedupeBookmarks(raw: unknown): SyncBookmark[] {
  if (!Array.isArray(raw)) return [];
  const byUrl = new Map<string, SyncBookmark>();
  for (const value of raw) {
    const bookmark = normalizeSyncBookmark(value);
    if (!bookmark) continue;
    const existing = byUrl.get(bookmark.url);
    if (!existing || bookmark.savedAt >= existing.savedAt) {
      byUrl.set(bookmark.url, bookmark);
    }
  }
  return [...byUrl.values()]
    .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
    .slice(-MAX_SYNC_BOOKMARKS);
}

function dedupeTombstones(raw: unknown): SyncBookmarkTombstone[] {
  if (!Array.isArray(raw)) return [];
  const byUrl = new Map<string, SyncBookmarkTombstone>();
  for (const value of raw) {
    const tombstone = normalizeTombstone(value);
    if (!tombstone) continue;
    const existing = byUrl.get(tombstone.url);
    if (!existing || tombstone.removedAt >= existing.removedAt) {
      byUrl.set(tombstone.url, tombstone);
    }
  }
  return [...byUrl.values()]
    .sort((a, b) => a.removedAt.localeCompare(b.removedAt))
    .slice(-MAX_SYNC_TOMBSTONES);
}

export function syncBlobBytes(blob: SyncBlob): number {
  return new TextEncoder().encode(JSON.stringify(blob)).length;
}

/**
 * Validates and canonicalizes an untrusted blob. Returns null for anything
 * that is not a version-1 blob object or that exceeds the size cap after
 * normalization — callers reject it rather than guessing at a repair.
 */
export function normalizeSyncBlob(raw: unknown): SyncBlob | null {
  const record = asRecord(raw);
  if (!record || record.version !== SYNC_BLOB_VERSION) return null;
  const blob: SyncBlob = {
    version: SYNC_BLOB_VERSION,
    updatedAt: normalizeIsoTimestamp(record.updatedAt, EPOCH_ISO),
    preferencesUpdatedAt: normalizeIsoTimestamp(
      record.preferencesUpdatedAt,
      EPOCH_ISO,
    ),
    bookmarks: dedupeBookmarks(record.bookmarks),
    removedBookmarks: dedupeTombstones(record.removedBookmarks),
    visited: normalizeUrlList(record.visited, MAX_SYNC_VISITED),
    interests: normalizeText(record.interests, MAX_SYNC_INTERESTS_LENGTH),
    notificationsSeenAt: normalizeIsoTimestamp(
      record.notificationsSeenAt,
      "",
    ),
    preferences: normalizeSyncPreferences(record.preferences),
  };
  return syncBlobBytes(blob) > MAX_SYNC_BLOB_BYTES ? null : blob;
}

/** Parses a stored blob_json column; a corrupt row behaves like a missing
 * one so sync can recover by writing a fresh blob. */
export function parseStoredSyncBlob(blobJson: string): SyncBlob | null {
  try {
    return normalizeSyncBlob(JSON.parse(blobJson));
  } catch {
    return null;
  }
}

/**
 * Merge for PUT /api/state. Commutative for the array fields, so two devices
 * pushing in either order converge on the same set:
 * - bookmarks: union by URL; the newer `savedAt` snapshot wins a duplicate.
 * - removals: a tombstone at least as new as the bookmark's `savedAt`
 *   removes it — without this, deleting a bookmark could never propagate.
 * - visited: union, keeping the newest MAX_SYNC_VISITED.
 * - interests/preferences: whichever blob has the newer
 *   `preferencesUpdatedAt` wins as a whole (last write wins).
 * - notificationsSeenAt: the later timestamp wins, so read state can only
 *   move forward.
 */
export function mergeSyncBlobs(
  stored: SyncBlob | null,
  incoming: SyncBlob,
): SyncBlob {
  if (!stored) return incoming;

  const bookmarksByUrl = new Map<string, SyncBookmark>();
  for (const bookmark of stored.bookmarks) {
    bookmarksByUrl.set(bookmark.url, bookmark);
  }
  for (const bookmark of incoming.bookmarks) {
    const existing = bookmarksByUrl.get(bookmark.url);
    // `>=` lets the incoming device win exact ties, so remerging our own
    // push is idempotent.
    if (!existing || bookmark.savedAt >= existing.savedAt) {
      bookmarksByUrl.set(bookmark.url, bookmark);
    }
  }

  const tombstonesByUrl = new Map<string, SyncBookmarkTombstone>();
  for (const tombstone of stored.removedBookmarks) {
    tombstonesByUrl.set(tombstone.url, tombstone);
  }
  for (const tombstone of incoming.removedBookmarks) {
    const existing = tombstonesByUrl.get(tombstone.url);
    if (!existing || tombstone.removedAt >= existing.removedAt) {
      tombstonesByUrl.set(tombstone.url, tombstone);
    }
  }
  for (const [url, tombstone] of tombstonesByUrl) {
    const bookmark = bookmarksByUrl.get(url);
    if (bookmark && tombstone.removedAt >= bookmark.savedAt) {
      bookmarksByUrl.delete(url);
    }
  }

  // Strictly newer wins; on a tie the stored blob is kept. A device that has
  // never changed a preference sends the epoch as its clock, so a fresh
  // device joining an existing key can never clobber the stored settings.
  const scalarSource =
    incoming.preferencesUpdatedAt > stored.preferencesUpdatedAt
      ? incoming
      : stored;
  const updatedAt =
    incoming.updatedAt >= stored.updatedAt
      ? incoming.updatedAt
      : stored.updatedAt;
  const visited = [
    ...new Set([...stored.visited, ...incoming.visited]),
  ].slice(-MAX_SYNC_VISITED);

  return {
    version: SYNC_BLOB_VERSION,
    updatedAt,
    preferencesUpdatedAt: scalarSource.preferencesUpdatedAt,
    bookmarks: [...bookmarksByUrl.values()]
      .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
      .slice(-MAX_SYNC_BOOKMARKS),
    removedBookmarks: [...tombstonesByUrl.values()]
      .sort((a, b) => a.removedAt.localeCompare(b.removedAt))
      .slice(-MAX_SYNC_TOMBSTONES),
    visited,
    interests: scalarSource.interests,
    notificationsSeenAt: laterIsoTimestamp(
      stored.notificationsSeenAt,
      incoming.notificationsSeenAt,
    ),
    preferences: scalarSource.preferences,
  };
}

function laterIsoTimestamp(a: string, b: string): string {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return aMs >= bMs ? a : b;
}

export function isValidSyncKey(value: string): boolean {
  return SYNC_KEY_PATTERN.test(value);
}

/** SHA-256 hex of the sync key — the only form that reaches D1. */
export async function hashSyncKey(syncKey: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(syncKey),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
