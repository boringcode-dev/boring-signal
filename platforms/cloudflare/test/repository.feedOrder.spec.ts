// Golden tests for D1Repository.listFeedItems: the SQL ORDER BY + LIMIT +
// OFFSET path must return exactly what the in-memory comparator
// (filterFeedItems + sortFeedItems + paginate) returns for the same rows.
// The real migrations run against Node's built-in SQLite, and the production
// D1Repository is driven through a minimal D1-shaped adapter.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeedItem, FeedSort } from "../../../core/domain.ts";
import { collapseClusterItems } from "../../../core/personalize/cluster.ts";
import {
  fetchedAtForView,
  filterFeedItems,
  paginate,
  sortFeedItems,
} from "../../../core/sources/listInMemory.ts";
import { D1Repository, feedOrderBySql } from "../src/repository.ts";

interface FixtureRow {
  source: string;
  external_id: string;
  title: string;
  url: string;
  summary: string | null;
  author: string | null;
  score: number | null;
  comments_url: string | null;
  published_at: string | null;
  source_rank: number;
  metadata_json: string;
  first_seen_at: string;
  last_seen_at: string;
  cluster_id: string | null;
  cluster_size: number;
}

function fixture(
  overrides: Partial<FixtureRow> &
    Pick<FixtureRow, "source" | "external_id" | "title">,
): FixtureRow {
  return {
    url: `https://example.com/${overrides.external_id}`,
    summary: null,
    author: null,
    score: null,
    comments_url: null,
    published_at: null,
    source_rank: 1,
    metadata_json: "{}",
    first_seen_at: "2026-11-01T00:00:00.000Z",
    last_seen_at: "2026-11-01T00:00:00.000Z",
    cluster_id: null,
    cluster_size: 1,
    ...overrides,
  };
}

