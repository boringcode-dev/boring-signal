// Cache contract for GET /api/items. Kept out of the Worker entrypoint so
// the key and TTL rules are testable without the `cloudflare:workers`
// imports the entrypoint pulls in transitively.

import type { FeedSort } from "../../../core/domain.ts";
import type { SearchMode, SearchRanking } from "../../../core/search.ts";

/** Backstop only - the key already changes whenever the underlying source
 * data refreshes; this just bounds staleness if a source stops refreshing. */
export const ITEMS_CACHE_TTL_SECONDS = 21600;

/** A degraded or empty semantic result is retried soon, so the retriever
 * path (and a pending embedding backfill) gets another chance rather than
 * staying pinned for the items TTL. */
export const SEARCH_FALLBACK_CACHE_TTL_SECONDS = 300;

export interface ItemsCacheKeyParams {
  source: string;
  sources: string[];
  query: string;
  sort: FeedSort;
  mode: SearchMode;
  limit: number;
  offset: number;
  freshness: string;
}

/**
 * Synthetic GET request used purely as a Cache API key - never fetched.
 * `.invalid` is reserved by RFC 2606 for exactly this kind of placeholder
 * use, so it's guaranteed not to collide with a real host. The query, active
 * source scope, feed sort, search mode, paging, and source-data freshness
 * are all part of the key; v5 combines the momentum sort parameter (v4 on
 * main) and the search mode (v4 on the hybrid-search branch) into one key
 * format.
 */
export function itemsCacheRequest(params: ItemsCacheKeyParams): Request {
  const raw = `items:v5:${params.source} ${params.sources.join(",")} ${params.query} ${params.sort} ${params.mode} ${params.limit} ${params.offset} ${params.freshness}`;
  const url = `https://signal-internal.invalid/items-cache?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}

/**
 * A semantic/hybrid request that served a different ranking lost a
 * retriever, and an empty result may be waiting on the embedding backfill,
 * which does not advance `last_success_at` - both retry sooner than a
 * healthy result. Unrequested modes (`lexical`) keep the items TTL.
 */
export function searchCacheTtl(
  mode: SearchMode,
  ranking: SearchRanking,
  resultCount: number,
): number {
  const degraded =
    mode !== "lexical" && (ranking !== mode || resultCount === 0);
  return degraded ? SEARCH_FALLBACK_CACHE_TTL_SECONDS : ITEMS_CACHE_TTL_SECONDS;
}

/**
 * True when a request would spend an embedding call: a semantic mode with a
 * query long enough to embed. handleItemsApi checks this only after a cache
 * miss, so cache hits never consume the search rate-limit bucket; a denied
 * bucket simply passes no embedder and the search degrades to lexical.
 */
export function shouldEmbedQuery(query: string, mode: SearchMode): boolean {
  return mode !== "lexical" && query !== "" && query.length >= 2;
}
