import { describe, expect, it } from "vitest";
import type { FeedItem } from "../../domain.ts";
import {
  assignClusters,
  clusterIdFor,
  collapseClusterItems,
  shortlistClusterPool,
  titleOverlap,
  titleTokens,
} from "../cluster.ts";
import { itemKey } from "../rank.ts";

function feedItem(overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    source: "hackernews",
    externalId: "1",
    title: "Attention Is All You Need",
    url: "https://example.com/attention",
    publishedAt: "2026-05-01T00:00:00.000Z",
    sourceRank: 1,
    metadata: {},
    ...overrides,
  };
}

// Two-number vectors keep cosine arithmetic easy to read; cosineSimilarity
// only reads min(a.length, b.length) dimensions.
function vector(first: number, second = 0): number[] {
  return [first, second];
}

const hnAttention = feedItem();
const hfAttention = feedItem({
  source: "huggingface",
  externalId: "1706.03762",
  title: "Attention Is All You Need",
  url: "https://huggingface.co/papers/1706.03762",
  publishedAt: "2026-05-02T00:00:00.000Z",
});
const hnRust = feedItem({
  externalId: "2",
  title: "Rust 1.90 Released",
  url: "https://example.com/rust",
  publishedAt: "2026-05-03T00:00:00.000Z",
});

describe("titleOverlap", () => {
  it("normalizes case and punctuation and ignores stop words", () => {
    expect(
      titleOverlap(
        "The Attention Is All You Need",
        "attention is all you need!",
      ),
    ).toBe(1);
    expect(
      titleOverlap("Attention Is All You Need", "Attention Is All You Need"),
    ).toBe(1);
  });

  it("treats an empty title as no overlap", () => {
    expect(titleOverlap("", "Attention Is All You Need")).toBe(0);
    expect(titleOverlap("the a an", "Attention Is All You Need")).toBe(0);
  });

  it("scores unrelated titles below the merge threshold", () => {
    expect(titleOverlap("Rust 1.90 Released", "Attention Is All You Need")).toBe(
      0,
    );
  });

  it("builds token sets without duplicates", () => {
    const tokens = titleTokens("Attention, attention! Is all you need");
    expect(tokens.has("attention")).toBe(true);
    expect(tokens.size).toBe(new Set(tokens).size);
  });
});

