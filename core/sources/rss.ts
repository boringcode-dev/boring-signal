// RSS 2.0 / Atom adapter for user-managed feeds (issue #39). Parsing is
// pure; the only platform touchpoint is fetch, injected for tests.
//
// Feed rows live in D1 and the registry (core/sources/index.ts build())
// constructs one RssSource per enabled row. Conditional requests use the
// validators stored on the row, so an unchanged feed costs one 304 instead
// of a re-download; a 304 is reported through Source.fetchResult as
// `notModified`, which makes refreshOne leave the stored snapshot alone.

import { XMLParser } from "fast-xml-parser";
import type { FeedItem, FeedRecord } from "../domain.ts";
import { feedTitleFromUrl, fetchFeedUrl, normalizeFeedUrl } from "../feeds.ts";
import type { Source, SourceFetchResult } from "./index.ts";
import {
  cleanString,
  HttpError,
  readHttpErrorDetail,
  readTextWithCap,
  unescapeHtmlEntities,
} from "./util.ts";

/** Hard cap on items accepted from one feed per refresh, independent of the
 * row cap the caller may pass. */
export const MAX_FEED_ITEMS_PER_REFRESH = 50;
/** Body cap for one feed document; feeds above this are truncated and will
 * fail parsing rather than exhausting the Worker's memory. Full-content
 * archive feeds (a blog's whole post history) outgrow 1 MB as they age, so
 * the cap leaves room for them; each invocation parses one source. */
export const MAX_FEED_BYTES = 4_000_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_TITLE_LENGTH = 500;
const MAX_SUMMARY_LENGTH = 500;
const MAX_AUTHOR_LENGTH = 160;
const USER_AGENT = "signal/0.1 (+https://signal.boringcode.dev)";

export interface RssSourceOptions {
  fetchImpl?: typeof fetch;
  /** Items to keep from the newest-first document. Defaults to
   * MAX_FEED_ITEMS_PER_REFRESH and is never allowed above it. */
  maxItems?: number;
  timeoutMs?: number;
}

/** Validators and watch metadata captured by one fetch. The platform's
 * refresh runner persists this onto the feed row. */
export interface RssFetchState {
  notModified: boolean;
  etag?: string;
  lastModified?: string;
  title?: string;
  siteUrl?: string;
}

export class RssSource implements Source {
  readonly feed: FeedRecord;
  private readonly fetchImpl: typeof fetch;
  private readonly maxItems: number;
  private readonly timeoutMs: number;
  private state: RssFetchState | null = null;

  constructor(feed: FeedRecord, options: RssSourceOptions = {}) {
    this.feed = feed;
    this.fetchImpl = options.fetchImpl ?? fetch;
    const requested = options.maxItems ?? MAX_FEED_ITEMS_PER_REFRESH;
    this.maxItems = Math.max(
      1,
      Math.min(requested, MAX_FEED_ITEMS_PER_REFRESH),
    );
    this.timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  }

  key(): string {
    return `feed:${this.feed.id}`;
  }

  label(): string {
    return this.feed.title.trim() || feedTitleFromUrl(this.feed.url);
  }

  homepageUrl(): string {
    if (this.feed.siteUrl.trim() !== "") return this.feed.siteUrl;
    try {
      return new URL(this.feed.url).origin;
    } catch {
      return this.feed.url;
    }
  }

  /** The site's conventional favicon, always over https so an http feed
   * cannot produce a mixed-content icon. The client falls back to the bundled
   * RSS glyph when a site has no `/favicon.ico`. */
  iconUrl(): string | undefined {
    const base = this.feed.siteUrl.trim() || this.feed.url;
    try {
      const hostname = new URL(base).hostname;
      return hostname === "" ? undefined : `https://${hostname}/favicon.ico`;
    } catch {
      return undefined;
    }
  }

  async fetch(): Promise<FeedItem[]> {
    return (await this.fetchResult()).items;
  }

