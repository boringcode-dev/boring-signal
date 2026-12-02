import type {
  DigestRecord,
  FeedItem,
  FeedRecord,
  FeedRefreshState,
  FeedSort,
  ItemStatObservation,
  SourceErrorKind,
  SyncState,
} from "../domain.ts";
import type { MomentumBaselineWindow } from "../momentum.ts";
import { itemKey } from "../personalize/rank.ts";
import type { FeedRepository } from "../ports.ts";

interface SaveSnapshotCall {
  source: string;
  fetchedAtIso: string;
  items: FeedItem[];
  embeddings: Map<string, number[]>;
}

interface ListEmbeddedKeysCall {
  source: string;
  externalIds: string[];
}

interface ClusterUpdate {
  source: string;
  externalId: string;
  clusterId: string;
}

interface ListFeedItemsCall {
  limit: number;
  offset: number;
  source: string;
  sources: string[];
  searchQuery: string;
}

interface SearchItemsByFtsCall {
  query: string;
  limit: number;
  source: string;
  sources: string[];
}

interface ListFeedItemsForRankingCall {
  limit: number;
  source: string;
  sources: string[];
}

/** In-memory FeedRepository for tests — no D1/network. Records
 * saveSnapshot/listEmbeddedKeys calls for assertions and lets tests
 * pre-seed which (source, externalId) pairs already have a stored
 * embedding, so refreshOne's "only embed what's missing" logic can be
 * exercised without a real database. The cluster pool and its stored
 * embeddings are seeded independently for clustering tests. Search tests
 * seed `ftsResults`/`ftsError` (the FTS5 path) and `rankingPool` (the
 * embedding pool), and `likeResults` backs the LIKE fallback. */
export class FakeFeedRepository implements FeedRepository {
  readonly saveSnapshotCalls: SaveSnapshotCall[] = [];
  readonly recordFailureCalls: Array<{
    source: string;
    attemptedAtIso: string;
    message: string;
    errorKind?: SourceErrorKind;
  }> = [];
  readonly listEmbeddedKeysCalls: ListEmbeddedKeysCall[] = [];
  readonly listClusterPoolCalls: number[] = [];
  readonly updateClusterCalls: ClusterUpdate[][] = [];
  readonly statHistoryCalls: Array<{
    source: string;
    externalIds: string[];
    windows: MomentumBaselineWindow[];
  }> = [];
  /** Keyed by `"<source> <externalId>"`. */
  readonly statHistory = new Map<string, ItemStatObservation[]>();
  statHistoryError: Error | null = null;
  readonly listFeedItemsCalls: ListFeedItemsCall[] = [];
  readonly searchItemsByFtsCalls: SearchItemsByFtsCall[] = [];
  readonly listFeedItemsForRankingCalls: ListFeedItemsForRankingCall[] = [];
  /** Rows the simulated FTS5 index returns, already in bm25 order. */
  ftsResults: FeedItem[] = [];
  /** When set, the simulated FTS5 path fails like a missing index would. */
  ftsError: Error | null = null;
  /** Rows the simulated LIKE fallback returns. */
  likeResults: FeedItem[] = [];
  /** The embedding pool the semantic half sees. */
  rankingPool: { items: FeedItem[]; embeddings: Map<string, number[]> } = {
    items: [],
    embeddings: new Map(),
  };
  readonly recordUnchangedSnapshotCalls: Array<{
    source: string;
    fetchedAtIso: string;
  }> = [];
  readonly saveFeedRefreshCalls: Array<{
    feedId: number;
    state: FeedRefreshState;
  }> = [];
  private readonly embeddedKeys: Set<string>;
  private readonly clusterEmbeddings: Map<string, number[]>;
  private feeds: FeedRecord[];

  constructor(
    preEmbedded: { source: string; externalId: string }[] = [],
    private readonly clusterPool: FeedItem[] = [],
    clusterEmbeddings: Map<string, number[]> = new Map(),
    feeds: FeedRecord[] = [],
  ) {
    this.embeddedKeys = new Set(
      preEmbedded.map(({ source, externalId }) => `${source} ${externalId}`),
    );
    this.clusterEmbeddings = clusterEmbeddings;
    this.feeds = [...feeds];
  }

  async recordUnchangedSnapshot(
    source: string,
    fetchedAtIso: string,
  ): Promise<void> {
    this.recordUnchangedSnapshotCalls.push({ source, fetchedAtIso });
  }

  async saveSnapshot(
    source: string,
    fetchedAtIso: string,
    items: FeedItem[],
    embeddings: Map<string, number[]>,
  ): Promise<void> {
    this.saveSnapshotCalls.push({ source, fetchedAtIso, items, embeddings });
  }

  async recordFailure(
    source: string,
    attemptedAtIso: string,
    message: string,
    errorKind?: SourceErrorKind,
  ): Promise<void> {
    this.recordFailureCalls.push({
      source,
      attemptedAtIso,
      message,
      errorKind,
    });
  }

  async listSourceStates(): Promise<Record<string, SyncState>> {
    return {};
  }

  async getCurrentItems(): Promise<FeedItem[]> {
    return [];
  }

