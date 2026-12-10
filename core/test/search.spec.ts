// Hybrid search (issue #44): RRF fusion with a small recency prior, plus
// the service orchestration that combines FTS5 lexical hits with embedding
// similarity and degrades to the LIKE scan when either path is unavailable.
// The fixture query set is deliberately paraphrased so the LIKE baseline -
// which requires every query term to appear literally - misses, while the
// embedding pool ranks the topically related items.

import { describe, expect, it } from "vitest";
import type { FeedItem } from "../domain.ts";
import { itemKey } from "../personalize/rank.ts";
import { FakeEmbedder } from "../personalize/test/fakeEmbedder.ts";
import { fuseSearchResults } from "../search.ts";
import { searchFeedItems } from "../service.ts";
import { FakeFeedRepository } from "./fakeFeedRepository.ts";

interface Fixture {
  id: string;
  source: string;
  title: string;
  summary: string;
  publishedAt: string;
  /** Topic vector: [distributed systems, rust/async, cooking, history]. */
  vector: number[];
}

const CORPUS: Fixture[] = [
  {
    id: "rust-dist",
    source: "hackernews",
    title: "Building reliable network services",
    summary: "Rust in production with Tokio.",
    publishedAt: "2026-11-25T00:00:00.000Z",
    vector: [1, 1, 0, 0],
  },
  {
    id: "tokio",
    source: "hackernews",
    title: "Tokio: an async runtime for Rust",
    summary: "A runtime for reliable network applications.",
    publishedAt: "2026-11-10T00:00:00.000Z",
    vector: [0.35, 1, 0, 0],
  },
  {
    id: "actix",
    source: "github",
    title: "Actix - an actor framework",
    summary: "Rust web framework built on the actor model.",
    publishedAt: "2026-11-05T00:00:00.000Z",
    vector: [0.1, 0.9, 0, 0],
  },
  {
    id: "consensus",
    source: "huggingface",
    title: "Consensus protocols for geo-replicated clusters",
    summary: "Raft and Paxos at scale.",
    publishedAt: "2026-11-20T00:00:00.000Z",
    vector: [1, 0.1, 0, 0],
  },
  {
    id: "ddia",
    source: "hackernews",
    title: "Designing data-intensive applications",
    summary: "Notes on replication and partitioning.",
    publishedAt: "2026-11-01T00:00:00.000Z",
    vector: [1, 0, 0, 0],
  },
  {
    id: "pasta",
    source: "hackernews",
    title: "Cooking the perfect pasta",
    summary: "A weeknight recipe.",
    publishedAt: "2026-12-01T00:00:00.000Z",
    vector: [0, 0, 1, 0],
  },
  {
    id: "rome",
    source: "hackernews",
    title: "A history of the Roman empire",
    summary: "From republic to empire.",
    publishedAt: "2026-10-01T00:00:00.000Z",
    vector: [0, 0, 0, 1],
  },
  // Lexical-only decoy: matches the literal word "consensus" but is
  // semantically in the humanities cluster, proving fusion must combine
  // both retrievers rather than trusting one order.
  {
    id: "lexonly",
    source: "hackernews",
    title: "Consensus decision-making in engineering teams",
    summary: "How teams reach agreement.",
    publishedAt: "2026-11-02T00:00:00.000Z",
    vector: [0, 0, 0, 1],
  },
];

function feedItem(entry: Fixture): FeedItem {
  return {
    source: entry.source,
    externalId: entry.id,
    title: entry.title,
    summary: entry.summary,
    url: `https://example.com/${entry.id}`,
    publishedAt: entry.publishedAt,
    sourceRank: 1,
    metadata: {},
  };
}

const ITEMS = CORPUS.map(feedItem);
const EMBEDDINGS = new Map(
  CORPUS.map((entry) => [itemKey(feedItem(entry)), entry.vector]),
);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The current SQL LIKE search: every term must appear as a substring. */
function likeRanking(query: string): FeedItem[] {
  const terms = words(query);
  return ITEMS.filter((entry) => {
    const haystacks = [
      entry.title,
      entry.summary ?? "",
      entry.url,
    ].map((value) => value.toLowerCase());
    return terms.every((term) =>
      haystacks.some((haystack) => haystack.includes(term)),
    );
  });
}

