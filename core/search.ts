// Hybrid search ranking for the feed's search box (issue #44). Pure: the
// platform adapter supplies already-fetched candidates from the FTS5 index
// and the embedding pool, so this module only fuses their rankings.
//
// Fusion is reciprocal rank fusion (RRF): each retriever contributes
// weight / (k + rank), which needs no score calibration between bm25 and
// cosine similarity. A faint multiplicative recency boost is applied on
// top, so a just-ingested item can edge out a slightly better-scoring
// stale one without letting freshness override relevance.

import type { FeedItem } from "./domain.ts";
import { itemKey } from "./personalize/rank.ts";

export type SearchMode = "lexical" | "semantic" | "hybrid";

/** Which retriever actually served the response. `lexical` covers both the
 * FTS5 path and the LIKE fallback. */
export type SearchRanking = "hybrid" | "semantic" | "lexical";

export interface SearchRankingWeights {
  lexical: number;
  semantic: number;
  recency: number;
}

export interface SearchFusionOptions extends Partial<SearchRankingWeights> {
  /** Clock for the recency boost; injectable for deterministic tests. */
  nowMs?: number;
}

export const DEFAULT_SEARCH_WEIGHTS: SearchRankingWeights = {
  lexical: 1,
  semantic: 1,
  recency: 0.1,
};

const RRF_K = 60;
// A one-day-old item receives half the recency boost of a brand-new one.
const RECENCY_HALF_LIFE_MS = 24 * 60 * 60 * 1000;

interface RankedKeyList {
  keys: string[];
  weight: number;
}

/** Sums weighted reciprocal ranks into one score per key. */
function fuseRankedKeys(
  lists: ReadonlyArray<RankedKeyList>,
  k = RRF_K,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const { keys, weight } of lists) {
    keys.forEach((key, index) => {
      scores.set(key, (scores.get(key) ?? 0) + weight / (k + index + 1));
    });
  }
  return scores;
}

/**
 * Fuses the lexical and semantic rankings (each as `itemKey()` lists, best
 * first) into one ordering. Keys with no matching candidate are ignored,
 * and candidates that no retriever returned are dropped rather than
 * appended as arbitrary results. Ties fall back to the candidate order the
 * caller supplied, which keeps paging deterministic.
 */
export function fuseSearchResults(
  candidates: readonly FeedItem[],
  lexicalKeys: readonly string[],
  semanticKeys: readonly string[],
  options: SearchFusionOptions = {},
): FeedItem[] {
  const {
    lexical: lexicalWeight = DEFAULT_SEARCH_WEIGHTS.lexical,
    semantic: semanticWeight = DEFAULT_SEARCH_WEIGHTS.semantic,
    recency: recencyWeight = DEFAULT_SEARCH_WEIGHTS.recency,
    nowMs = Date.now(),
  } = options;
  const byKey = new Map<string, FeedItem>();
  const candidateOrder = new Map<string, number>();
  for (const item of candidates) {
    const key = itemKey(item);
    if (byKey.has(key)) continue;
    byKey.set(key, item);
    candidateOrder.set(key, candidateOrder.size);
  }

  const scores = fuseRankedKeys([
    {
      keys: lexicalKeys.filter((key) => byKey.has(key)),
      weight: lexicalWeight,
    },
    {
      keys: semanticKeys.filter((key) => byKey.has(key)),
      weight: semanticWeight,
    },
  ]);

  return [...scores.entries()]
    .map(([key, score]) => ({
      key,
      score:
        score *
        (1 + recencyWeight * recencyFactor(byKey.get(key) as FeedItem, nowMs)),
    }))
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return (
        (candidateOrder.get(left.key) as number) -
        (candidateOrder.get(right.key) as number)
      );
    })
    .map((entry) => byKey.get(entry.key) as FeedItem);
}

/** 1 for an item fetched just now, halving every day of age. Missing or
 * unparsable timestamps get no boost. */
function recencyFactor(item: FeedItem, nowMs: number): number {
  const fetchedAtMs = Date.parse(item.publishedAt ?? item.fetchedAt ?? "");
  if (Number.isNaN(fetchedAtMs)) return 0;
  const ageMs = Math.max(0, nowMs - fetchedAtMs);
  return Math.pow(0.5, ageMs / RECENCY_HALF_LIFE_MS);
}