  async fetchResult(): Promise<SourceFetchResult> {
    const headers = new Headers({
      Accept:
        "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.8",
      "User-Agent": USER_AGENT,
    });
    if (this.feed.etag) headers.set("If-None-Match", this.feed.etag);
    if (this.feed.lastModified) {
      headers.set("If-Modified-Since", this.feed.lastModified);
    }

    const { response, finalUrl } = await fetchFeedUrl(
      this.feed.url,
      { headers, signal: AbortSignal.timeout(this.timeoutMs) },
      this.fetchImpl,
    );

    if (response.status === 304) {
      this.state = {
        notModified: true,
        etag: this.feed.etag,
        lastModified: this.feed.lastModified,
        title: this.feed.title,
        siteUrl: this.feed.siteUrl,
      };
      return { items: [], notModified: true };
    }
    if (!response.ok) {
      throw new HttpError(response.status, await readHttpErrorDetail(response));
    }

    const etag = cleanString(response.headers.get("etag"));
    const lastModified = cleanString(response.headers.get("last-modified"));
    const { text, truncated } = await readTextWithCap(response, MAX_FEED_BYTES);
    if (truncated) {
      // Parsing a partial document could save a silently incomplete
      // snapshot as a success, so an oversized feed fails the parse
      // instead. The stored snapshot and validators stay untouched.
      throw new Error(
        `feed document exceeds the ${MAX_FEED_BYTES}-byte parse cap`,
      );
    }
    const parsed = parseFeedDocument(text, this.key(), finalUrl);
    const items = parsed.items.slice(0, this.maxItems);
    this.state = {
      notModified: false,
      etag: etag ?? this.feed.etag,
      lastModified: lastModified ?? this.feed.lastModified,
      title: parsed.title || this.feed.title,
      siteUrl: parsed.siteUrl || this.feed.siteUrl,
    };
    return { items, ...(items.length === 0 ? { empty: true } : {}) };
  }

  /** Validators and metadata from the most recent fetchResult call. */
  lastFetchState(): RssFetchState | null {
    return this.state;
  }
}

export interface ParsedFeed {
  title: string;
  siteUrl: string;
  items: FeedItem[];
}

const feedParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  trimValues: true,
  // Keep every value a string: parseTagValue would turn numeric-looking
  // titles/ids into numbers and silently change the stored externalId.
  parseTagValue: false,
  parseAttributeValue: false,
  // dc:creator -> creator, content:encoded -> encoded.
  removeNSPrefix: true,
  // Real-world feeds embed HTML entities illegally; decode instead of
  // failing the whole document.
  htmlEntities: true,
});

/**
 * Parses an RSS 2.0 or Atom document into FeedItems. Only the prefix through
 * the newest MAX_FEED_ITEMS_PER_REFRESH items is parsed, so a long archive
 * feed cannot exhaust the Worker's CPU budget; the full document is parsed
 * when that prefix is missing or not well-formed on its own. Throws when the
 * document is neither. Items without a usable http(s) link are skipped, and
 * the result is capped at MAX_FEED_ITEMS_PER_REFRESH in document order
 * (feeds list newest first).
 */
export function parseFeedDocument(
  xml: string,
  sourceKey: string,
  feedUrl: string,
): ParsedFeed {
  const prefix = itemPrefix(xml, MAX_FEED_ITEMS_PER_REFRESH);
  if (prefix !== null) {
    try {
      return parseFeedXml(prefix, sourceKey, feedUrl);
    } catch {
      // The cut may have landed inside markup the scanner does not model;
      // fall back to the whole document rather than fail a valid feed.
    }
  }
  return parseFeedXml(xml, sourceKey, feedUrl);
}

/**
 * Returns the document prefix through the closing tag of the `limit`-th
 * <item> or <entry>, with its parent elements closed. Returns null when the
 * document holds fewer. CDATA sections and comments are skipped so markup
 * inside them never counts as an item boundary.
 */
function itemPrefix(xml: string, limit: number): string | null {
  let pos = 0;
  let seen = 0;
  while (pos < xml.length) {
    const open = xml.indexOf("<", pos);
    if (open === -1) return null;
    if (xml.startsWith("<!--", open)) {
      const end = xml.indexOf("-->", open + 4);
      if (end === -1) return null;
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", open)) {
      const end = xml.indexOf("]]>", open + 9);
      if (end === -1) return null;
      pos = end + 3;
      continue;
    }
    const end = xml.indexOf(">", open + 1);
    if (end === -1) return null;
    if (xml.startsWith("</", open)) {
      const qualified = xml.slice(open + 2, end).trim();
      const name = qualified.includes(":")
        ? qualified.slice(qualified.lastIndexOf(":") + 1)
        : qualified;
      if (name === "item" || name === "entry") {
        seen += 1;
        if (seen >= limit) {
          const parent = name === "entry" ? "</feed>" : "</channel></rss>";
          return xml.slice(0, end + 1) + parent;
        }
      }
    }
    pos = end + 1;
  }
  return null;
}