/** Approximates the FTS5 index: token-prefix matches, title hits first. */
function ftsRanking(query: string): FeedItem[] {
  const terms = words(query);
  const titleHits = (entry: FeedItem) =>
    terms.filter((term) =>
      words(entry.title).some((token) => token.startsWith(term)),
    ).length;
  return ITEMS.filter((entry) =>
    terms.every((term) =>
      words(
        `${entry.title} ${entry.summary ?? ""} ${entry.url}`,
      ).some((token) => token.startsWith(term)),
    ),
  ).sort((left, right) => titleHits(right) - titleHits(left));
}

interface QueryFixture {
  query: string;
  vector: number[];
  relevant: string[];
  /** Which retrievers contribute candidates for this query. */
  ranking: "hybrid" | "semantic";
}

const QUERIES: QueryFixture[] = [
  {
    query: "rust distributed systems",
    vector: [1, 1, 0, 0],
    relevant: ["rust-dist", "tokio", "actix", "consensus", "ddia"],
    // Paraphrase: the FTS5 index has no literal match, so the semantic
    // retriever is what actually contributes.
    ranking: "semantic",
  },
  {
    query: "async runtime",
    vector: [0, 1, 0, 0],
    relevant: ["tokio", "actix", "rust-dist"],
    ranking: "hybrid",
  },
  {
    query: "consensus",
    vector: [1, 0.1, 0, 0],
    relevant: ["consensus", "ddia"],
    ranking: "hybrid",
  },
];

// Fixed clock for the recency boost so the fixture rankings stay
// deterministic.
const NOW = Date.parse("2026-12-02T00:00:00.000Z");

function recallAt(items: FeedItem[], relevant: string[], k: number): number {
  const top = new Set(items.slice(0, k).map((entry) => entry.externalId));
  const hits = relevant.filter((id) => top.has(id)).length;
  return relevant.length === 0 ? 1 : hits / relevant.length;
}

function seededRepo(fixture: QueryFixture): FakeFeedRepository {
  const repo = new FakeFeedRepository();
  repo.ftsResults = ftsRanking(fixture.query);
  repo.likeResults = likeRanking(fixture.query);
  repo.rankingPool = { items: ITEMS, embeddings: EMBEDDINGS };
  return repo;
}

function queryVectorEmbedder(fixture: QueryFixture): FakeEmbedder {
  return new FakeEmbedder((texts) => texts.map(() => fixture.vector));
}

describe("searchFeedItems fixture query set", () => {
  it("beats the LIKE baseline overall and never does worse per query", async () => {
    let likeTotal = 0;
    let hybridTotal = 0;
    for (const fixture of QUERIES) {
      const repo = seededRepo(fixture);
      const embedder = queryVectorEmbedder(fixture);
      const request = {
        limit: 5,
        offset: 0,
        source: "",
        sources: [],
        query: fixture.query,
      };

      const hybrid = await searchFeedItems(
        repo,
        embedder,
        { ...request, mode: "hybrid" },
        NOW,
      );
      const lexical = await searchFeedItems(
        repo,
        embedder,
        { ...request, mode: "lexical" },
        NOW,
      );

      expect(hybrid.ranking).toBe(fixture.ranking);
      const hybridRecall = recallAt(hybrid.items, fixture.relevant, 5);
      const likeRecall = recallAt(lexical.items, fixture.relevant, 5);
      expect(hybridRecall).toBeGreaterThanOrEqual(likeRecall);
      hybridTotal += hybridRecall;
      likeTotal += likeRecall;
    }

    expect(hybridTotal / QUERIES.length).toBeGreaterThan(
      likeTotal / QUERIES.length + 0.3,
    );
  });

  it("surfaces a relevant item for a paraphrase that LIKE finds nothing for", async () => {
    const fixture = QUERIES[0]!;
    const repo = seededRepo(fixture);
    const embedder = queryVectorEmbedder(fixture);

    expect(likeRanking(fixture.query)).toEqual([]);
    const result = await searchFeedItems(
      repo,
      embedder,
      {
        limit: 5,
        offset: 0,
        source: "",
        sources: [],
        query: fixture.query,
        mode: "hybrid",
      },
      NOW,
    );

    expect(result.items[0]?.externalId).toBe("rust-dist");
    expect(result.ranking).toBe("semantic");
  });

  it("combines both retrievers when a lexical-only hit competes with semantic neighbors", async () => {
    const fixture = QUERIES[2]!;
    const repo = seededRepo(fixture);
    const embedder = queryVectorEmbedder(fixture);

    // The FTS5 index finds the systems paper first and the lexical decoy
    // second; the decoy is semantically unrelated, yet its lexical hit
    // must still outrank a semantic-only neighbor under RRF.
    expect(ftsRanking(fixture.query).map((entry) => entry.externalId)).toEqual(
      ["consensus", "lexonly"],
    );
    const result = await searchFeedItems(
      repo,
      embedder,
      {
        limit: 5,
        offset: 0,
        source: "",
        sources: [],
        query: fixture.query,
        mode: "hybrid",
      },
      NOW,
    );

    expect(result.items.slice(0, 3).map((entry) => entry.externalId)).toEqual([
      "consensus",
      "lexonly",
      "ddia",
    ]);
  });
});

