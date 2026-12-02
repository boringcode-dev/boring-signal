// Full-text read-later archive (issue #48). When a bookmark is saved, the
// client sends the preview blocks it already has (or fetches them first) to
// PUT /api/saved; this module validates that payload so the stored copy can
// only ever contain the same safe block shapes `/api/preview` emits. Plain
// text plus validated public http(s) links/images — never upstream HTML.
//
// The archive is personal: rows are scoped to the SHA-256 hash of the
// client's sync key (or its on-device archive key), and the storage caps
// below bound both one article and one key's whole archive. Eviction is
// oldest-first and keeps the article just written.

import type {
  PreviewBlock,
  PreviewSegment,
  PreviewTextBlockType,
} from "./preview.ts";
import {
  normalizeCodeLanguage,
  normalizePreviewUrl,
} from "./preview.ts";

/** One stored article's JSON, matching the /api/preview response shape so
 * the client renders an archived copy with the same code path. */
export interface SavedArticlePayload {
  url: string;
  title: string;
  site_name: string;
  byline: string | null;
  published_at: string | null;
  reading_minutes: number | null;
  blocks: PreviewBlock[];
}

export interface SavedArticleSummary {
  url: string;
  title: string;
  source: string;
  archivedAt: string;
  sizeBytes: number;
}

export interface SavedArticleLimits {
  maxArticleBytes: number;
  maxItems: number;
  maxBytes: number;
}

export interface SavedArticleEvictionRow {
  url: string;
  archivedAt: string;
  sizeBytes: number;
}

// 128 KiB comfortably holds an extraction (the extractor stops at ~40K
// characters of text plus image/table metadata) while keeping one runaway
// article from consuming a whole key's budget.
export const MAX_SAVED_ARTICLE_BYTES = 128 * 1024;
export const MAX_SAVED_ARTICLES_PER_KEY = 200;
export const MAX_SAVED_TOTAL_BYTES_PER_KEY = 16 * 1024 * 1024;

const MAX_BLOCKS = 120;
const MAX_BLOCK_CHARS = 4_000;
const MAX_IMAGES = 20;
const MAX_TABLES = 5;
const MAX_TABLE_ROWS = 15;
const MAX_TABLE_COLUMNS = 6;
const MAX_TABLE_CELL_CHARS = 150;
const MAX_TITLE_CHARS = 300;
const MAX_SITE_NAME_CHARS = 120;
const MAX_BYLINE_CHARS = 120;

const TEXT_BLOCK_TYPES = new Set<PreviewTextBlockType>([
  "heading",
  "paragraph",
  "list",
  "quote",
]);

export type SavedPayloadResult =
  | { ok: true; payload: SavedArticlePayload; sizeBytes: number }
  | { ok: false; reason: "empty" | "invalid" | "too_large" };

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, maxLength)
    : "";
}

function codeText(value: unknown, maxLength: number): string {
  return typeof value === "string"
    ? value
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n")
        .trim()
        .slice(0, maxLength)
    : "";
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function readingMinutesOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(Math.round(value), 10_000)
    : null;
}

function publicUrl(value: unknown): string | null {
  return typeof value === "string" ? normalizePreviewUrl(value) : null;
}

function normalizeSegment(raw: unknown): PreviewSegment | null {
  const record = asRecord(raw);
  if (!record) return null;
  const segmentText = text(record.text, MAX_BLOCK_CHARS);
  if (segmentText === "") return null;
  const segment: PreviewSegment = { text: segmentText };
  const href = publicUrl(record.href);
  if (href !== null) segment.href = href;
  if (record.strong === true) segment.strong = true;
  if (record.em === true) segment.em = true;
  if (record.code === true) segment.code = true;
  return segment;
}

function normalizeSegments(raw: unknown[]): PreviewSegment[] {
  const segments: PreviewSegment[] = [];
  for (const value of raw) {
    const segment = normalizeSegment(value);
    if (segment) segments.push(segment);
  }
  return segments;
}

function normalizeTextBlock(
  type: PreviewTextBlockType,
  record: Record<string, unknown>,
): PreviewBlock | null {
  if (Array.isArray(record.segments)) {
    const segments = normalizeSegments(record.segments);
    return segments.length > 0 ? { type, segments } : null;
  }
  const blockText = text(record.text, MAX_BLOCK_CHARS);
  return blockText !== "" ? { type, text: blockText } : null;
}

function normalizeCodeBlock(record: Record<string, unknown>): PreviewBlock | null {
  const blockText = codeText(record.text, MAX_BLOCK_CHARS);
  if (blockText === "") return null;
  const language = normalizeCodeLanguage(
    typeof record.language === "string" ? record.language : undefined,
  );
  return language === undefined
    ? { type: "code", text: blockText }
    : { type: "code", text: blockText, language };
}

function normalizeImageBlock(
  record: Record<string, unknown>,
): PreviewBlock | null {
  const src = publicUrl(record.src);
  if (src === null) return null;
  const block: PreviewBlock = {
    type: "image",
    src,
    alt: text(record.alt, 300),
  };
  const caption = text(record.caption, 300);
  if (caption !== "") block.caption = caption;
  const width = imageDimension(record.width);
  if (width !== undefined) block.width = width;
  const height = imageDimension(record.height);
  if (height !== undefined) block.height = height;
  return block;
}

function imageDimension(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 10_000
    ? value
    : undefined;
}