describe("assignClusters", () => {
  it("merges the same story from HN and HF above threshold", () => {
    const assignments = assignClusters([
      { item: hnAttention, embedding: vector(1, 0.1) },
      { item: hfAttention, embedding: vector(0.99, 0.12) },
    ]);

    const hnId = assignments.get(itemKey(hnAttention))?.clusterId;
    const hfId = assignments.get(itemKey(hfAttention))?.clusterId;
    expect(hnId).toBeDefined();
    expect(hfId).toBe(hnId);
    expect(hnId).toBe(clusterIdFor(hnAttention));
  });

  it("does not merge unrelated fixture items", () => {
    const assignments = assignClusters([
      { item: hnAttention, embedding: vector(1, 0.1) },
      { item: hnRust, embedding: vector(0, 1) },
    ]);

    expect(assignments.get(itemKey(hnAttention))).toBeUndefined();
    expect(assignments.get(itemKey(hnRust))).toBeUndefined();
  });

  it("requires both title overlap and embedding similarity", () => {
    const sameTitleOrthogonal = assignClusters([
      { item: hnAttention, embedding: vector(1, 0) },
      { item: hfAttention, embedding: vector(0, 1) },
    ]);
    expect(sameTitleOrthogonal.size).toBe(0);

    const similarEmbeddingDifferentStory = assignClusters([
      { item: hnAttention, embedding: vector(1, 0) },
      {
        item: feedItem({
          source: "huggingface",
          externalId: "999",
          title: "Completely different words entirely",
        }),
        embedding: vector(1, 0),
      },
    ]);
    expect(similarEmbeddingDifferentStory.size).toBe(0);
  });

  it("keeps cluster ids stable across repeated runs and input order", () => {
    const first = assignClusters([
      { item: hnAttention, embedding: vector(1, 0.1) },
      { item: hfAttention, embedding: vector(0.99, 0.12) },
    ]);
    const clusterId = first.get(itemKey(hnAttention))!.clusterId;

    const hnClustered = { ...hnAttention, clusterId };
    const hfClustered = { ...hfAttention, clusterId };
    const second = assignClusters([
      { item: hfClustered, embedding: vector(0.99, 0.12) },
      { item: hnClustered, embedding: vector(1, 0.1) },
    ]);
    // Already-clustered rows are anchors: a rerun never reassigns them.
    expect(second.get(itemKey(hnClustered))).toBeUndefined();
    expect(second.get(itemKey(hfClustered))).toBeUndefined();

    const laterStory = feedItem({
      source: "github",
      externalId: "acme/attention",
      title: "Attention Is All You Need",
      publishedAt: "2026-05-04T00:00:00.000Z",
    });
    const third = assignClusters([
      { item: hnClustered, embedding: vector(1, 0.1) },
      { item: hfClustered, embedding: vector(0.99, 0.12) },
      { item: laterStory, embedding: vector(0.98, 0.1) },
    ]);
    expect(third.get(itemKey(laterStory))?.clusterId).toBe(clusterId);
  });

  it("backfills existing duplicate rows once and keeps their ids stable", () => {
    const first = assignClusters([
      { item: hnAttention, embedding: vector(1, 0.1) },
      { item: hfAttention, embedding: vector(0.99, 0.12) },
    ]);
    const clusterId = first.get(itemKey(hnAttention))!.clusterId;

    const backfilled = assignClusters([
      {
        item: { ...hnAttention, clusterId },
        embedding: vector(1, 0.1),
      },
      {
        item: { ...hfAttention, clusterId },
        embedding: vector(0.99, 0.12),
      },
    ]);
    expect(backfilled.size).toBe(0);
  });

  it("never merges two existing clusters through a third item", () => {
    const clusterX = "cluster:x";
    const clusterY = "cluster:y";
    const itemA = { ...hnAttention, clusterId: clusterX };
    const itemB = { ...hfAttention, clusterId: clusterY };
    const itemC = feedItem({
      source: "github",
      externalId: "acme/attention",
      title: "Attention Is All You Need",
      publishedAt: "2026-05-05T00:00:00.000Z",
    });

    const assignments = assignClusters([
      { item: itemA, embedding: vector(1, 0.1) },
      { item: itemB, embedding: vector(0.99, 0.12) },
      { item: itemC, embedding: vector(0.98, 0.11) },
    ]);

    expect(assignments.get(itemKey(itemA))).toBeUndefined();
    expect(assignments.get(itemKey(itemB))).toBeUndefined();
    const joinedId = assignments.get(itemKey(itemC))?.clusterId;
    expect([clusterX, clusterY]).toContain(joinedId);
  });

  it("picks the earliest-published member for the cluster id", () => {
    const laterPublishedFirst = feedItem({
      source: "github",
      externalId: "acme/attention",
      title: "Attention Is All You Need",
      publishedAt: "2026-06-01T00:00:00.000Z",
    });
    const earlierPublished = feedItem({
      source: "huggingface",
      externalId: "1706.03762",
      title: "Attention Is All You Need",
      publishedAt: "2026-04-01T00:00:00.000Z",
    });

    const assignments = assignClusters([
      { item: laterPublishedFirst, embedding: vector(1, 0) },
      { item: earlierPublished, embedding: vector(1, 0) },
    ]);
    expect(assignments.get(itemKey(laterPublishedFirst))?.clusterId).toBe(
      clusterIdFor(earlierPublished),
    );
  });
});

describe("shortlistClusterPool", () => {
  it("keeps only pool items that can reach the title-overlap threshold", () => {
    const snapshot = [
      feedItem({
        externalId: "snap",
        title: "Attention Is All You Need",
        publishedAt: "2026-05-05T00:00:00.000Z",
      }),
    ];
    const overlapping = feedItem({
      source: "huggingface",
      externalId: "hf",
      title: "Attention Is All You Need",
    });
    const poolPairA = feedItem({
      source: "github",
      externalId: "a",
      title: "Rust 1.90 Released",
    });
    const poolPairB = feedItem({
      source: "hackernews",
      externalId: "b",
      title: "Rust 1.90 released notes",
    });
    const unrelated = feedItem({
      source: "huggingface",
      externalId: "x",
      title: "Scaling diffusion models",
    });

    const shortlisted = shortlistClusterPool(snapshot, [
      overlapping,
      poolPairA,
      poolPairB,
      unrelated,
    ]);

    expect(shortlisted.map((item) => item.externalId).sort()).toEqual([
      "a",
      "b",
      "hf",
    ]);
  });
});

describe("collapseClusterItems", () => {
  it("keeps one survivor per cluster and attaches the hidden members", () => {
    const clusterId = "cluster:hackernews:1";
    const survivor = { ...hnAttention, clusterId };
    const duplicate = { ...hfAttention, clusterId };
    const unrelated = { ...hnRust, clusterId: "cluster:hackernews:2" };

    const collapsed = collapseClusterItems([survivor, duplicate, unrelated]);

    expect(collapsed).toHaveLength(2);
    expect(collapsed[0]!.url).toBe(hnAttention.url);
    expect(collapsed[0]!.duplicates).toEqual([duplicate]);
    expect(collapsed[1]!.url).toBe(hnRust.url);
    expect(collapsed[1]!.duplicates).toBeUndefined();
  });

  it("leaves unclustered items untouched and preserves order", () => {
    const items = [hnAttention, hnRust];
    expect(collapseClusterItems(items)).toEqual(items);
  });
});