describe("searchFeedItems fallbacks", () => {
  const request = {
    limit: 10,
    offset: 0,
    source: "",
    sources: [],
    query: "consensus",
    mode: "hybrid" as const,
  };

  it("serves the semantic ranking when the FTS index is unavailable", async () => {
    const repo = new FakeFeedRepository();
    repo.ftsError = new Error("no such table: items_fts");
    repo.rankingPool = { items: ITEMS, embeddings: EMBEDDINGS };
    const embedder = new FakeEmbedder((texts) => texts.map(() => [1, 0.1, 0, 0]));

    const result = await searchFeedItems(repo, embedder, request, NOW);

    expect(result.ranking).toBe("semantic");
    expect(result.items[0]?.externalId).toBe("consensus");
    expect(repo.listFeedItemsCalls).toHaveLength(0);
    expect(result.diagnostics.lexical).toBe("unavailable");
    expect(result.diagnostics.semantic).toBe("ok");
    expect(result.diagnostics.failures.map((failure) => failure.kind)).toEqual([
      "fts",
    ]);
  });

  it("serves the lexical ranking when the query cannot be embedded", async () => {
    const repo = new FakeFeedRepository();
    repo.ftsResults = ftsRanking(request.query);
    const embedder = new FakeEmbedder(() => {
      throw new Error("AI unavailable");
    });

    const result = await searchFeedItems(repo, embedder, request, NOW);

    expect(result.ranking).toBe("lexical");
    expect(result.items.map((entry) => entry.externalId)).toEqual([
      "consensus",
      "lexonly",
    ]);
    expect(repo.listFeedItemsCalls).toHaveLength(0);
    expect(result.diagnostics.lexical).toBe("ok");
    expect(result.diagnostics.semantic).toBe("unavailable");
    expect(result.diagnostics.failures.map((failure) => failure.kind)).toEqual([
      "ai",
    ]);
  });

  it("falls back to the LIKE scan when both retrieval paths fail", async () => {
    const repo = new FakeFeedRepository();
    repo.ftsError = new Error("no such table: items_fts");
    repo.likeResults = likeRanking(request.query);
    const embedder = new FakeEmbedder(() => {
      throw new Error("AI unavailable");
    });

    const result = await searchFeedItems(repo, embedder, request, NOW);

    expect(result.ranking).toBe("lexical");
    expect(result.items.map((entry) => entry.externalId)).toEqual([
      "consensus",
      "lexonly",
    ]);
    expect(repo.listFeedItemsCalls).toHaveLength(1);
    expect(repo.listFeedItemsCalls[0]?.searchQuery).toBe(request.query);
    expect(result.diagnostics.lexical).toBe("unavailable");
    expect(result.diagnostics.semantic).toBe("unavailable");
    expect(
      result.diagnostics.failures.map((failure) => failure.kind).sort(),
    ).toEqual(["ai", "fts"]);
  });

  it("falls back to LIKE when FTS matches nothing and the embedder is unavailable", async () => {
    // FTS5 prefix terms miss mid-word matches (e.g. "inyg" in "TinyGo");
    // the LIKE scan is the safety net that keeps partial-word search alive.
    const repo = new FakeFeedRepository();
    repo.ftsResults = [];
    repo.likeResults = [ITEMS[1]!];
    const embedder = new FakeEmbedder(() => {
      throw new Error("AI unavailable");
    });

    const result = await searchFeedItems(
      repo,
      embedder,
      {
        limit: 10,
        offset: 0,
        source: "",
        sources: [],
        query: "inyg",
        mode: "hybrid",
      },
      NOW,
    );

    expect(result.ranking).toBe("lexical");
    expect(result.items.map((entry) => entry.externalId)).toEqual(["tokio"]);
    expect(repo.listFeedItemsCalls).toHaveLength(1);
  });

  it("falls back to LIKE in semantic mode when the query cannot be embedded", async () => {
    const repo = new FakeFeedRepository();
    repo.likeResults = likeRanking(request.query);
    const embedder = new FakeEmbedder(() => {
      throw new Error("AI unavailable");
    });

    const result = await searchFeedItems(
      repo,
      embedder,
      { ...request, mode: "semantic" },
      NOW,
    );

    expect(result.ranking).toBe("lexical");
    expect(repo.listFeedItemsCalls).toHaveLength(1);
    expect(repo.searchItemsByFtsCalls).toHaveLength(0);
    expect(result.diagnostics.lexical).toBe("skipped");
    expect(result.diagnostics.semantic).toBe("unavailable");
  });
});

