// User-managed feed helpers (issue #39): the URL policy shared by the feeds
// API and the RssSource adapter, OPML import, and <link rel="alternate">
// discovery. Distinct from core/feed.ts, which serializes this app's own
// published feeds.

import { XMLParser } from "fast-xml-parser";
import { normalizePreviewUrl } from "./preview.ts";
import { parseHtmlDocument } from "./sources/dom.ts";

export const MAX_FEEDS_PER_INSTANCE = 20;
export const MAX_FEED_TITLE_LENGTH = 160;
/** Cap for the page body discovery scans — only <head> matters. */
export const MAX_DISCOVERY_BYTES = 512 * 1024;
/** Cap for an uploaded OPML document. */
export const MAX_OPML_BYTES = 512 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Feed URLs are fetched server-side, so they share the preview path's SSRF
 * policy: http(s) only, no credentials, standard ports, and no
 * loopback/private/link-local hosts. */
export function normalizeFeedUrl(raw: string): string | null {
  return normalizePreviewUrl(raw);
}

/** Default display name for a feed: its host without the www prefix. */
export function feedTitleFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host === "" ? url : host;
  } catch {
    return url;
  }
}

/** Default homepage for a feed: the origin of its URL. */
export function feedSiteUrlFromUrl(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

export function normalizeFeedTitle(raw: unknown): string {
  return typeof raw === "string"
    ? raw.trim().slice(0, MAX_FEED_TITLE_LENGTH)
    : "";
}

export interface FeedFetchOutcome {
  response: Response;
  /** The URL that produced the response after any validated redirects. */
  finalUrl: string;
}

/**
 * Fetches `url` following at most `maxRedirects` redirects, validating
 * every hop with the feed URL policy. `fetch(redirect: "follow")` would let
 * the runtime reach a private host through a public redirect before the
 * policy could reject it, so redirects are followed manually instead.
 */
export async function fetchFeedUrl(
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike = fetch,
  maxRedirects = MAX_REDIRECTS,
): Promise<FeedFetchOutcome> {
  let current = url;
  for (let hop = 0; ; hop++) {
    const response = await fetchImpl(current, { ...init, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: current };
    }
    const location = response.headers.get("location");
    if (!location) return { response, finalUrl: current };
    await response.body?.cancel().catch(() => {});
    if (hop >= maxRedirects) {
      throw new Error(`feed redirect limit exceeded for ${url}`);
    }
    let hopUrl: URL;
    try {
      hopUrl = new URL(location, current);
    } catch {
      throw new Error(`feed redirect has an invalid Location: ${location}`);
    }
    const next = normalizeFeedUrl(hopUrl.toString());
    if (!next) {
      throw new Error(`feed redirects to a blocked URL: ${location}`);
    }
    current = next;
  }
}

/** True when a fetched document looks like an RSS 2.0 or Atom feed rather
 * than an HTML page. Used by discovery so a direct feed URL is added without
 * looking for <link rel="alternate">. JSON Feed and RSS 1.0 (RDF) are
 * deliberately not recognized: the RssSource adapter parses exactly what
 * this detector accepts. */
export function looksLikeFeedDocument(
  contentType: string,
  body: string,
): boolean {
  const normalizedType = contentType.toLowerCase();
  if (
    normalizedType.includes("application/rss+xml") ||
    normalizedType.includes("application/atom+xml")
  ) {
    return true;
  }
  const head = body.slice(0, 512).trimStart();
  if (/^<(rss|feed)[\s>]/i.test(head)) return true;
  if (head.startsWith("<?xml")) {
    // A sitemap or other XML is not a feed; only an XML declaration followed
    // by a supported feed root within the scan window counts.
    return /<(rss|feed)[\s>]/i.test(body.slice(0, 4096));
  }
  return false;
}

export interface OpmlFeed {
  url: string;
  title: string;
}

const opmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  removeNSPrefix: true,
});

/**
 * Extracts the RSS/Atom feed URLs from an OPML document — every nested
 * <outline xmlUrl="..."> regardless of folder depth, deduplicated in
 * document order. Invalid or non-http(s) URLs are skipped rather than
 * failing the import; a document that is not OPML at all throws.
 */
export function parseOpmlFeeds(xml: string): OpmlFeed[] {
  let document: Record<string, unknown>;
  try {
    document = asRecord(opmlParser.parse(xml)) ?? {};
  } catch (error) {
    throw new Error(`invalid OPML: ${errorMessage(error)}`);
  }
  const body = asRecord(asRecord(document.opml)?.body);
  if (!body) throw new Error("invalid OPML: missing <opml><body>");

  const feeds: OpmlFeed[] = [];
  const seen = new Set<string>();
  const walk = (raw: unknown): void => {
    for (const node of asArray(raw)) {
      const outline = asRecord(node);
      if (!outline) continue;
      const xmlUrl = attributeString(outline, "xmlUrl");
      const url = xmlUrl === "" ? null : normalizeFeedUrl(xmlUrl);
      if (url !== null && !seen.has(url)) {
        seen.add(url);
        const title =
          normalizeFeedTitle(
            attributeString(outline, "title") ||
              attributeString(outline, "text"),
          ) || feedTitleFromUrl(url);
        feeds.push({ url, title });
      }
      if (outline.outline !== undefined) walk(outline.outline);
    }
  };
  walk(body.outline);
  return feeds;
}

export interface DiscoveredFeed {
  url: string;
  title: string;
  type: "rss" | "atom";
}

// Ordered by preference: an RSS link beats an Atom link when a page
// advertises both.
const FEED_LINK_TYPES: ReadonlyArray<{
  mime: string;
  type: DiscoveredFeed["type"];
}> = [
  { mime: "application/rss+xml", type: "rss" },
  { mime: "application/atom+xml", type: "atom" },
];

/**
 * Finds the feed links a page advertises via
 * `<link rel="alternate" type="application/rss+xml" href="...">`. Relative
 * hrefs resolve against `pageUrl`, and each result passes the same URL
 * policy as a directly added feed. Pure so the autodiscovery rules are unit
 * tested without a network.
 */
export function discoverFeedLinks(
  html: string,
  pageUrl: string,
): DiscoveredFeed[] {
  const document = parseHtmlDocument(html);
  const seen = new Set<string>();
  const ranked: Array<{ feed: DiscoveredFeed; rank: number }> = [];
  for (const element of document.querySelectorAll('link[rel~="alternate"]')) {
    const mime = (element.getAttribute("type") ?? "").trim().toLowerCase();
    const match = FEED_LINK_TYPES.find((candidate) => candidate.mime === mime);
    if (!match) continue;
    const url = resolveHttpUrl(element.getAttribute("href") ?? "", pageUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    ranked.push({
      feed: {
        url,
        title: normalizeFeedTitle(element.getAttribute("title") ?? ""),
        type: match.type,
      },
      rank: FEED_LINK_TYPES.indexOf(match),
    });
  }
  return ranked
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.feed);
}

function resolveHttpUrl(href: string, baseUrl: string): string | null {
  const trimmed = href.trim();
  if (trimmed === "") return null;
  try {
    return normalizeFeedUrl(new URL(trimmed, baseUrl).toString());
  } catch {
    return null;
  }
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

function attributeString(
  record: Record<string, unknown>,
  name: string,
): string {
  // OPML writers disagree on xmlUrl vs xmlurl casing; accept both.
  const value = record[`@_${name}`] ?? record[`@_${name.toLowerCase()}`];
  return typeof value === "string" ? value.trim() : "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