const ROWS: FixtureRow[] = [
  fixture({
    source: "hackernews",
    external_id: "hn-100",
    title: "Rust in production",
    url: "https://news.ycombinator.com/item?id=hn-100",
    summary: "systems programming",
    author: "alice",
    score: 120,
    published_at: "2026-11-20T10:00:00.000Z",
    source_rank: 1,
    metadata_json: '{"comments_count":10,"points_velocity":60}',
    first_seen_at: "2026-11-20T11:00:00.000Z",
    last_seen_at: "2026-11-20T11:00:00.000Z",
    cluster_id: "cluster:hackernews:hn-100",
    cluster_size: 2,
  }),
  // Same published_at as hn-100: the first-seen tiebreak decides.
  fixture({
    source: "hackernews",
    external_id: "hn-101",
    title: "Go generics",
    published_at: "2026-11-20T10:00:00.000Z",
    source_rank: 2,
    metadata_json: '{"points_velocity":2}',
    first_seen_at: "2026-11-21T09:00:00.000Z",
    last_seen_at: "2026-11-21T09:00:00.000Z",
  }),
  // NULL published_at: the effective sort time falls back to first_seen_at.
  fixture({
    source: "hackernews",
    external_id: "hn-102",
    title: "Rust async runtimes",
    source_rank: 3,
    first_seen_at: "2026-11-22T08:00:00.000Z",
    last_seen_at: "2026-11-22T08:00:00.000Z",
  }),
  // Full tie with 2601.00004 except for source: the source tiebreak decides.
  fixture({
    source: "hackernews",
    external_id: "hn-103",
    title: "Cross-source tie",
    source_rank: 7,
    first_seen_at: "2026-11-19T07:00:00.000Z",
    last_seen_at: "2026-11-19T07:00:00.000Z",
  }),
  // Old first_seen, newest last_seen: tops the GitHub view, bottoms All.
  fixture({
    source: "github",
    external_id: "gh-100",
    title: "rust-lang/rust",
    url: "https://github.com/rust-lang/rust",
    source_rank: 1,
    metadata_json: '{"star_velocity":120}',
    first_seen_at: "2026-11-10T06:00:00.000Z",
    last_seen_at: "2026-11-28T06:00:00.000Z",
  }),
  fixture({
    source: "github",
    external_id: "gh-101",
    title: "golang/go",
    url: "https://github.com/golang/go",
    source_rank: 2,
    metadata_json: '{"star_velocity":5}',
    first_seen_at: "2026-11-25T06:00:00.000Z",
    last_seen_at: "2026-11-25T06:00:00.000Z",
  }),
  fixture({
    source: "github",
    external_id: "gh-102",
    title: "awesome-go",
    url: "https://github.com/avelino/awesome-go",
    source_rank: 1,
    first_seen_at: "2026-11-24T06:00:00.000Z",
    last_seen_at: "2026-11-27T06:00:00.000Z",
  }),
  // Ties with gh-104 on effective time and last_seen: rank decides.
  fixture({
    source: "github",
    external_id: "gh-103",
    title: "vercel/next.js",
    url: "https://github.com/vercel/next.js",
    published_at: "2026-11-26T06:00:00.000Z",
    source_rank: 4,
    metadata_json: '{"star_velocity":400}',
    first_seen_at: "2026-11-12T06:00:00.000Z",
    last_seen_at: "2026-11-26T06:00:00.000Z",
  }),
  fixture({
    source: "github",
    external_id: "gh-104",
    title: "denoland/deno",
    url: "https://github.com/denoland/deno",
    source_rank: 3,
    first_seen_at: "2026-11-14T06:00:00.000Z",
    last_seen_at: "2026-11-26T06:00:00.000Z",
  }),
  // Same published_at as hn-100/hn-101, later first_seen than both; the
  // same story as hn-100, so the All view hides it behind that survivor.
  fixture({
    source: "huggingface",
    external_id: "2601.00001",
    title: "Rust paper",
    url: "https://huggingface.co/papers/2601.00001",
    summary: "A paper about Rust",
    published_at: "2026-11-20T10:00:00.000Z",
    source_rank: 1,
    first_seen_at: "2026-11-20T12:00:00.000Z",
    last_seen_at: "2026-11-20T12:00:00.000Z",
    cluster_id: "cluster:hackernews:hn-100",
    cluster_size: 2,
  }),
  // Tie with 2601.00003 down to rank: external id decides.
  fixture({
    source: "huggingface",
    external_id: "2601.00002",
    title: "LLM paper two",
    published_at: "2026-11-23T00:00:00.000Z",
    source_rank: 1,
    first_seen_at: "2026-11-23T09:00:00.000Z",
    last_seen_at: "2026-11-23T09:00:00.000Z",
  }),
  fixture({
    source: "huggingface",
    external_id: "2601.00003",
    title: "LLM paper three",
    published_at: "2026-11-23T00:00:00.000Z",
    source_rank: 1,
    first_seen_at: "2026-11-23T09:00:00.000Z",
    last_seen_at: "2026-11-23T09:00:00.000Z",
  }),
  // Full tie with hn-103 except for source: the source tiebreak decides.
  fixture({
    source: "huggingface",
    external_id: "2601.00004",
    title: "Cross-source tie",
    source_rank: 7,
    first_seen_at: "2026-11-19T07:00:00.000Z",
    last_seen_at: "2026-11-19T07:00:00.000Z",
  }),
];

function openMigratedDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  return db;
}

function seed(db: DatabaseSync): void {
  const insert = db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at, cluster_id, cluster_size
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of ROWS) {
    insert.run(
      row.source,
      row.external_id,
      row.title,
      row.url,
      row.summary,
      row.author,
      row.score,
      row.comments_url,
      row.published_at,
      row.source_rank,
      row.metadata_json,
      row.first_seen_at,
      row.last_seen_at,
      row.first_seen_at,
      row.cluster_id,
      row.cluster_size,
    );
  }
  // Raw fixture inserts bypass saveSnapshot; apply the same survivor
  // election production's write paths run.
  db.exec(`
    UPDATE items SET is_primary = 0 WHERE cluster_id IS NOT NULL;
    UPDATE items SET is_primary = 1 WHERE id IN (
      SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY cluster_id
          ORDER BY feed_sort_at DESC, first_seen_at DESC,
            source_rank ASC, source ASC, external_id ASC
        ) AS rn
        FROM items
        WHERE cluster_id IS NOT NULL
      )
      WHERE rn = 1
    );
  `);
}