describe("searchFeedItems degradation reporting", () => {
  const request = {
    limit: 10,
    offset: 0,
    source: "",
    sources: [],
    query: "consensus",
    mode: "hybrid" as const,
  };

  it("serves the lexical ranking instead of failing when the caller skips embedding (rate limited)", async () => {
    const repo = new FakeFeedRepository();
    repo.ftsResults = ftsRanking(request.query);

    const result = await searchFeedItems(repo, null, request, NOW);

    expect(result.ranking).toBe("lexical");
    expect(result.items.map((entry) => entry.externalId)).toEqual([
      "consensus",
      "lexonly",
    ]);
    expect(result.diagnostics.semantic).toBe("skipped");
    expect(repo.listFeedItemsForRankingCalls).toHaveLength(0);
  });

  it("does not embed a query shorter than two characters", async () => {
    const repo = new FakeFeedRepository();
    repo.ftsResults = ftsRanking("consensus");
    const embedder = new FakeEmbedder((texts) =>
      texts.map(() => [1, 0.1, 0, 0]),
    );

    const result = await searchFeedItems(
      repo,
      embedder,
      { ...request, query: "c" },
      NOW,
    );

    expect(embedder.calls).toHaveLength(0);
    expect(result.diagnostics.semantic).toBe("skipped");
    expect(result.ranking).toBe("lexical");
  });

  it("reports an embedding-empty pool as degraded instead of hybrid", async () => {
    const repo = new FakeFeedRepository();
    repo.ftsResults = ftsRanking(request.query);
    // Items exist but none carries a stored vector, so semantic retrieval
    // contributes nothing.
    repo.rankingPool = { items: ITEMS, embeddings: new Map() };
    const embedder = new FakeEmbedder((texts) =>
      texts.map(() => [1, 0.1, 0, 0]),
    );

    const result = await searchFeedItems(repo, embedder, request, NOW);

    expect(result.ranking).toBe("lexical");
    expect(result.diagnostics.semantic).toBe("empty");
    expect(result.diagnostics.failures).toEqual([]);
  });

  it("propagates the active source scope to both retrievers", async () => {
    const repo = seededRepo(QUERIES[2]!);
    const embedder = queryVectorEmbedder(QUERIES[2]!);

    await searchFeedItems(
      repo,
      embedder,
      { ...request, source: "github" },
      NOW,
    );
    expect(repo.searchItemsByFtsCalls[0]?.source).toBe("github");
    expect(repo.listFeedItemsForRankingCalls[0]?.source).toBe("github");

    await searchFeedItems(
      repo,
      embedder,
      { ...request, sources: ["github", "hackernews"] },
      NOW,
    );
    expect(repo.searchItemsByFtsCalls[1]?.sources).toEqual([
      "github",
      "hackernews",
    ]);
    expect(repo.listFeedItemsForRankingCalls[1]?.sources).toEqual([
      "github",
      "hackernews",
    ]);
  });
});

