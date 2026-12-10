// Pure cross-source story clustering. Items are embedded once at ingestion
// time (see core/service.ts's refreshOne), so no model call is involved here:
// two stored items are treated as the same story only when BOTH their
// title-token Jaccard overlap and their embedding cosine similarity clear
// their thresholds. Requiring both signals is deliberate - false merges are
// worse than leaving duplicates in the feed, so neither signal is trusted on
// its own.

import type { FeedItem } from "../domain.ts";
import { itemKey } from "./rank.ts";
import { cosineSimilarity } from "./similarity.ts";

export interface ClusterOptions {
  /** Minimum cosine similarity between stored embeddings. */
  cosineThreshold?: number;
  /** Minimum Jaccard overlap between title-token sets. */
  tokenOverlapThreshold?: number;
}

export const DEFAULT_CLUSTER_OPTIONS = {
  cosineThreshold: 0.86,
  tokenOverlapThreshold: 0.5,
} as const;

/** How many recently-seen items each per-source refresh compares against.
 * Bounds the refresh invocation's CPU: the Jaccard pass is cheap, and only
 * pairs that clear it ever reach the (768-dimension) cosine comparison. */
export const DEFAULT_CLUSTER_POOL_SIZE = 150;

export interface ClusterCandidate {
  item: FeedItem;
  /** Stored embedding, or null when the item has none (it can anchor an
   * existing cluster but never forms a new merge). */
  embedding?: number[] | null;
}

export interface ClusterAssignment {
  clusterId: string;
}

// Caps cosine work per item in pathological pools (e.g. hundreds of items
// that all share a title). Candidates are ranked by title overlap before the
// cap, so the closest titles still win.
const MAX_COSINE_COMPARISONS_PER_ITEM = 16;

// Generic English and feed boilerplate ("Show HN: ...", "Ask HN: ...") that
// would otherwise inflate overlap between unrelated titles.
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "ask",
  "at",
  "be",
  "but",
  "by",
  "for",
  "from",
  "has",
  "have",
  "hn",
  "how",
  "in",
  "into",
  "is",
  "it",
  "its",
  "new",
  "of",
  "on",
  "or",
  "our",
  "show",
  "than",
  "that",
  "the",
  "their",
  "this",
  "to",
  "using",
  "via",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "why",
  "with",
  "you",
  "your",
]);

export function titleTokens(title: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "");
  for (const token of normalized.split(/[^a-z0-9]+/)) {
    if (token.length < 2 || STOP_WORDS.has(token)) continue;
    tokens.add(token);
  }
  return tokens;
}

/** Jaccard overlap of two title-token sets (or titles). An empty set never
 * overlaps anything - an all-stopword title cannot merge by title alone. */
export function titleOverlap(
  a: Set<string> | string,
  b: Set<string> | string,
): number {
  const tokensA = typeof a === "string" ? titleTokens(a) : a;
  const tokensB = typeof b === "string" ? titleTokens(b) : b;
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  const [small, large] =
    tokensA.size <= tokensB.size ? [tokensA, tokensB] : [tokensB, tokensA];
  let intersection = 0;
  for (const token of small) {
    if (large.has(token)) intersection += 1;
  }
  return intersection / (tokensA.size + tokensB.size - intersection);
}

/** Stable cluster id derived from a member's item key. Used once when a
 * cluster is first formed (from its earliest-published member) and never
 * rewritten afterwards, so pruning the source item cannot reshuffle history. */
export function clusterIdFor(item: FeedItem): string {
  return `cluster:${item.source}:${item.externalId}`;
}

interface ProcessedEntry {
  key: string;
  item: FeedItem;
  tokens: Set<string>;
  embedding: number[] | null;
  clusterId?: string;
}