// D1Repository only needs prepare(...).bind(...).all(...) for these tests.
function asD1(db: DatabaseSync): D1Database {
  const prepare = (sql: string) => {
    const statement = (params: unknown[]) => ({
      bind: (...next: unknown[]) => statement(next),
      all: async () => ({ results: db.prepare(sql).all(...params) }),
    });
    return statement([]);
  };
  return { prepare } as unknown as D1Database;
}

function toFeedItem(row: FixtureRow, viewSource: string): FeedItem {
  return {
    source: row.source,
    externalId: row.external_id,
    title: row.title,
    url: row.url,
    summary: row.summary ?? undefined,
    author: row.author ?? undefined,
    score: row.score ?? undefined,
    commentsUrl: row.comments_url ?? undefined,
    publishedAt: row.published_at ?? undefined,
    fetchedAt: fetchedAtForView(
      row.source,
      row.first_seen_at,
      row.last_seen_at,
      viewSource,
    ),
    sourceRank: row.source_rank,
    metadata: JSON.parse(row.metadata_json),
    clusterId: row.cluster_id ?? undefined,
    clusterSize: row.cluster_size,
  };
}

function inMemoryPage(
  source: string,
  sources: string[],
  searchQuery: string,
  limit: number,
  offset: number,
  sort: FeedSort = "date",
): FeedItem[] {
  const items = ROWS.map((row) => toFeedItem(row, source));
  const ordered = sortFeedItems(
    filterFeedItems(items, source, sources, searchQuery),
    sort,
  );
  // The All view collapses to one card per cluster; explicit views keep
  // every row.
  const shaped = source.trim() === "" ? collapseClusterItems(ordered) : ordered;
  return paginate(shaped, limit, offset);
}

interface FeedQueryCase {
  name: string;
  source: string;
  sources: string[];
  searchQuery: string;
  limit: number;
  offset: number;
  sort?: FeedSort;
}

const CASES: FeedQueryCase[] = [
  {
    name: "unfiltered first page",
    source: "",
    sources: [],
    searchQuery: "",
    limit: 5,
    offset: 0,
  },
  {
    name: "unfiltered middle page",
    source: "",
    sources: [],
    searchQuery: "",
    limit: 5,
    offset: 5,
  },
  {
    name: "unfiltered last page",
    source: "",
    sources: [],
    searchQuery: "",
    limit: 5,
    offset: 10,
  },
  {
    name: "unfiltered offset past the end",
    source: "",
    sources: [],
    searchQuery: "",
    limit: 5,
    offset: 100,
  },
  {
    name: "non-positive limit returns everything after the offset",
    source: "",
    sources: [],
    searchQuery: "",
    limit: 0,
    offset: 2,
  },
  {
    name: "GitHub view keeps its last-seen ordering",
    source: "github",
    sources: [],
    searchQuery: "",
    limit: 10,
    offset: 0,
  },
  {
    name: "GitHub view paginates",
    source: "github",
    sources: [],
    searchQuery: "",
    limit: 2,
    offset: 1,
  },
  {
    name: "single non-GitHub source",
    source: "hackernews",
    sources: [],
    searchQuery: "",
    limit: 10,
    offset: 0,
  },
  {
    name: "enabled-sources subset",
    source: "",
    sources: ["github", "huggingface"],
    searchQuery: "",
    limit: 10,
    offset: 0,
  },
  {
    name: "search term",
    source: "",
    sources: [],
    searchQuery: "rust",
    limit: 10,
    offset: 0,
  },
  {
    name: "multi-term search",
    source: "",
    sources: [],
    searchQuery: "rust production",
    limit: 10,
    offset: 0,
  },
  {
    name: "search within the GitHub view",
    source: "github",
    sources: [],
    searchQuery: "go",
    limit: 10,
    offset: 0,
  },
  {
    name: "momentum across all sources",
    source: "",
    sources: [],
    searchQuery: "",
    limit: 5,
    offset: 0,
    sort: "momentum",
  },
  {
    name: "momentum paginates",
    source: "",
    sources: [],
    searchQuery: "",
    limit: 3,
    offset: 3,
    sort: "momentum",
  },
  {
    name: "momentum within the GitHub view",
    source: "github",
    sources: [],
    searchQuery: "",
    limit: 10,
    offset: 0,
    sort: "momentum",
  },
  {
    name: "momentum honors search",
    source: "",
    sources: [],
    searchQuery: "rust",
    limit: 10,
    offset: 0,
    sort: "momentum",
  },
];

