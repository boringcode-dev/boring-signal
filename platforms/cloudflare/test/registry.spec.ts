// Registry failure policy: the queue consumer must fail loudly on a feeds
// read error (otherwise valid feed:<id> messages dead-letter as "invalid"),
// while scheduled/HTTP callers log the real error and keep the built-ins.

import { describe, expect, it, vi } from "vitest";
import type { FeedRecord } from "../../../core/domain.ts";
import { loadSourceRegistry } from "../src/registry.ts";

const FEED: FeedRecord = {
  id: 7,
  url: "https://blog.example.com/feed.xml",
  title: "Example Blog",
  siteUrl: "https://blog.example.com/",
  enabled: true,
};

function brokenReader(): { listFeeds(): Promise<FeedRecord[]> } {
  return {
    listFeeds: async () => {
      throw new Error("D1 unavailable");
    },
  };
}

describe("loadSourceRegistry", () => {
  it("strict mode propagates a feeds read failure", async () => {
    await expect(
      loadSourceRegistry(brokenReader(), { mode: "strict" }),
    ).rejects.toThrow("D1 unavailable");
  });

  it("fallback mode reports the real error and keeps the built-ins", async () => {
    const onError = vi.fn();
    const sources = await loadSourceRegistry(brokenReader(), {
      mode: "fallback",
      onError,
    });
    expect(sources.map((source) => source.key())).toEqual([
      "hackernews",
      "github",
      "huggingface",
    ]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0]![0] as Error).message).toBe(
      "D1 unavailable",
    );
  });

  it("includes enabled user feeds on a successful read", async () => {
    const reader = { listFeeds: async () => [FEED] };
    const sources = await loadSourceRegistry(reader, { mode: "strict" });
    expect(sources.map((source) => source.key())).toEqual([
      "hackernews",
      "github",
      "huggingface",
      "feed:7",
    ]);
  });
});