describe("searchFeedItems paging", () => {
  function pagedRepo(): FakeFeedRepository {
    const repo = new FakeFeedRepository();
    repo.ftsResults = ["a", "b", "c"].map((id) =>
      feedItem({
        id,
        source: "hackernews",
        title: `Item ${id}`,
        summary: "",
        publishedAt: "2026-11-01T00:00:00.000Z",
        vector: [],
      }),
    );
    return repo;
  }

  const embedder = new FakeEmbedder(() => {
    throw new Error("AI unavailable");
  });

  it("pages the fused order and reports hasNext", async () => {
    const repo = pagedRepo();
    const first = await searchFeedItems(
      repo,
      embedder,
      {
        limit: 2,
        offset: 0,
        source: "",
        sources: [],
        query: "item",
        mode: "hybrid",
      },
      NOW,
    );
    expect(first.items.map((entry) => entry.externalId)).toEqual(["a", "b"]);
    expect(first.hasNext).toBe(true);

    const second = await searchFeedItems(
      repo,
      embedder,
      {
        limit: 2,
        offset: 2,
        source: "",
        sources: [],
        query: "item",
        mode: "hybrid",
      },
      NOW,
    );
    expect(second.items.map((entry) => entry.externalId)).toEqual(["c"]);
    expect(second.hasNext).toBe(false);
  });

  it("delegates an empty query to the regular feed path", async () => {
    const repo = new FakeFeedRepository();
    repo.likeResults = [ITEMS[0]!];
    const result = await searchFeedItems(
      repo,
      embedder,
      {
        limit: 10,
        offset: 0,
        source: "",
        sources: [],
        query: "",
        mode: "hybrid",
      },
      NOW,
    );
    expect(result.ranking).toBe("lexical");
    expect(result.items).toHaveLength(1);
    expect(repo.searchItemsByFtsCalls).toHaveLength(0);
  });
});

describe("fuseSearchResults", () => {
  const stale = feedItem({
    id: "stale",
    source: "hackernews",
    title: "Stale",
    summary: "",
    publishedAt: "2026-01-01T00:00:00.000Z",
    vector: [],
  });
  const fresh = feedItem({
    id: "fresh",
    source: "hackernews",
    title: "Fresh",
    summary: "",
    publishedAt: "2026-12-01T00:00:00.000Z",
    vector: [],
  });

  it("rewards an item both retrievers agree on over a single-list leader", () => {
    const consensus = feedItem({
      id: "consensus-item",
      source: "hackernews",
      title: "Consensus",
      summary: "",
      publishedAt: "2026-06-01T00:00:00.000Z",
      vector: [],
    });
    const ranked = fuseSearchResults(
      [consensus, stale],
      [itemKey(stale), itemKey(consensus)],
      [itemKey(consensus)],
    );
    // `stale` leads the lexical list, but `consensus` appears in both
    // retrievers and wins.
    expect(ranked[0]?.externalId).toBe("consensus-item");
  });

  it("blends a small recency boost between tied ranks", () => {
    // One retriever each, rank 1 both: equal RRF scores.
    const withoutRecency = fuseSearchResults(
      [stale, fresh],
      [itemKey(stale)],
      [itemKey(fresh)],
      { recency: 0 },
    );
    expect(withoutRecency.map((entry) => entry.externalId)).toEqual([
      "stale",
      "fresh",
    ]);

    const withRecency = fuseSearchResults(
      [stale, fresh],
      [itemKey(stale)],
      [itemKey(fresh)],
      { nowMs: NOW },
    );
    expect(withRecency.map((entry) => entry.externalId)).toEqual([
      "fresh",
      "stale",
    ]);
  });

  it("ignores keys with no candidate item and candidates in no list", () => {
    const ranked = fuseSearchResults(
      [stale, fresh],
      [itemKey(stale), "hackernews ghost"],
      [],
    );
    expect(ranked.map((entry) => entry.externalId)).toEqual(["stale"]);
  });
});
