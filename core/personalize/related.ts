// Pure "related reading" retrieval for the article preview's footer strip.
// Items are embedded once at ingestion time (see core/service.ts's
// refreshOne), so this module only compares stored vectors - the request
// path makes no Workers AI call. Mirrors the split in similarity.ts and
// cluster.ts: core stays I/O-free while the platform adapter loads a
// bounded candidate pool and its embeddings.

import type { FeedItem } from "../domain.ts";
import { itemKey } from "./rank.ts";
import { cosineSimilarity } from "./similarity.ts";

/** How many neighbors the preview strip shows. */
export const DEFAULT_RELATED_LIMIT = 3;

/** How many recently seen items the endpoint loads with their embeddings.
 * Bounded like DEFAULT_CLUSTER_POOL_SIZE: reading embedding_json is
 * rows-read heavy, so the pool stays small and the response is cached. */
export const DEFAULT_RELATED_POOL_SIZE = 150;

/** Minimum cosine similarity a candidate must clear. Embedding cosines are
 * model-dependent and compressed (bge-base-en-v1.5 scores unrelated short
 * texts well above zero), so the floor is deliberately high: a thin or
 * off-topic pool yields no strip rather than arbitrary-looking neighbors. */
export const DEFAULT_RELATED_MIN_SCORE = 0.6;

export interface RelatedCandidate {
  item: FeedItem;
  /** Stored embedding, or null/absent when the item has none. */
  embedding?: number[] | null;
}

export interface RelatedOptions {
  /** Maximum number of neighbors returned. */
  limit?: number;
  /** Minimum cosine similarity, overriding DEFAULT_RELATED_MIN_SCORE. */
  minScore?: number;
}

/**
 * Ranks `candidates` by cosine similarity to `pivotEmbedding` and returns
 * up to `limit` items, excluding the pivot itself, any item sharing its
 * URL, and every member of its cluster. Candidates without a stored vector
 * or below `minScore` are dropped.
 *
 * When the top `limit` picks all come from one source and an eligible
 * candidate from another source exists, the weakest pick is replaced with
 * that candidate, so the strip represents at least two sources whenever
 * the data allows it. The substitute still clears `minScore`, which is what
 * keeps the diversity rule from injecting obviously unrelated results.
 *
 * Degrades to [] rather than throwing when the pivot has no embedding, no
 * candidate clears the threshold, or the pool is empty - callers render no
 * strip at all in that case.
 */
export function relatedItems(
  pivot: FeedItem,
  pivotEmbedding: number[] | null | undefined,
  candidates: readonly RelatedCandidate[],
  options: RelatedOptions = {},
): FeedItem[] {
  const limit = Math.max(
    0,
    Math.trunc(options.limit ?? DEFAULT_RELATED_LIMIT),
  );
  const minScore = options.minScore ?? DEFAULT_RELATED_MIN_SCORE;
  if (limit === 0 || !pivotEmbedding || pivotEmbedding.length === 0) {
    return [];
  }

  const pivotKey = itemKey(pivot);
  const scored: { item: FeedItem; score: number; order: number }[] = [];
  for (const candidate of candidates) {
    const key = itemKey(candidate.item);
    if (key === pivotKey) continue;
    // A different stored row for the same article is still the pivot.
    if (candidate.item.url === pivot.url) continue;
    // Null cluster ids mean "no known duplicate", not a shared cluster.
    if (pivot.clusterId && candidate.item.clusterId === pivot.clusterId) {
      continue;
    }
    const vector = candidate.embedding;
    if (!vector || vector.length === 0) continue;
    const score = cosineSimilarity(pivotEmbedding, vector);
    if (score < minScore) continue;
    scored.push({ item: candidate.item, score, order: scored.length });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.order - b.order;
  });

  const selected = scored.slice(0, limit).map((entry) => entry.item);
  if (limit >= 2 && selected.length === limit) {
    const sources = new Set(selected.map((item) => item.source));
    if (sources.size < 2) {
      const alternative = scored.find(
        (entry) => !sources.has(entry.item.source),
      );
      if (alternative) {
        selected[selected.length - 1] = alternative.item;
      }
    }
  }
  return selected;
}
