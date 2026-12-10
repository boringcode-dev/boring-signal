// Pure serializers for signal's published feeds: RSS 2.0, Atom (RFC 4287),
// and JSON Feed 1.1. No platform imports - the caller injects the request
// origin so every link is absolute, and XML output is sanitized to XML 1.0's
// allowed character set so untrusted upstream titles/summaries can never
// break the document or inject markup.
//
// Serialization is plain string building: no I/O, no per-item work beyond
// escaping, so a feed render stays well inside the Workers Free CPU budget.

import type { FeedItem } from "./domain.ts";
import { buildCards } from "./service.ts";

export type FeedFormat = "rss" | "atom" | "json";

export const FEED_FORMATS: readonly FeedFormat[] = ["rss", "atom", "json"];

export interface FeedOptions {
  /** Absolute site origin, e.g. https://signal.example. A trailing slash is
   * ignored. */
  origin: string;
  /** Source key for a per-source feed; omit for the combined feed. */
  source?: string;
  /** Human label for the source, e.g. "Hacker News". */
  sourceLabel?: string;
  /** Latest successful refresh for the feed's scope (ISO 8601). */
  updatedAt?: string;
  /** WebSub hub URL. When set it is advertised in the feed; when unset the
   * feed carries no hub reference. */
  hubUrl?: string;
  /** Generator label, e.g. "signal. 1.2.3". */
  generator?: string;
  /** Display labels keyed by source key, used for item categories. */
  sourceLabels?: Record<string, string>;
}

export interface FeedEntry {
  /** Stable GUID: the item's canonical permalink. */
  id: string;
  title: string;
  /** The original article URL (absolute). */
  url: string;
  /** signal's own server-rendered permalink for the item. */
  permalink: string;
  summary?: string;
  /** Card brief (stats/date/summary line) from core/service.ts's buildCards. */
  brief?: string;
  author?: string;
  publishedAt?: string;
  updatedAt?: string;
  commentsUrl?: string;
  score?: number;
  source: string;
  sourceLabel: string;
}

// XML 1.0's Char production allows #x9, #xA, #xD, [#x20-#xD7FF],
// [#xE000-#xFFFD], and [#x10000-#x10FFFF]. Everything else (control
// characters, noncharacters, lone surrogates) is stripped so untrusted
// upstream text cannot produce an invalid document. Valid surrogate pairs
// are kept, so astral characters (emoji) survive.
function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd)
  );
}

/** Removes characters that are not legal XML 1.0 text. */
export function sanitizeXmlText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value.charAt(i) + value.charAt(i + 1);
        i += 1;
      }
      // A lone high surrogate is dropped.
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue; // Lone low surrogate.
    if (isXmlChar(code)) out += value.charAt(i);
  }
  return out;
}

/** Sanitizes and escapes text for either an XML text node or an attribute
 * value. Escaping quotes/apostrophes in text is harmless and keeps one
 * function correct in both contexts. */