function parseFeedXml(
  xml: string,
  sourceKey: string,
  feedUrl: string,
): ParsedFeed {
  let document: Record<string, unknown>;
  try {
    document = asRecord(feedParser.parse(xml)) ?? {};
  } catch (error) {
    throw new Error(`could not parse feed XML: ${errorMessage(error)}`);
  }

  const rss = asRecord(document.rss);
  if (rss) return parseRssChannel(rss, sourceKey, feedUrl);
  const atom = asRecord(document.feed);
  if (atom) return parseAtomFeed(atom, sourceKey, feedUrl);
  throw new Error(
    "could not parse feed: expected an RSS <rss> or Atom <feed> document",
  );
}

function parseRssChannel(
  rss: Record<string, unknown>,
  sourceKey: string,
  feedUrl: string,
): ParsedFeed {
  const channel = asRecord(rss.channel) ?? {};
  const title = sanitizeText(textOf(channel.title), MAX_TITLE_LENGTH);
  const siteUrl = resolveHttpUrl(textOf(channel.link), feedUrl) ?? "";
  const items: FeedItem[] = [];
  for (const raw of asArray(channel.item)) {
    if (items.length >= MAX_FEED_ITEMS_PER_REFRESH) break;
    const item = asRecord(raw);
    if (!item) continue;
    const parsed = buildItem(
      {
        title: textOf(item.title),
        links: [textOf(item.link)],
        id: textOf(item.guid),
        summary: textOf(item.description) || textOf(item.encoded),
        published: textOf(item.pubDate) || textOf(item.date),
        author: textOf(item.creator) || textOf(item.author),
        comments: textOf(item.comments),
      },
      sourceKey,
      feedUrl,
    );
    if (parsed) items.push(parsed);
  }
  return finishFeed(title, siteUrl, items, feedUrl);
}

function parseAtomFeed(
  feed: Record<string, unknown>,
  sourceKey: string,
  feedUrl: string,
): ParsedFeed {
  const title = sanitizeText(textOf(feed.title), MAX_TITLE_LENGTH);
  const siteUrl = pickAtomLink(feed.link, feedUrl) ?? "";
  const items: FeedItem[] = [];
  for (const raw of asArray(feed.entry)) {
    if (items.length >= MAX_FEED_ITEMS_PER_REFRESH) break;
    const entry = asRecord(raw);
    if (!entry) continue;
    const author = asRecord(entry.author);
    const parsed = buildItem(
      {
        title: textOf(entry.title),
        links: atomLinkHrefs(entry.link),
        id: textOf(entry.id),
        summary: textOf(entry.summary) || textOf(entry.content),
        published: textOf(entry.published) || textOf(entry.updated),
        author: author ? textOf(author.name) : textOf(entry.author),
        comments: "",
      },
      sourceKey,
      feedUrl,
    );
    if (parsed) items.push(parsed);
  }
  return finishFeed(title, siteUrl, items, feedUrl);
}

interface RawItemFields {
  title: string;
  /** Link candidates in preference order (Atom rel=alternate sorts first). */
  links: string[];
  id: string;
  summary: string;
  published: string;
  author: string;
  comments: string;
}

function buildItem(
  fields: RawItemFields,
  sourceKey: string,
  feedUrl: string,
): FeedItem | null {
  let url: string | null = null;
  for (const link of fields.links) {
    url = resolveHttpUrl(link, feedUrl);
    if (url) break;
  }
  const guid = cleanString(fields.id);
  if (!url && guid) url = resolveHttpUrl(guid, feedUrl);
  if (!url) return null;

  const title = sanitizeText(fields.title, MAX_TITLE_LENGTH) || url;
  const summary = sanitizeText(fields.summary, MAX_SUMMARY_LENGTH);
  const author = sanitizeText(fields.author, MAX_AUTHOR_LENGTH);
  return {
    source: sourceKey,
    externalId: stableItemId(guid ?? url),
    title,
    url,
    summary: cleanString(summary),
    author: cleanString(author),
    commentsUrl: cleanString(resolveHttpUrl(fields.comments, feedUrl)),
    publishedAt: parseDate(fields.published),
    sourceRank: 0,
    metadata: {},
  };
}