function normalizeTableBlock(
  record: Record<string, unknown>,
): PreviewBlock | null {
  if (!Array.isArray(record.rows)) return null;
  const rows: string[][] = [];
  for (const rawRow of record.rows.slice(0, MAX_TABLE_ROWS)) {
    if (!Array.isArray(rawRow)) continue;
    const row = rawRow
      .slice(0, MAX_TABLE_COLUMNS)
      .map((cell) => text(cell, MAX_TABLE_CELL_CHARS));
    if (row.length === 0 || row.every((cell) => cell === "")) continue;
    rows.push(row);
  }
  if (rows.length === 0) return null;
  return { type: "table", header: record.header === true, rows };
}

/** Validates one untrusted block. Returns null for anything that is not a
 * known block shape (or references a non-public URL), so a stored archive
 * can never hold values the preview renderer would not have produced. */
export function normalizeSavedBlock(raw: unknown): PreviewBlock | null {
  const record = asRecord(raw);
  if (!record || typeof record.type !== "string") return null;
  if (TEXT_BLOCK_TYPES.has(record.type as PreviewTextBlockType)) {
    return normalizeTextBlock(record.type as PreviewTextBlockType, record);
  }
  switch (record.type) {
    case "code":
      return normalizeCodeBlock(record);
    case "image":
      return normalizeImageBlock(record);
    case "table":
      return normalizeTableBlock(record);
    default:
      return null;
  }
}

function normalizeBlocks(raw: unknown): PreviewBlock[] {
  if (!Array.isArray(raw)) return [];
  const blocks: PreviewBlock[] = [];
  let images = 0;
  let tables = 0;
  for (const value of raw) {
    if (blocks.length >= MAX_BLOCKS) break;
    const record = asRecord(value);
    if (record?.type === "image" && images >= MAX_IMAGES) continue;
    if (record?.type === "table" && tables >= MAX_TABLES) continue;
    const block = normalizeSavedBlock(value);
    if (!block) continue;
    if (block.type === "image") images += 1;
    if (block.type === "table") tables += 1;
    blocks.push(block);
  }
  return blocks;
}

export function savedPayloadBytes(payload: SavedArticlePayload): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

/**
 * Builds the stored payload from the client's PUT body (the /api/preview
 * response it fetched, or the blocks it already had open). `fallbackTitle`
 * is the stored item's title, used when the payload has none. Returns
 * `empty` for a preview with no usable blocks — blocked, empty, and
 * unsupported previews never reach this with blocks, and anything that does
 * and still has none is not archived.
 */
export function buildSavedArticlePayload(
  raw: unknown,
  fallbackTitle: string,
  limits: SavedArticleLimits = {
    maxArticleBytes: MAX_SAVED_ARTICLE_BYTES,
    maxItems: MAX_SAVED_ARTICLES_PER_KEY,
    maxBytes: MAX_SAVED_TOTAL_BYTES_PER_KEY,
  },
): SavedPayloadResult {
  const record = asRecord(raw);
  if (!record) return { ok: false, reason: "invalid" };
  const url = publicUrl(record.url);
  if (url === null) return { ok: false, reason: "invalid" };

  const blocks = normalizeBlocks(record.blocks);
  if (blocks.length === 0) return { ok: false, reason: "empty" };

  const payload: SavedArticlePayload = {
    url,
    title:
      text(record.title, MAX_TITLE_CHARS) ||
      text(fallbackTitle, MAX_TITLE_CHARS) ||
      url,
    site_name: text(record.site_name, MAX_SITE_NAME_CHARS),
    byline: text(record.byline, MAX_BYLINE_CHARS) || null,
    published_at: isoOrNull(record.published_at),
    reading_minutes: readingMinutesOrNull(record.reading_minutes),
    blocks,
  };
  const sizeBytes = savedPayloadBytes(payload);
  if (sizeBytes > limits.maxArticleBytes) {
    return { ok: false, reason: "too_large" };
  }
  return { ok: true, payload, sizeBytes };
}

/** Parses a stored blocks_json column. A corrupt or invalid row behaves
 * like a missing one so the client falls back to the live preview. */
export function parseStoredSavedPayload(
  json: string,
): SavedArticlePayload | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const result = buildSavedArticlePayload(raw, "");
  return result.ok ? result.payload : null;
}

/**
 * URLs to delete after writing `keepUrl`, oldest archive first, until the
 * key is back under both the article count and total byte caps. The freshly
 * written article always survives (the per-article cap keeps it under the
 * total cap on its own).
 */
export function planSavedEvictions(
  rows: ReadonlyArray<SavedArticleEvictionRow>,
  limits: Pick<SavedArticleLimits, "maxItems" | "maxBytes">,
  keepUrl: string,
): string[] {
  const ordered = [...rows].sort(
    (a, b) =>
      b.archivedAt.localeCompare(a.archivedAt) || b.url.localeCompare(a.url),
  );
  const evicted: string[] = [];
  const keptRow = ordered.find((row) => row.url === keepUrl);
  let kept = keptRow ? 1 : 0;
  let bytes = keptRow?.sizeBytes ?? 0;
  for (const row of ordered) {
    if (row.url === keepUrl) continue;
    if (kept + 1 > limits.maxItems || bytes + row.sizeBytes > limits.maxBytes) {
      evicted.push(row.url);
      continue;
    }
    kept += 1;
    bytes += row.sizeBytes;
  }
  return evicted;
}
