// Site icons for user feeds: fetched once from the feed's site, persisted in
// D1 (feed_icons), and served by the Worker at /feed-icons/<feed id> with a
// long browser cache. The SSR pages, the client source registry, and the
// Settings feed list all point at that route, so the browser never loads a
// favicon from the upstream site directly — after the first visit per feed,
// icon loads come from the browser cache, then the edge cache, then D1.
//
// Upstream SVG icons are rejected on purpose: serving a remote <svg> from
// this origin would let it run script on direct navigation. Raster formats
// only, with a sniffed type so a server that sends a wrong Content-Type
// still produces a safe response.

import { fetchFeedUrl, normalizeFeedUrl } from "../../../core/feeds.ts";

export const FEED_ICON_PATH_PREFIX = "/feed-icons/";
export const FEED_FALLBACK_ICON = "/static/source-icons/rss.svg";
/** Favicons are small; anything larger is rejected rather than stored. */
export const MAX_FEED_ICON_BYTES = 100 * 1024;
const FETCH_TIMEOUT_MS = 5_000;
/** Conventional favicon locations to try in order, mirroring the client's
 * fallback chain. SVG is deliberately absent: a remote SVG served from this
 * origin could run script on direct navigation. */
const FEED_ICON_PATHS = ["/favicon.ico", "/favicon.png"];
/** Cap for the site page fetched to discover declared icon links. */
const MAX_FEED_ICON_PAGE_BYTES = 512 * 1024;
/** <link> rel values that name a usable raster icon. `mask-icon` is absent
 * because Safari's pinned-tab icons are SVG. */
const ICON_LINK_RELS = new Set([
  "icon",
  "apple-touch-icon",
  "apple-touch-icon-precomposed",
  "fluid-icon",
]);
/** Icons rarely change: a month in the browser, the same at the edge. */
export const FEED_ICON_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
/** A failed upstream fetch is retried after an hour, not a month. */
export const FEED_ICON_FALLBACK_MAX_AGE_SECONDS = 60 * 60;

const ACCEPTED_CONTENT_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

export interface StoredFeedIcon {
  data: ArrayBuffer;
  contentType: string;
}

export interface FeedIconStore {
  getFeedIcon(feedId: number): Promise<StoredFeedIcon | null>;
  saveFeedIcon(feedId: number, icon: StoredFeedIcon): Promise<void>;
}

/** The slice of the Cache API this route uses, so tests can inject a fake. */
export interface FeedIconCache {
  match(request: Request): Promise<Response | null | undefined>;
  put(
    request: Request,
    response: Response,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

export interface FeedIconRequestOptions {
  store: FeedIconStore;
  /** The source's absolute favicon URL, or null when the feed is unknown. */
  resolveIconUrl(feedId: number): Promise<string | null>;
  /** Edge cache; null disables it (local dev, tests). */
  cache?: FeedIconCache | null;
  /** Cache API key. Production passes the real /feed-icons/<id> URL so a
   * dashboard purge reaches the entry; tests and other callers fall back to
   * a synthetic per-feed key. */
  cacheRequest?: Request;
  loadFallback(): Promise<ArrayBuffer>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  userAgent?: string;
  onEvent?: (event: string, fields: Record<string, unknown>) => void;
}

export function feedIconPath(feedId: number): string {
  return `${FEED_ICON_PATH_PREFIX}${feedId}`;
}

export function sniffFeedIconType(bytes: Uint8Array): string | null {
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWithBytes(bytes, [0x00, 0x00, 0x01, 0x00])) {
    return "image/x-icon";
  }
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  if (startsWithAscii(bytes, "GIF87a") || startsWithAscii(bytes, "GIF89a")) {
    return "image/gif";
  }
  if (startsWithAscii(bytes, "RIFF") && asciiAt(bytes, 8, "WEBP")) {
    return "image/webp";
  }
  if (startsWithAscii(bytes, "BM")) {
    return "image/bmp";
  }
  if (asciiAt(bytes, 4, "ftyp") && asciiAt(bytes, 8, "avif")) {
    return "image/avif";
  }
  return null;
}

/**
 * Fetches one upstream favicon under the same SSRF policy as feed fetches
 * (public http(s) only, every redirect hop validated), caps the body size,
 * and returns the bytes with a safe content type. Sites without a
 * conventional `/favicon.ico` are retried at `/favicon.png` (Substack-style
 * publications, for example, only serve the PNG), then at the icons their
 * home page declares in `<link rel="icon">` (static-site generators, for
 * example, only publish hashed/PNG icons). Any failure is a null — callers
 * serve the bundled fallback instead of the upstream site.
 */
export async function fetchFeedIcon(
  url: string,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    userAgent?: string;
  } = {},
): Promise<StoredFeedIcon | null> {
  for (const candidate of feedIconCandidateUrls(url)) {
    const icon = await fetchOneFeedIcon(candidate, options);
    if (icon) return icon;
  }
  const pageUrl = sitePageUrl(url);
  if (pageUrl) {
    for (const candidate of await discoverIconLinks(pageUrl, options)) {
      const icon = await fetchOneFeedIcon(candidate, options);
      if (icon) return icon;
    }
  }
  return null;
}