  async findItemByUrl(): Promise<FeedItem | null> {
    return null;
  }

  async findItemByKey(): Promise<FeedItem | null> {
    return null;
  }

  async listFeedItems(
    limit = 0,
    offset = 0,
    source = "",
    sources: string[] = [],
    searchQuery = "",
    _sort: FeedSort = "date",
  ): Promise<FeedItem[]> {
    this.listFeedItemsCalls.push({
      limit,
      offset,
      source,
      sources,
      searchQuery,
    });
    return limit > 0
      ? this.likeResults.slice(offset, offset + limit)
      : this.likeResults;
  }

  async searchItemsByFts(
    query: string,
    limit: number,
    source: string,
    sources: string[],
  ): Promise<FeedItem[]> {
    this.searchItemsByFtsCalls.push({ query, limit, source, sources });
    if (this.ftsError) throw this.ftsError;
    return this.ftsResults.slice(0, limit);
  }

  async listItemStatHistory(
    source: string,
    externalIds: string[],
    windows: ReadonlyArray<MomentumBaselineWindow>,
  ): Promise<Map<string, ItemStatObservation[]>> {
    this.statHistoryCalls.push({
      source,
      externalIds: [...externalIds],
      windows: windows.map((window) => ({ ...window })),
    });
    if (this.statHistoryError) throw this.statHistoryError;
    const out = new Map<string, ItemStatObservation[]>();
    for (const externalId of externalIds) {
      const history = this.statHistory.get(`${source} ${externalId}`);
      if (!history) continue;
      const filtered = history.filter((observation) =>
        windows.some(
          (window) =>
            observation.observedAt >= window.startIso &&
            observation.observedAt <= window.endIso,
        ),
      );
      if (filtered.length > 0) out.set(externalId, filtered);
    }
    return out;
  }

  async countTotalItems(): Promise<number> {
    return 0;
  }

  async pruneOldItems(): Promise<number> {
    return 0;
  }

  async listEmbeddedKeys(
    source: string,
    externalIds: string[],
  ): Promise<Set<string>> {
    this.listEmbeddedKeysCalls.push({ source, externalIds });
    const out = new Set<string>();
    for (const externalId of externalIds) {
      if (this.embeddedKeys.has(`${source} ${externalId}`)) {
        out.add(externalId);
      }
    }
    return out;
  }

  async listFeedItemsForRanking(
    limit: number,
    source: string,
    sources: string[],
  ): Promise<{
    items: FeedItem[];
    embeddings: Map<string, number[]>;
  }> {
    this.listFeedItemsForRankingCalls.push({ limit, source, sources });
    return this.rankingPool;
  }

  async listClusterPool(limit: number): Promise<FeedItem[]> {
    this.listClusterPoolCalls.push(limit);
    return this.clusterPool.slice(0, limit);
  }

  async listRelatedCandidatePool(): Promise<{
    items: FeedItem[];
    embeddings: Map<string, number[]>;
  }> {
    return { items: [], embeddings: new Map() };
  }

  async listItemEmbeddings(
    items: ReadonlyArray<Pick<FeedItem, "source" | "externalId">>,
  ): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    for (const item of items) {
      const key = itemKey(item);
      const vector = this.clusterEmbeddings.get(key);
      if (vector) out.set(key, vector);
    }
    return out;
  }

  async updateItemClusters(
    assignments: ReadonlyArray<ClusterUpdate>,
  ): Promise<void> {
    this.updateClusterCalls.push(assignments.map((entry) => ({ ...entry })));
  }

  async saveDigest(): Promise<void> {}

  async getLatestDigest(): Promise<DigestRecord | null> {
    return null;
  }

  async listDigests(): Promise<DigestRecord[]> {
    return [];
  }

  async latestDigestId(): Promise<number> {
    return 0;
  }

  async findItemsByKeys(): Promise<FeedItem[]> {
    return [];
  }

  async listFeeds(): Promise<FeedRecord[]> {
    return [...this.feeds];
  }

  async addFeeds(
    feeds: ReadonlyArray<{ url: string; title: string; siteUrl: string }>,
    cap: number,
  ): Promise<FeedRecord[]> {
    const known = new Set(this.feeds.map((feed) => feed.url));
    const created: FeedRecord[] = [];
    for (const entry of feeds) {
      if (this.feeds.length >= cap) break;
      if (known.has(entry.url)) continue;
      known.add(entry.url);
      const feed: FeedRecord = {
        id: this.feeds.length + 1,
        url: entry.url,
        title: entry.title,
        siteUrl: entry.siteUrl,
        enabled: true,
      };
      this.feeds.push(feed);
      created.push(feed);
    }
    return created;
  }

  async removeFeed(id: number): Promise<boolean> {
    const before = this.feeds.length;
    this.feeds = this.feeds.filter((feed) => feed.id !== id);
    return this.feeds.length !== before;
  }

  async saveFeedRefresh(
    feedId: number,
    state: FeedRefreshState,
  ): Promise<void> {
    this.saveFeedRefreshCalls.push({ feedId, state });
  }
}
