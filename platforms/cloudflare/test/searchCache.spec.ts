// The /api/items edge-cache key and TTL policy. Kept pure so the rules that
// matter - modes and source scopes never share a cached body, and a degraded
// search never inherits the six-hour items TTL - are tested directly.

import { describe, expect, it } from "vitest";
import {
  ITEMS_CACHE_TTL_SECONDS,
  SEARCH_FALLBACK_CACHE_TTL_SECONDS,
  itemsCacheRequest,
  searchCacheTtl,
  shouldEmbedQuery,
  type ItemsCacheKeyParams,
} from "../src/searchCache.ts";

const BASE: ItemsCacheKeyParams = {
  source: "",
  sources: [],
  query: "rust",
  sort: "date",
  mode: "hybrid",
  limit: 12,
  offset: 0,
  freshness: "2026-12-02T00:00:00.000Z",
};

function keyUrl(overrides: Partial<ItemsCacheKeyParams> = {}): string {
  return itemsCacheRequest({ ...BASE, ...overrides }).url;
}

describe("itemsCacheRequest", () => {
  it("separates the search modes", () => {
    expect(keyUrl({ mode: "lexical" })).not.toBe(keyUrl({ mode: "hybrid" }));
    expect(keyUrl({ mode: "semantic" })).not.toBe(keyUrl({ mode: "hybrid" }));
  });

  it("separates the feed sort", () => {
    expect(keyUrl({ sort: "momentum" })).not.toBe(keyUrl({ sort: "date" }));
  });

  it("separates the active source scope", () => {
    expect(keyUrl({ source: "github" })).not.toBe(keyUrl());
    expect(keyUrl({ sources: ["github", "hackernews"] })).not.toBe(keyUrl());
  });

  it("separates query, paging, and freshness", () => {
    expect(keyUrl({ query: "distributed" })).not.toBe(keyUrl());
    expect(keyUrl({ limit: 20 })).not.toBe(keyUrl());
    expect(keyUrl({ offset: 12 })).not.toBe(keyUrl());
    expect(keyUrl({ freshness: "2026-12-03T00:00:00.000Z" })).not.toBe(
      keyUrl(),
    );
  });
});

describe("searchCacheTtl", () => {
  it("keeps the long items TTL for healthy hybrid and semantic results", () => {
    expect(searchCacheTtl("hybrid", "hybrid", 5)).toBe(
      ITEMS_CACHE_TTL_SECONDS,
    );
    expect(searchCacheTtl("semantic", "semantic", 5)).toBe(
      ITEMS_CACHE_TTL_SECONDS,
    );
  });

  it("short-caches degraded or empty semantic results", () => {
    expect(searchCacheTtl("hybrid", "lexical", 5)).toBe(
      SEARCH_FALLBACK_CACHE_TTL_SECONDS,
    );
    expect(searchCacheTtl("hybrid", "semantic", 5)).toBe(
      SEARCH_FALLBACK_CACHE_TTL_SECONDS,
    );
    expect(searchCacheTtl("semantic", "lexical", 5)).toBe(
      SEARCH_FALLBACK_CACHE_TTL_SECONDS,
    );
    expect(searchCacheTtl("hybrid", "hybrid", 0)).toBe(
      SEARCH_FALLBACK_CACHE_TTL_SECONDS,
    );
  });

  it("leaves lexical requests on the items TTL", () => {
    expect(searchCacheTtl("lexical", "lexical", 0)).toBe(
      ITEMS_CACHE_TTL_SECONDS,
    );
  });
});

describe("shouldEmbedQuery", () => {
  it("requires a semantic mode and at least two characters", () => {
    expect(shouldEmbedQuery("rust", "hybrid")).toBe(true);
    expect(shouldEmbedQuery("rust", "semantic")).toBe(true);
    expect(shouldEmbedQuery("r", "hybrid")).toBe(false);
    expect(shouldEmbedQuery("", "hybrid")).toBe(false);
    expect(shouldEmbedQuery("rust", "lexical")).toBe(false);
  });
});