function sitePageUrl(url: string): string | null {
  try {
    const page = new URL(url);
    return page.origin === "null" ? null : `${page.origin}/`;
  } catch {
    return null;
  }
}

/** Reads the site home page and returns the raster icon URLs it declares. */
async function discoverIconLinks(
  pageUrl: string,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    userAgent?: string;
  },
): Promise<string[]> {
  let response: Response;
  let finalUrl: string;
  try {
    ({ response, finalUrl } = await fetchFeedUrl(
      pageUrl,
      {
        headers: {
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          "User-Agent": options.userAgent ?? "signal/0.1",
        },
        signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS),
      },
      options.fetchImpl ?? fetch,
    ));
  } catch {
    return [];
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return [];
  }
  const declaredLength = Number(response.headers.get("content-length") ?? "");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_FEED_ICON_PAGE_BYTES
  ) {
    await response.body?.cancel().catch(() => {});
    return [];
  }
  const data = await readCappedBody(response, MAX_FEED_ICON_PAGE_BYTES);
  if (!data) return [];
  return iconLinksFromHtml(new TextDecoder().decode(data), finalUrl);
}

/**
 * Absolute public-http(s) icon URLs declared by the page, in document
 * order. SVG declarations are skipped: serving a remote SVG from this origin
 * would let it run script on direct navigation.
 */