function publicationTimeMs(item: FeedItem): number | null {
  const iso = item.publishedAt ?? item.fetchedAt;
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** Earliest published first (undated items last), then a full deterministic
 * tie-break - the cluster id always derives from the first member in this
 * order. */
function compareByPublication(a: FeedItem, b: FeedItem): number {
  const aMs = publicationTimeMs(a);
  const bMs = publicationTimeMs(b);
  if (aMs !== null && bMs !== null) {
    if (aMs !== bMs) return aMs - bMs;
  } else if (aMs !== null) {
    return -1;
  } else if (bMs !== null) {
    return 1;
  }
  if (a.source !== b.source) return a.source < b.source ? -1 : 1;
  if (a.externalId !== b.externalId) {
    return a.externalId < b.externalId ? -1 : 1;
  }
  return 0;
}

function bestMatch(
  tokens: Set<string>,
  embedding: number[] | null,
  processed: ProcessedEntry[],
  blocks: Map<string, number[]>,
  cosineThreshold: number,
  tokenOverlapThreshold: number,
): ProcessedEntry | null {
  if (!embedding || embedding.length === 0) return null;

  const candidateIndices = new Set<number>();
  for (const token of tokens) {
    const bucket = blocks.get(token);
    if (!bucket) continue;
    for (const index of bucket) candidateIndices.add(index);
  }
  if (candidateIndices.size === 0) return null;

  const scored: { entry: ProcessedEntry; overlap: number; index: number }[] =
    [];
  for (const index of candidateIndices) {
    const entry = processed[index];
    if (!entry?.embedding) continue;
    const overlap = titleOverlap(tokens, entry.tokens);
    if (overlap < tokenOverlapThreshold) continue;
    scored.push({ entry, overlap, index });
  }
  scored.sort((a, b) => b.overlap - a.overlap || a.index - b.index);

  let best: ProcessedEntry | null = null;
  let bestCosine = -1;
  for (const candidate of scored.slice(0, MAX_COSINE_COMPARISONS_PER_ITEM)) {
    const cosine = cosineSimilarity(embedding, candidate.entry.embedding!);
    if (cosine < cosineThreshold || cosine <= bestCosine) continue;
    best = candidate.entry;
    bestCosine = cosine;
  }
  return best;
}

/**
 * Assigns cluster ids to `candidates` (the current refresh snapshot plus the
 * recent pool), processing items in earliest-published order so a new
 * cluster's id always derives from its earliest member.
 *
 * Rules, in priority order:
 * - An item that already carries a `clusterId` is an anchor and is never
 *   reassigned - this is what keeps ids stable across refreshes and makes a
 *   repeated backfill idempotent.
 * - An unclustered item joins the best matching earlier item's cluster when
 *   one exists, or forms a new cluster with that earlier item.
 * - Two existing clusters are never merged through a third item; the item
 *   joins one of them and the other keeps its history.
 *
 * Returns assignments for items that gained a cluster id. Anchors and
 * unclustered singletons are absent. Candidates may repeat an item key (the
 * stored pool row and the freshly fetched snapshot row); the later entry's
 * data wins while any stored cluster id is preserved.
 */
export function assignClusters(
  candidates: readonly ClusterCandidate[],
  options: ClusterOptions = {},
): Map<string, ClusterAssignment> {
  const cosineThreshold =
    options.cosineThreshold ?? DEFAULT_CLUSTER_OPTIONS.cosineThreshold;
  const tokenOverlapThreshold =
    options.tokenOverlapThreshold ??
    DEFAULT_CLUSTER_OPTIONS.tokenOverlapThreshold;

  const byKey = new Map<string, ClusterCandidate>();
  for (const candidate of candidates) {
    const key = itemKey(candidate.item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, candidate);
      continue;
    }
    byKey.set(key, {
      item: {
        ...existing.item,
        ...candidate.item,
        clusterId: candidate.item.clusterId ?? existing.item.clusterId,
      },
      embedding: candidate.embedding ?? existing.embedding ?? null,
    });
  }

  const ordered = [...byKey.values()].sort((a, b) =>
    compareByPublication(a.item, b.item),
  );

  const assignments = new Map<string, ClusterAssignment>();
  const processed: ProcessedEntry[] = [];
  const blocks = new Map<string, number[]>();

  for (const candidate of ordered) {
    const key = itemKey(candidate.item);
    const tokens = titleTokens(candidate.item.title);
    const embedding = candidate.embedding ?? null;
    let clusterId = candidate.item.clusterId;

    if (!clusterId) {
      const match = bestMatch(
        tokens,
        embedding,
        processed,
        blocks,
        cosineThreshold,
        tokenOverlapThreshold,
      );
      if (match) {
        clusterId = match.clusterId;
        if (!clusterId) {
          clusterId = clusterIdFor(match.item);
          match.clusterId = clusterId;
          assignments.set(match.key, { clusterId });
        }
        assignments.set(key, { clusterId });
      }
    }

    const index = processed.length;
    processed.push({ key, item: candidate.item, tokens, embedding, clusterId });
    for (const token of tokens) {
      const bucket = blocks.get(token);
      if (bucket) {
        bucket.push(index);
      } else {
        blocks.set(token, [index]);
      }
    }
  }

  return assignments;
}

