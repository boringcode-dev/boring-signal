// Embedding backfill for the maintenance Workflow. Ingestion-time embedding
// (core/service.ts's refreshOne) is best-effort, so rows can be stored with
// embedding_json NULL — for example when Workers AI was unavailable during
// their first refresh. This step embeds a bounded batch of those rows on
// every maintenance run so similarity ranking ("For You") eventually covers
// them without re-embedding rows that already have a vector.

import type { Embedder } from "../../../core/ports.ts";
import { textForEmbedding } from "../../../core/service.ts";
import type { D1Repository } from "./repository.ts";

/** Bounds one step's Workers AI call; remaining rows are picked up by the
 * next run. */
export const EMBED_BACKFILL_LIMIT = 100;

export interface EmbeddingBackfillResult {
  attempted: number;
  embedded: number;
}

export async function backfillMissingEmbeddings(
  repo: D1Repository,
  embedder: Embedder,
  limit = EMBED_BACKFILL_LIMIT,
): Promise<EmbeddingBackfillResult> {
  const items = await repo.listItemsMissingEmbeddings(limit);
  if (items.length === 0) return { attempted: 0, embedded: 0 };

  // Throws on transport failure so the Workflow's step retry applies; a
  // partial vector list simply embeds fewer rows this run.
  const vectors = await embedder.embed(items.map(textForEmbedding));

  const entries: { source: string; externalId: string; vector: number[] }[] = [];
  items.forEach((item, index) => {
    const vector = vectors[index];
    if (vector && vector.length > 0) {
      entries.push({
        source: item.source,
        externalId: item.externalId,
        vector,
      });
    }
  });
  if (entries.length > 0) await repo.updateItemEmbeddings(entries);

  return { attempted: items.length, embedded: entries.length };
}