function finishFeed(
  title: string,
  siteUrl: string,
  items: FeedItem[],
  feedUrl: string,
): ParsedFeed {
  items.forEach((item, index) => {
    item.sourceRank = index + 1;
  });
  return { title, siteUrl: resolveSiteUrl(siteUrl, items, feedUrl), items };
}

const FEED_DOCUMENT_PATH = /\.(?:xml|rss|atom|json|opml)$/i;

/**
 * The declared site link is used unless it points at the feed document
 * itself — some generators put their own XML URL in <link> (the community
 * Anthropic engineering mirror does). In that case the site is the origin
 * most item links share, so the "visit site" link and favicon lookups reach
 * the real site instead of the feed host.
 */
function resolveSiteUrl(
  siteUrl: string,
  items: FeedItem[],
  feedUrl: string,
): string {
  if (siteUrl === "") return "";
  if (siteUrl !== feedUrl && !FEED_DOCUMENT_PATH.test(siteUrlPath(siteUrl))) {
    return siteUrl;
  }
  return dominantItemOrigin(items);
}

function siteUrlPath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function dominantItemOrigin(items: FeedItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    try {
      const origin = new URL(item.url).origin;
      counts.set(origin, (counts.get(origin) ?? 0) + 1);
    } catch {
      // Item URLs are validated when parsed; skip anything unparsable.
    }
  }
  let best = "";
  let bestCount = 0;
  for (const [origin, count] of counts) {
    if (count > bestCount) {
      best = origin;
      bestCount = count;
    }
  }
  return best;
}

/** The first http(s) href among an entry's links, preferring
 * rel="alternate" (or no rel) over self/enclosure links, and HTML over other
 * types within the same rel. */
function pickAtomLink(rawLinks: unknown, baseUrl: string): string | null {
  const ranked = asArray(rawLinks)
    .map((raw) => asRecord(raw))
    .filter((link): link is Record<string, unknown> => link !== null)
    .sort((a, b) => atomLinkRank(a) - atomLinkRank(b));
  for (const link of ranked) {
    const href = typeof link["@_href"] === "string" ? link["@_href"] : "";
    const resolved = resolveHttpUrl(href, baseUrl);
    if (resolved) return resolved;
  }
  return null;
}

function atomLinkHrefs(rawLinks: unknown): string[] {
  return asArray(rawLinks)
    .map((raw) => asRecord(raw))
    .filter((link): link is Record<string, unknown> => link !== null)
    .sort((a, b) => atomLinkRank(a) - atomLinkRank(b))
    .map((link) => (typeof link["@_href"] === "string" ? link["@_href"] : ""))
    .filter((href) => href !== "");
}

function atomLinkRank(link: Record<string, unknown>): number {
  const rel = typeof link["@_rel"] === "string" ? link["@_rel"] : "";
  const type = typeof link["@_type"] === "string" ? link["@_type"] : "";
  if ((rel === "" || rel === "alternate") && (type === "" || type.includes("html"))) {
    return 0;
  }
  if (rel === "" || rel === "alternate") return 1;
  if (rel === "self") return 3;
  return 2;
}

function resolveHttpUrl(raw: string, baseUrl: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  try {
    return normalizeFeedUrl(new URL(trimmed, baseUrl).toString());
  } catch {
    return null;
  }
}

function parseDate(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

const UTF8 = new TextEncoder();

/**
 * Stable 16-hex-character identity for a feed item, derived from its guid
 * (or link). Hashing keeps the item permalink route's 200-character limit
 * satisfied for arbitrarily long upstream guids while staying identical
 * across refreshes, so upserts update the same row. FNV-1a is enough here —
 * this is an identity, not a security boundary.
 */
export function stableItemId(identity: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of UTF8.encode(identity)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/** Strips markup from feed text (CDATA descriptions often carry HTML),
 * decodes entities, collapses whitespace, and caps the length. */
function sanitizeText(raw: string, maxLength: number): string {
  if (raw === "") return "";
  const withoutTags = raw.replace(/<[^>]*>/g, " ");
  return unescapeHtmlEntities(withoutTags)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** Reads a text value from fast-xml-parser output: plain strings, arrays of
 * candidates, or an object carrying #text (an element with attributes). */
function textOf(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node === "number" || typeof node === "boolean") {
    return String(node);
  }
  if (Array.isArray(node)) {
    for (const entry of node) {
      const text = textOf(entry);
      if (text !== "") return text;
    }
    return "";
  }
  const record = asRecord(node);
  if (!record) return "";
  return textOf(record["#text"]);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
