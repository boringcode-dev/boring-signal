import type {
  DigestRecord,
  FeedItem,
  FeedSort,
  ItemStatObservation,
  SourceErrorKind,
  SyncState,
} from "../domain.ts";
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

/** In-memory FeedRepository for tests — no D1/network. Records
 * saveSnapshot/listEmbeddedKeys calls for assertions and lets tests
 * pre-seed which (source, externalId) pairs already have a stored
 * embedding, so refreshOne's "only embed what's missing" logic can be
 * exercised without a real database. The cluster pool and its stored
 * embeddings are seeded independently for clustering tests. */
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
    sinceIso: string;
  }> = [];
  /** Keyed by `"<source> <externalId>"`. */
  readonly statHistory = new Map<string, ItemStatObservation[]>();
  statHistoryError: Error | null = null;
  private readonly embeddedKeys: Set<string>;
  private readonly clusterEmbeddings: Map<string, number[]>;

  constructor(
    preEmbedded: { source: string; externalId: string }[] = [],
    private readonly clusterPool: FeedItem[] = [],
    clusterEmbeddings: Map<string, number[]> = new Map(),
  ) {
    this.embeddedKeys = new Set(
      preEmbedded.map(({ source, externalId }) => `${source} ${externalId}`),
    );
    this.clusterEmbeddings = clusterEmbeddings;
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
    _limit?: number,
    _offset?: number,
    _source?: string,
    _sources?: string[],
    _searchQuery?: string,
    _sort: FeedSort = "date",
  ): Promise<FeedItem[]> {
    return [];
  }

  async listItemStatHistory(
    source: string,
    externalIds: string[],
    sinceIso: string,
  ): Promise<Map<string, ItemStatObservation[]>> {
    this.statHistoryCalls.push({
      source,
      externalIds: [...externalIds],
      sinceIso,
    });
    if (this.statHistoryError) throw this.statHistoryError;
    const out = new Map<string, ItemStatObservation[]>();
    for (const externalId of externalIds) {
      const history = this.statHistory.get(`${source} ${externalId}`);
      if (history) out.set(externalId, history);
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

  async listFeedItemsForRanking(): Promise<{
    items: FeedItem[];
    embeddings: Map<string, number[]>;
  }> {
    return { items: [], embeddings: new Map() };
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

  async countDigests(): Promise<number> {
    return 0;
  }

  async findItemsByKeys(): Promise<FeedItem[]> {
    return [];
  }
}