describe("D1Repository.listFeedItems", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    seed(db);
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  for (const testCase of CASES) {
    it(`matches the in-memory comparator: ${testCase.name}`, async () => {
      const actual = await repo.listFeedItems(
        testCase.limit,
        testCase.offset,
        testCase.source,
        testCase.sources,
        testCase.searchQuery,
        testCase.sort,
      );
      expect(actual).toEqual(
        inMemoryPage(
          testCase.source,
          testCase.sources,
          testCase.searchQuery,
          testCase.limit,
          testCase.offset,
          testCase.sort,
        ),
      );
    });
  }

  it("is not page-size dependent: every page concatenates to one full order", async () => {
    const paged: string[] = [];
    for (let offset = 0; offset < ROWS.length; offset += 3) {
      const page = await repo.listFeedItems(3, offset, "", [], "");
      paged.push(...page.map((item) => `${item.source}:${item.externalId}`));
    }
    const whole = await repo.listFeedItems(0, 0, "", [], "");
    expect(paged).toEqual(
      whole.map((item) => `${item.source}:${item.externalId}`),
    );
  });

  it("ranks momentum before unranked items and falls back to date order", async () => {
    const page = await repo.listFeedItems(10, 0, "github", [], "", "momentum");
    expect(page.map((item) => item.externalId)).toEqual([
      "gh-103",
      "gh-100",
      "gh-101",
      "gh-102",
      "gh-104",
    ]);
  });

  it("keeps momentum pagination stable across page sizes", async () => {
    const paged: string[] = [];
    for (let offset = 0; offset < ROWS.length; offset += 3) {
      const page = await repo.listFeedItems(3, offset, "", [], "", "momentum");
      paged.push(...page.map((item) => `${item.source}:${item.externalId}`));
    }
    const whole = await repo.listFeedItems(0, 0, "", [], "", "momentum");
    expect(paged).toEqual(
      whole.map((item) => `${item.source}:${item.externalId}`),
    );
  });

  it("collapses All-view clusters and leaves explicit source views intact", async () => {
    const all = await repo.listFeedItems(20, 0, "", [], "");
    // Both rows share a published date; the later first_seen_at wins the
    // feed-order tie, so the HF row survives and the HN row is hidden.
    const survivor = all.find((item) => item.externalId === "2601.00001");
    expect(survivor?.clusterId).toBe("cluster:hackernews:hn-100");
    expect(survivor?.duplicates?.map((item) => item.externalId)).toEqual([
      "hn-100",
    ]);
    expect(all.some((item) => item.externalId === "hn-100")).toBe(false);

    const huggingface = await repo.listFeedItems(20, 0, "huggingface", [], "");
    expect(huggingface.map((item) => item.externalId)).toContain("2601.00001");
    expect(huggingface.every((item) => item.duplicates === undefined)).toBe(
      true,
    );

    const hackernews = await repo.listFeedItems(20, 0, "hackernews", [], "");
    expect(hackernews.map((item) => item.externalId)).toContain("hn-100");
    expect(hackernews.every((item) => item.duplicates === undefined)).toBe(
      true,
    );
  });
});

describe("feed query plan", () => {
  it("satisfies the unfiltered ORDER BY from idx_items_feed_order", () => {
    const db = openMigratedDb();
    try {
      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT * FROM items ORDER BY ${feedOrderBySql(
            "",
          )} LIMIT ? OFFSET ?`,
        )
        .all()
        .map((row) => String((row as { detail: unknown }).detail))
        .join("\n");
      expect(plan).toContain("idx_items_feed_order");
      expect(plan).not.toContain("TEMP B-TREE");
    } finally {
      db.close();
    }
  });
});
