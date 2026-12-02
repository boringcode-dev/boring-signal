import { describe, expect, it } from "vitest";
import type { FeedItem } from "../../domain.ts";
import { relatedItems } from "../related.ts";

function item(overrides: Partial<FeedItem>): FeedItem {
  return {
    source: "hackernews",
    externalId: "1",
    title: "title",
    url: "https://example.com",
    sourceRank: 1,
    metadata: {},
    ...overrides,
  };
}

/** A unit vector whose cosine similarity to [1, 0] is exactly `score`. */
function at(score: number): number[] {
  return [score, Math.sqrt(1 - score * score)];
}

const pivot = item({ externalId: "pivot", url: "https://pivot.example" });

function candidate(feedItem: FeedItem, embedding: number[] | null) {
  return { item: feedItem, embedding };
}

describe("relatedItems", () => {
  it("returns the top cosine neighbors in descending score order", () => {
    const a = item({ externalId: "a", url: "https://a.example" });
    const b = item({
      source: "github",
      externalId: "b",
      url: "https://b.example",
    });
    const c = item({
      source: "huggingface",
      externalId: "c",
      url: "https://c.example",
    });
    const d = item({ externalId: "d", url: "https://d.example" });
    const result = relatedItems(pivot, [1, 0], [
      candidate(d, at(0.7)),
      candidate(a, at(0.9)),
      candidate(b, at(0.8)),
      candidate(c, at(0.95)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["c", "a", "b"]);
  });

  it("excludes the pivot item itself even when a stored duplicate row exists", () => {
    const other = item({ externalId: "other", url: "https://other.example" });
    const sameUrl = item({ externalId: "same-url", url: pivot.url });
    const result = relatedItems(pivot, [1, 0], [
      candidate(pivot, [1, 0]),
      candidate(sameUrl, [1, 0]),
      candidate(other, at(0.9)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["other"]);
  });

  it("excludes every member of the pivot's cluster", () => {
    const clusteredPivot = item({
      externalId: "clustered",
      url: "https://clustered.example",
      clusterId: "cluster:hackernews:1",
    });
    const sameCluster = item({
      source: "github",
      externalId: "same-cluster",
      url: "https://same-cluster.example",
      clusterId: "cluster:hackernews:1",
    });
    const unrelated = item({
      externalId: "unrelated",
      url: "https://unrelated.example",
    });
    const result = relatedItems(clusteredPivot, [1, 0], [
      candidate(sameCluster, at(0.99)),
      candidate(unrelated, at(0.7)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["unrelated"]);
  });

  it("does not treat absent cluster ids as a shared cluster", () => {
    const first = item({ externalId: "first", url: "https://first.example" });
    const second = item({ externalId: "second", url: "https://second.example" });
    const result = relatedItems(pivot, [1, 0], [
      candidate(first, at(0.9)),
      candidate(second, at(0.8)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["first", "second"]);
  });

  it("skips candidates that have no stored embedding or an empty vector", () => {
    const embedded = item({
      externalId: "embedded",
      url: "https://embedded.example",
    });
    const missing = item({ externalId: "missing", url: "https://missing.example" });
    const empty = item({ externalId: "empty", url: "https://empty.example" });
    const result = relatedItems(pivot, [1, 0], [
      candidate(missing, null),
      candidate(empty, []),
      candidate(embedded, at(0.9)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["embedded"]);
  });

  it("degrades to an empty list when the pivot has no embedding", () => {
    const other = item({ externalId: "other", url: "https://other.example" });
    expect(relatedItems(pivot, null, [candidate(other, at(0.9))])).toEqual([]);
    expect(relatedItems(pivot, [], [candidate(other, at(0.9))])).toEqual([]);
  });

  it("returns an empty list for an empty pool", () => {
    expect(relatedItems(pivot, [1, 0], [])).toEqual([]);
  });

  it("drops candidates below the relevance threshold", () => {
    const justBelow = item({
      externalId: "just-below",
      url: "https://just-below.example",
    });
    const justAbove = item({
      externalId: "just-above",
      url: "https://just-above.example",
    });
    const result = relatedItems(
      pivot,
      [1, 0],
      [candidate(justBelow, at(0.59)), candidate(justAbove, at(0.61))],
      { minScore: 0.6 },
    );
    expect(result.map((entry) => entry.externalId)).toEqual(["just-above"]);
  });

  it("replaces the weakest pick with another source when the top picks share one", () => {
    const hn1 = item({ externalId: "hn1", url: "https://hn1.example" });
    const hn2 = item({ externalId: "hn2", url: "https://hn2.example" });
    const hn3 = item({ externalId: "hn3", url: "https://hn3.example" });
    const gh = item({
      source: "github",
      externalId: "gh",
      url: "https://gh.example",
    });
    const result = relatedItems(pivot, [1, 0], [
      candidate(hn1, at(0.9)),
      candidate(hn2, at(0.85)),
      candidate(hn3, at(0.8)),
      candidate(gh, at(0.71)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["hn1", "hn2", "gh"]);
  });

  it("keeps a single-source result when no other source clears the threshold", () => {
    const hn1 = item({ externalId: "hn1", url: "https://hn1.example" });
    const hn2 = item({ externalId: "hn2", url: "https://hn2.example" });
    const hn3 = item({ externalId: "hn3", url: "https://hn3.example" });
    const gh = item({
      source: "github",
      externalId: "gh",
      url: "https://gh.example",
    });
    const result = relatedItems(pivot, [1, 0], [
      candidate(hn1, at(0.9)),
      candidate(hn2, at(0.85)),
      candidate(hn3, at(0.8)),
      candidate(gh, at(0.3)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["hn1", "hn2", "hn3"]);
  });

  it("respects the limit and the zero-limit short circuit", () => {
    const a = item({ externalId: "a", url: "https://a.example" });
    const b = item({ externalId: "b", url: "https://b.example" });
    expect(
      relatedItems(pivot, [1, 0], [candidate(a, at(0.9)), candidate(b, at(0.8))], {
        limit: 1,
      }).map((entry) => entry.externalId),
    ).toEqual(["a"]);
    expect(
      relatedItems(pivot, [1, 0], [candidate(a, at(0.9))], { limit: 0 }),
    ).toEqual([]);
  });

  it("breaks score ties by candidate order", () => {
    const first = item({ externalId: "first", url: "https://first.example" });
    const second = item({ externalId: "second", url: "https://second.example" });
    const result = relatedItems(pivot, [1, 0], [
      candidate(second, at(0.8)),
      candidate(first, at(0.8)),
    ]);
    expect(result.map((entry) => entry.externalId)).toEqual(["second", "first"]);
  });
});
