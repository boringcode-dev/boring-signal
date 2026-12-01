// Port of internal/domain/models.go.
//
// Dates are ISO 8601 strings end-to-end (not Date objects) to mirror the Go
// side, which stores RFC3339Nano strings directly and avoids re-parsing them
// on every read.

export interface FeedItem {
  source: string;
  externalId: string;
  title: string;
  url: string;
  summary?: string;
  author?: string;
  score?: number;
  commentsUrl?: string;
  publishedAt?: string;
  /**
   * First-seen timestamp for the item. The explicit GitHub source view
   * substitutes `last_seen_at` here so re-trending repositories sort by their
   * latest appearance; every other view keeps the first-seen value.
   */
  fetchedAt?: string;
  sourceRank: number;
  metadata: Record<string, unknown>;
  /**
   * Stable cross-source story cluster id, assigned at refresh time and never
   * rewritten once present (see core/personalize/cluster.ts). Absent when
   * the item has no known duplicate.
   */
  clusterId?: string;
  /** Number of stored items sharing this cluster, including this one. */
  clusterSize?: number;
  /**
   * Other cluster members hidden by the All view's collapse. Populated by
   * the repository's read path only; never persisted from this field.
   */
  duplicates?: FeedItem[];
}

export interface SyncState {
  source: string;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  itemCount: number;
}

export interface SourceSnapshot {
  source: string;
  label: string;
  homepageUrl: string;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  itemCount: number;
  items: FeedItem[];
}

export interface RefreshOutcome {
  source: string;
  ok: boolean;
  itemCount: number;
  error?: string;
}

export interface DuplicateView {
  source: string;
  title: string;
  url: string;
  host: string;
  commentsUrl?: string;
}

export interface CardView {
  source: string;
  index: number;
  title: string;
  url: string;
  commentsUrl?: string;
  brief?: string;
  briefPrefix?: string;
  briefSuffix?: string;
  briefDateIso?: string;
  briefDateKind: string;
  host: string;
  /** Other sources the same story appears on, for the card's chips. */
  alsoOn: string[];
  /** Cluster members hidden by the All view's collapse. */
  duplicates: DuplicateView[];
}

export interface ErrorView {
  source: string;
  label: string;
  error: string;
}

/** A digest bullet as stored: prose plus the `itemKey()` citations that
 * back it. Every citation in a stored digest resolved to a stored item when
 * the digest was generated (see core/digest.ts's parseDigestResponse). */
export interface DigestBullet {
  text: string;
  itemKeys: string[];
}

export interface DigestBody {
  headline: string;
  bullets: DigestBullet[];
}

export interface DigestRecord {
  /** Set when read back from storage; absent on records about to be saved. */
  id?: number;
  windowStart: string;
  windowEnd: string;
  sourceScope: string;
  body: DigestBody;
  model: string;
  createdAt: string;
}

/** A digest bullet resolved against currently stored items, ready for the
 * JSON API and the lead card — citations that no longer resolve are gone. */
export interface DigestBulletView {
  text: string;
  items: Array<{ source: string; title: string; url: string }>;
}
