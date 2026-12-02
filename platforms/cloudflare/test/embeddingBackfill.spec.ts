// Embedding backfill for the maintenance Workflow: only rows with no stored
// vector are embedded, a short vector response only writes what it got, and a
// transport failure propagates so the Workflow step can retry it.

import { describe, expect, it, vi } from "vitest";
import type { FeedItem } from "../../../core/domain.ts";
import type { Embedder } from "../../../core/ports.ts";
import { backfillMissingEmbeddings } from "../src/embeddingBackfill.ts";
import type { D1Repository } from "../src/repository.ts";

function item(source: string, externalId: string): FeedItem {
  return {
    source,
    externalId,
    title: `item ${externalId}`,
    url: `https://example.com/${externalId}`,
    sourceRank: 1,
    metadata: {},
  };
}

interface FakeRepo {
  listItemsMissingEmbeddings(limit: number): Promise<FeedItem[]>;
  updateItemEmbeddings: ReturnType<typeof vi.fn>;
}

function repoWith(items: FeedItem[]): FakeRepo {
  return {
    listItemsMissingEmbeddings: async () => items,
    updateItemEmbeddings: vi.fn(async () => {}),
  };
}

function embedderReturning(vectors: number[][]): Embedder {
  return { embed: vi.fn(async () => vectors) };
}

describe("backfillMissingEmbeddings", () => {
  it("does nothing when every row already has an embedding", async () => {
    const repo = repoWith([]);
    const embedder = embedderReturning([]);

    await expect(
      backfillMissingEmbeddings(repo as unknown as D1Repository, embedder),
    ).resolves.toEqual({ attempted: 0, embedded: 0 });
    expect(embedder.embed).not.toHaveBeenCalled();
    expect(repo.updateItemEmbeddings).not.toHaveBeenCalled();
  });

  it("embeds missing rows and writes the vectors back", async () => {
    const repo = repoWith([item("hackernews", "1"), item("github", "o/r")]);
    const embedder = embedderReturning([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);

    await expect(
      backfillMissingEmbeddings(repo as unknown as D1Repository, embedder),
    ).resolves.toEqual({ attempted: 2, embedded: 2 });
    expect(repo.updateItemEmbeddings).toHaveBeenCalledWith([
      { source: "hackernews", externalId: "1", vector: [0.1, 0.2] },
      { source: "github", externalId: "o/r", vector: [0.3, 0.4] },
    ]);
  });

  it("skips rows the embedder returned no vector for", async () => {
    const repo = repoWith([item("hackernews", "1"), item("hackernews", "2")]);
    const embedder = embedderReturning([[0.5], []]);

    await expect(
      backfillMissingEmbeddings(repo as unknown as D1Repository, embedder),
    ).resolves.toEqual({ attempted: 2, embedded: 1 });
    expect(repo.updateItemEmbeddings).toHaveBeenCalledWith([
      { source: "hackernews", externalId: "1", vector: [0.5] },
    ]);
  });

  it("propagates embedder failures so the Workflow step can retry", async () => {
    const repo = repoWith([item("hackernews", "1")]);

    await expect(
      backfillMissingEmbeddings(
        repo as unknown as D1Repository,
        {
          embed: async () => {
            throw new Error("Workers AI unavailable");
          },
        },
      ),
    ).rejects.toThrow("Workers AI unavailable");
    expect(repo.updateItemEmbeddings).not.toHaveBeenCalled();
  });

  it("honors the batch limit passed by the caller", async () => {
    const items = [item("hackernews", "1"), item("hackernews", "2")];
    const list = vi.fn(async () => items);
    const repo = {
      listItemsMissingEmbeddings: list,
      updateItemEmbeddings: vi.fn(async () => {}),
    };
    const embedder = embedderReturning([[1], [2]]);

    await backfillMissingEmbeddings(
      repo as unknown as D1Repository,
      embedder,
      10,
    );
    expect(list).toHaveBeenCalledWith(10);
  });
});