function iconLinksFromHtml(html: string, baseUrl: string): string[] {
  const links: string[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.some((token) => ICON_LINK_RELS.has(token))) continue;
    const href = attribute(tag, "href");
    if (!href) continue;
    const resolved = resolveIconHref(href, baseUrl);
    if (resolved && !links.includes(resolved)) links.push(resolved);
  }
  return links;
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(
    `(?:^|[\\s/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  ).exec(tag);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function resolveIconHref(href: string, baseUrl: string): string | null {
  let resolved: URL;
  try {
    resolved = new URL(href.replace(/&amp;/gi, "&"), baseUrl);
  } catch {
    return null;
  }
  if (/\.svg$/i.test(resolved.pathname)) return null;
  return normalizeFeedUrl(resolved.toString());
}

function feedIconCandidateUrls(url: string): string[] {
  try {
    const candidates = FEED_ICON_PATHS.map((path) => {
      const candidate = new URL(url);
      candidate.pathname = path;
      return candidate.toString();
    });
    return [...new Set(candidates)];
  } catch {
    return [url];
  }
}

async function fetchOneFeedIcon(
  url: string,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    userAgent?: string;
  },
): Promise<StoredFeedIcon | null> {
  let response: Response;
  try {
    ({ response } = await fetchFeedUrl(
      url,
      {
        headers: {
          Accept: "image/*",
          "User-Agent": options.userAgent ?? "signal/0.1",
        },
        signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS),
      },
      options.fetchImpl ?? fetch,
    ));
  } catch {
    return null;
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const declaredLength = Number(response.headers.get("content-length") ?? "");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_FEED_ICON_BYTES
  ) {
    await response.body?.cancel().catch(() => {});
    return null;
  }

  const data = await readCappedBody(response, MAX_FEED_ICON_BYTES);
  if (!data) return null;
  const bytes = new Uint8Array(data);
  const contentType = feedIconContentType(response.headers, bytes);
  return contentType ? { data, contentType } : null;
}

/** Reads the icon response body up to `limit` bytes, so a site without a
 * Content-Length cannot stream an unbounded body into the Worker. */
async function readCappedBody(
  response: Response,
  limit: number,
): Promise<ArrayBuffer | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  if (total === 0) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

function feedIconContentType(
  headers: Headers,
  bytes: Uint8Array,
): string | null {
  const sniffed = sniffFeedIconType(bytes);
  if (sniffed) return sniffed;
  const declared = (headers.get("content-type") ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  return declared && ACCEPTED_CONTENT_TYPES.has(declared) ? declared : null;
}

function startsWithBytes(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

function startsWithAscii(bytes: Uint8Array, text: string): boolean {
  return asciiAt(bytes, 0, text);
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.byteLength < offset + text.length) return false;
  for (let index = 0; index < text.length; index++) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

/**
 * Serves /feed-icons/<feedId>: edge cache, then the D1 copy, then one
 * upstream fetch whose bytes are stored for every later request. An upstream
 * failure serves the bundled RSS glyph with a short cache so the fetch is
 * retried later instead of being cached for a month.
 */
export async function handleFeedIconRequest(
  feedId: number,
  options: FeedIconRequestOptions,
): Promise<Response> {
  const cacheRequest = options.cacheRequest ?? feedIconCacheRequest(feedId);
  const cache = options.cache ?? null;
  if (cache) {
    const cached = await readIconCache(cache, cacheRequest);
    if (cached) return cached;
  }

  let stored: StoredFeedIcon | null = null;
  try {
    stored = await options.store.getFeedIcon(feedId);
  } catch (error) {
    options.onEvent?.("feed_icon_read_failed", {
      feed_id: feedId,
      error: errorMessage(error),
    });
  }
  if (stored) {
    return withEdgeCache(
      cache,
      cacheRequest,
      iconResponse(stored, FEED_ICON_MAX_AGE_SECONDS),
      FEED_ICON_MAX_AGE_SECONDS,
    );
  }

  let iconUrl: string | null = null;
  try {
    iconUrl = await options.resolveIconUrl(feedId);
  } catch (error) {
    options.onEvent?.("feed_icon_source_read_failed", {
      feed_id: feedId,
      error: errorMessage(error),
    });
  }
  if (!iconUrl) {
    return new Response("not found", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const icon = await fetchFeedIcon(iconUrl, options);
  if (!icon) {
    options.onEvent?.("feed_icon_fetch_failed", { feed_id: feedId });
    const fallback = await fallbackResponse(options);
    if (!fallback) {
      return new Response("not found", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return withEdgeCache(
      cache,
      cacheRequest,
      fallback,
      FEED_ICON_FALLBACK_MAX_AGE_SECONDS,
    );
  }

  try {
    await options.store.saveFeedIcon(feedId, icon);
  } catch (error) {
    options.onEvent?.("feed_icon_save_failed", {
      feed_id: feedId,
      error: errorMessage(error),
    });
  }
  return withEdgeCache(
    cache,
    cacheRequest,
    iconResponse(icon, FEED_ICON_MAX_AGE_SECONDS),
    FEED_ICON_MAX_AGE_SECONDS,
  );
}

function iconResponse(
  icon: StoredFeedIcon,
  maxAgeSeconds: number,
): Response {
  return new Response(icon.data, {
    headers: {
      "Content-Type": icon.contentType,
      "Cache-Control": `public, max-age=${maxAgeSeconds}, immutable`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

async function fallbackResponse(
  options: FeedIconRequestOptions,
): Promise<Response | null> {
  let data: ArrayBuffer;
  try {
    data = await options.loadFallback();
  } catch {
    return null;
  }
  return new Response(data, {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": `public, max-age=${FEED_ICON_FALLBACK_MAX_AGE_SECONDS}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

/** Synthetic same-Worker cache key. `.invalid` is reserved by RFC 2606, so
 * it cannot collide with a real host. `v` invalidates stored copies if the
 * response shape ever changes. */
function feedIconCacheRequest(feedId: number): Request {
  return new Request(
    `https://signal-internal.invalid/feed-icons/${feedId}?v=1`,
    { method: "GET" },
  );
}

async function readIconCache(
  cache: FeedIconCache,
  cacheRequest: Request,
): Promise<Response | null> {
  try {
    return (await cache.match(cacheRequest)) ?? null;
  } catch {
    // Cache API is best-effort; a failure is just a miss.
    return null;
  }
}

async function withEdgeCache(
  cache: FeedIconCache | null,
  cacheRequest: Request,
  response: Response,
  expirationTtl: number,
): Promise<Response> {
  if (cache) {
    try {
      await cache.put(cacheRequest, response.clone(), { expirationTtl });
    } catch {
      // Same as above: the next request falls through to D1.
    }
  }
  return response;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
