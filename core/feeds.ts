// Feed URL policy shared by the RssSource adapter and the cached feed icon
// route. Distinct from core/feed.ts, which serializes this app's own
// published feeds.

import { normalizePreviewUrl } from "./preview.ts";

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