/**
 * Jaccard-only prefilter over the recent pool: returns the pool items whose
 * titles overlap either a snapshot item or another pool item enough to ever
 * merge. Callers fetch embeddings for this subset (plus the snapshot) rather
 * than the whole pool, which is what keeps the refresh invocation's cosine
 * work and JSON parsing bounded. Because a merge always requires title
 * overlap, dropping non-shortlisted pool items cannot change assignClusters'
 * outcome.
 */
export function shortlistClusterPool(
  snapshot: readonly FeedItem[],
  pool: readonly FeedItem[],
  options: ClusterOptions = {},
): FeedItem[] {
  const threshold =
    options.tokenOverlapThreshold ??
    DEFAULT_CLUSTER_OPTIONS.tokenOverlapThreshold;
  const snapshotTokens = snapshot.map((item) => titleTokens(item.title));
  const poolTokens = pool.map((item) => titleTokens(item.title));
  const chosen = new Set<number>();

  for (const tokens of snapshotTokens) {
    if (tokens.size === 0) continue;
    for (let index = 0; index < poolTokens.length; index++) {
      const poolSet = poolTokens[index]!;
      if (poolSet.size === 0 || chosen.has(index)) continue;
      if (titleOverlap(tokens, poolSet) >= threshold) chosen.add(index);
    }
  }

  // Existing rows are backfilled against each other too; blocking by shared
  // token makes this near-linear for ordinary titles.
  const blocks = new Map<string, number[]>();
  for (let index = 0; index < poolTokens.length; index++) {
    for (const token of poolTokens[index]!) {
      const bucket = blocks.get(token);
      if (bucket) {
        bucket.push(index);
      } else {
        blocks.set(token, [index]);
      }
    }
  }
  for (const bucket of blocks.values()) {
    for (let i = 0; i < bucket.length; i++) {
      const left = bucket[i]!;
      for (let j = i + 1; j < bucket.length; j++) {
        const right = bucket[j]!;
        if (chosen.has(left) && chosen.has(right)) continue;
        if (titleOverlap(poolTokens[left]!, poolTokens[right]!) >= threshold) {
          chosen.add(left);
          chosen.add(right);
        }
      }
    }
  }

  const out: FeedItem[] = [];
  pool.forEach((item, index) => {
    if (chosen.has(index)) out.push(item);
  });
  return out;
}

/**
 * Collapses a sorted feed page to one item per cluster: the first occurrence
 * (the survivor, i.e. the highest-ranked/recent member in the caller's
 * order) carries the remaining members as `duplicates`. Items without a
 * cluster id pass through untouched, and the input order is preserved.
 */
export function collapseClusterItems(items: FeedItem[]): FeedItem[] {
  const groups = new Map<string, FeedItem[]>();
  for (const item of items) {
    if (!item.clusterId) continue;
    const group = groups.get(item.clusterId);
    if (group) {
      group.push(item);
    } else {
      groups.set(item.clusterId, [item]);
    }
  }
  if (groups.size === 0) return items;

  const emitted = new Set<string>();
  const out: FeedItem[] = [];
  for (const item of items) {
    const clusterId = item.clusterId;
    if (!clusterId) {
      out.push(item);
      continue;
    }
    if (emitted.has(clusterId)) continue;
    emitted.add(clusterId);
    const members = groups.get(clusterId) ?? [item];
    const survivor = members[0] ?? item;
    const duplicates = members.slice(1);
    out.push(duplicates.length > 0 ? { ...survivor, duplicates } : item);
  }
  return out;
}