export function escapeXml(value: string): string {
  return sanitizeXmlText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function trimOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

/** RFC 822 date for RSS (`Mon, 01 Dec 2026 00:00:00 GMT`), also a valid
 * HTTP-date for `Last-Modified`. */
export function toHttpDate(iso: string | undefined): string | undefined {
  if (!iso || iso.trim() === "") return undefined;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return undefined;
  return new Date(ms).toUTCString();
}

function normalizeIso(value: string | undefined): string | undefined {
  if (!value || value.trim() === "") return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function absoluteHttpUrl(
  raw: string | undefined,
  origin: string,
): string | undefined {
  if (!raw || raw.trim() === "") return undefined;
  try {
    const url = new URL(raw.trim(), origin);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Canonical, server-rendered permalink for a stored item. This is also the
 * item's feed GUID, so it must stay byte-for-byte stable across refreshes:
 * it derives only from the origin and the item's stable (source, externalId)
 * identity - never from fetchedAt, scores, or rank.
 *
 * GitHub external ids are `owner/repo`, so slashes are kept literal rather
 * than percent-encoded; the permalink route treats everything after
 * `/item/<source>/` as the external id.
 */
export function itemPermalink(
  origin: string,
  source: string,
  externalId: string,
): string {
  const encodedExternalId = encodeURIComponent(externalId).replace(
    /%2F/gi,
    "/",
  );
  return `${trimOrigin(origin)}/item/${encodeURIComponent(source)}/${encodedExternalId}`;
}

export function feedPath(format: FeedFormat, source?: string): string {
  const extension =
    format === "rss" ? "xml" : format === "atom" ? "atom" : "json";
  return source
    ? `/feed/${encodeURIComponent(source)}.${extension}`
    : `/feed.${extension}`;
}

export function feedUrl(
  origin: string,
  format: FeedFormat,
  source?: string,
): string {
  return `${trimOrigin(origin)}${feedPath(format, source)}`;
}

export function feedContentType(format: FeedFormat): string {
  switch (format) {
    case "rss":
      return "application/rss+xml; charset=utf-8";
    case "atom":
      return "application/atom+xml; charset=utf-8";
    case "json":
      return "application/feed+json; charset=utf-8";
  }
}

function feedTitle(options: FeedOptions): string {
  return options.sourceLabel ? `signal. - ${options.sourceLabel}` : "signal.";
}

function feedDescription(options: FeedOptions): string {
  return options.sourceLabel
    ? `Latest ${options.sourceLabel} items from signal.`
    : "Latest items from Hacker News, GitHub Trending, and Hugging Face Trending Papers.";
}

function feedSiteUrl(options: FeedOptions): string {
  const origin = trimOrigin(options.origin);
  return options.source
    ? `${origin}/?source=${encodeURIComponent(options.source)}`
    : `${origin}/`;
}

/**
 * Builds serializable entries from stored rows. Card conventions (the brief
 * line shown on the home page) come from buildCards so feeds describe items
 * the same way the site does. All text is sanitized once here; XML renderers
 * only have to escape it.
 */
export function buildFeedEntries(
  items: FeedItem[],
  options: FeedOptions,
): FeedEntry[] {
  const cards = buildCards(items, 0);
  return items.map((item, index) => {
    const permalink = itemPermalink(options.origin, item.source, item.externalId);
    const url = absoluteHttpUrl(item.url, options.origin) ?? permalink;
    const commentsUrl = absoluteHttpUrl(item.commentsUrl, options.origin);
    const summary = item.summary?.trim();
    const brief = cards[index]?.brief;
    const author = item.author?.trim();
    const publishedAt =
      normalizeIso(item.publishedAt) ?? normalizeIso(item.fetchedAt);
    return {
      id: permalink,
      title: sanitizeXmlText(item.title.trim() || item.externalId),
      url,
      permalink,
      ...(summary ? { summary: sanitizeXmlText(summary) } : {}),
      ...(brief ? { brief: sanitizeXmlText(brief) } : {}),
      ...(author ? { author: sanitizeXmlText(author) } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(publishedAt ? { updatedAt: publishedAt } : {}),
      ...(commentsUrl ? { commentsUrl } : {}),
      ...(item.score != null ? { score: item.score } : {}),
      source: item.source,
      sourceLabel: options.sourceLabels?.[item.source] ?? item.source,
    };
  });
}

function feedUpdatedAt(options: FeedOptions, entries: FeedEntry[]): string {
  const updated = normalizeIso(options.updatedAt);
  if (updated) return updated;
  for (const entry of entries) {
    const candidate = entry.updatedAt ?? entry.publishedAt;
    if (candidate) return candidate;
  }
  return "1970-01-01T00:00:00.000Z";
}

function descriptionFor(entry: FeedEntry): string {
  return entry.summary ?? entry.brief ?? entry.title;
}

/** RSS 2.0 has no text/HTML type attribute; readers treat `<description>` as
 * HTML. HTML-escape first so plain text like "a < b" renders literally, then
 * XML-escape that for the document (the usual double-escape RSS requires). */
function escapeRssDescription(value: string): string {
  const html = value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escapeXml(html);
}

export function renderRssFeed(
  options: FeedOptions,
  entries: FeedEntry[],
): string {
  const title = feedTitle(options);
  const siteUrl = feedSiteUrl(options);
  const selfUrl = feedUrl(options.origin, "rss", options.source);
  const hubUrl = options.hubUrl?.trim();
  const updatedAt = feedUpdatedAt(options, entries);
  const items = entries.map(renderRssItem).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(siteUrl)}</link>
    <description>${escapeXml(feedDescription(options))}</description>
    <language>en</language>
    <lastBuildDate>${escapeXml(toHttpDate(updatedAt) ?? "")}</lastBuildDate>
    <generator>${escapeXml(options.generator ?? "signal.")}</generator>
    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>
${hubUrl ? `    <atom:link href="${escapeXml(hubUrl)}" rel="hub"/>\n` : ""}${items}
  </channel>
</rss>
`;
}

function renderRssItem(entry: FeedEntry): string {
  const lines = [
    "    <item>",
    `      <title>${escapeXml(entry.title)}</title>`,
    `      <link>${escapeXml(entry.url)}</link>`,
    `      <guid isPermaLink="true">${escapeXml(entry.id)}</guid>`,
  ];
  const pubDate = toHttpDate(entry.publishedAt ?? entry.updatedAt);
  if (pubDate) lines.push(`      <pubDate>${escapeXml(pubDate)}</pubDate>`);
  lines.push(
    `      <description>${escapeRssDescription(descriptionFor(entry))}</description>`,
  );
  if (entry.author) {
    lines.push(`      <dc:creator>${escapeXml(entry.author)}</dc:creator>`);
  }
  if (entry.commentsUrl) {
    lines.push(`      <comments>${escapeXml(entry.commentsUrl)}</comments>`);
  }
  lines.push(`      <category>${escapeXml(entry.sourceLabel)}</category>`);
  lines.push("    </item>");
  return lines.join("\n");
}

export function renderAtomFeed(
  options: FeedOptions,
  entries: FeedEntry[],
): string {
  const title = feedTitle(options);
  const siteUrl = feedSiteUrl(options);
  const selfUrl = feedUrl(options.origin, "atom", options.source);
  const hubUrl = options.hubUrl?.trim();
  const updatedAt = feedUpdatedAt(options, entries);
  const entriesXml = entries.map(renderAtomEntry).join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
  <title>${escapeXml(title)}</title>
  <subtitle>${escapeXml(feedDescription(options))}</subtitle>
  <id>${escapeXml(selfUrl)}</id>
  <updated>${escapeXml(updatedAt)}</updated>
  <link rel="self" type="application/atom+xml" href="${escapeXml(selfUrl)}"/>
  <link rel="alternate" type="text/html" href="${escapeXml(siteUrl)}"/>
${hubUrl ? `  <link rel="hub" href="${escapeXml(hubUrl)}"/>\n` : ""}  <author><name>signal.</name></author>
  <generator uri="${escapeXml(trimOrigin(options.origin))}/">${escapeXml(options.generator ?? "signal.")}</generator>
${entriesXml}
</feed>
`;
}

function renderAtomEntry(entry: FeedEntry): string {
  const lines = [
    "  <entry>",
    `    <title>${escapeXml(entry.title)}</title>`,
    `    <id>${escapeXml(entry.id)}</id>`,
    `    <link rel="alternate" type="text/html" href="${escapeXml(entry.url)}"/>`,
  ];
  if (entry.commentsUrl) {
    lines.push(
      `    <link rel="related" type="text/html" href="${escapeXml(entry.commentsUrl)}"/>`,
    );
  }
  if (entry.publishedAt) {
    lines.push(`    <published>${escapeXml(entry.publishedAt)}</published>`);
  }
  lines.push(
    `    <updated>${escapeXml(entry.updatedAt ?? entry.publishedAt ?? "1970-01-01T00:00:00.000Z")}</updated>`,
  );
  lines.push(
    `    <summary type="text">${escapeXml(descriptionFor(entry))}</summary>`,
  );
  if (entry.author) {
    lines.push(`    <author><name>${escapeXml(entry.author)}</name></author>`);
  }
  lines.push(`    <category term="${escapeXml(entry.source)}"/>`);
  lines.push("  </entry>");
  return lines.join("\n");
}

export function renderJsonFeed(
  options: FeedOptions,
  entries: FeedEntry[],
): string {
  const hubUrl = options.hubUrl?.trim();
  const payload = {
    version: "https://jsonfeed.org/version/1.1",
    title: feedTitle(options),
    home_page_url: feedSiteUrl(options),
    feed_url: feedUrl(options.origin, "json", options.source),
    description: feedDescription(options),
    language: "en",
    ...(hubUrl ? { _websub: { hub: hubUrl } } : {}),
    items: entries.map(jsonFeedItem),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function jsonFeedItem(entry: FeedEntry): Record<string, unknown> {
  const content = entry.summary ?? entry.brief;
  const item: Record<string, unknown> = {
    id: entry.id,
    url: entry.url,
    title: entry.title,
    tags: [entry.source],
  };
  if (content) item.content_text = content;
  if (entry.summary) item.summary = entry.summary;
  if (entry.publishedAt) item.date_published = entry.publishedAt;
  if (entry.updatedAt) item.date_modified = entry.updatedAt;
  if (entry.author) item.authors = [{ name: entry.author }];
  const signal: Record<string, unknown> = {
    source: entry.source,
    source_label: entry.sourceLabel,
    permalink: entry.permalink,
  };
  if (entry.score != null) signal.score = entry.score;
  if (entry.commentsUrl) signal.comments_url = entry.commentsUrl;
  item._signal = signal;
  return item;
}

export function renderFeed(
  format: FeedFormat,
  options: FeedOptions,
  items: FeedItem[],
): string {
  const entries = buildFeedEntries(items, options);
  switch (format) {
    case "rss":
      return renderRssFeed(options, entries);
    case "atom":
      return renderAtomFeed(options, entries);
    case "json":
      return renderJsonFeed(options, entries);
  }
}

/** 32-bit FNV-1a, used only for compact, deterministic cache/ETag keys. */
export function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export interface FeedEtagInput {
  format: FeedFormat;
  source?: string;
  lastSuccessAt?: string;
  appVersion?: string;
  hubUrl?: string;
}

/**
 * Weak ETag seeded from `sync_state.last_success_at` for the feed's scope: a
 * successful refresh changes the stamp, so cached copies and conditional
 * requests invalidate without hashing the body. The app version and hub flag
 * are included because either changes the serialized document.
 */
export function feedEtag(input: FeedEtagInput): string {
  const scope = input.source?.trim() || "all";
  const freshness = input.lastSuccessAt?.trim() || "never";
  const version = input.appVersion?.trim() || "dev";
  const hub = input.hubUrl?.trim()
    ? `hub-${stableHash(input.hubUrl.trim())}`
    : "nohub";
  return `W/"feed-v1-${input.format}-${scope}-${freshness}-${version}-${hub}"`;
}

function stripWeakPrefix(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
}

/**
 * RFC 9110 conditional-request evaluation for a feed: `If-None-Match` takes
 * precedence over `If-Modified-Since`. `lastModified` is the ISO timestamp
 * the response would send (sync_state.last_success_at for the scope).
 */
export function isFeedNotModified(
  headers: Headers,
  etag: string,
  lastModified?: string,
): boolean {
  const ifNoneMatch = headers.get("If-None-Match");
  if (ifNoneMatch !== null) {
    return ifNoneMatch.split(",").some((candidate) => {
      const value = candidate.trim();
      if (value === "*") return true;
      return stripWeakPrefix(value) === stripWeakPrefix(etag);
    });
  }
  const ifModifiedSince = headers.get("If-Modified-Since");
  if (ifModifiedSince && lastModified) {
    const sinceMs = Date.parse(ifModifiedSince);
    const modifiedMs = Date.parse(lastModified);
    if (!Number.isNaN(sinceMs) && !Number.isNaN(modifiedMs)) {
      return Math.floor(modifiedMs / 1000) <= Math.floor(sinceMs / 1000);
    }
  }
  return false;
}

/** `Link` header advertising the feed itself and, when configured, its
 * WebSub hub (the WebSub discovery mechanism for JSON Feed, which has no
 * in-document hub element). */
export function feedLinkHeader(selfUrl: string, hubUrl?: string): string {
  const links = [`<${selfUrl}>; rel="self"`];
  const hub = hubUrl?.trim();
  if (hub) links.push(`<${hub}>; rel="hub"`);
  return links.join(", ");
}
