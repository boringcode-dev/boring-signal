// refreshSourceGuarded's feed-row persistence glue: validators, title/site
// URL, and last_error must land on the feeds row for every outcome,
// including a thrown refreshOne (an infrastructure fault) before the error
// is rethrown for the queue to retry.

import { describe, expect, it } from "vitest";
import type { FeedRecord, SourceErrorKind } from "../../../core/domain.ts";
import { FakeEmbedder } from "../../../core/personalize/test/fakeEmbedder.ts";
import { RssSource } from "../../../core/sources/rss.ts";
import { FakeFeedRepository } from "../../../core/test/fakeFeedRepository.ts";
import { RSS2_FIXTURE } from "../../../core/test/fixtures/feeds.ts";
import { refreshSourceGuarded } from "../src/refreshRunner.ts";
import type { D1Repository } from "../src/repository.ts";

const FEED: FeedRecord = {
  id: 7,
  url: "https://blog.example.com/feed.xml",
  title: "Stored title",
  siteUrl: "",
  enabled: true,
};

class RunnerRepository extends FakeFeedRepository {
  lockBusy = false;
  recordFailureThrows = false;
  acquireCalls = 0;
  releaseCalls = 0;

  async acquireRefreshLock(): Promise<string | null> {
    this.acquireCalls += 1;
    return this.lockBusy ? null : "token";
  }

  async releaseRefreshLock(): Promise<void> {
    this.releaseCalls += 1;
  }

  override async recordFailure(
    source: string,
    attemptedAtIso: string,
    message: string,
    errorKind?: SourceErrorKind,
  ): Promise<void> {
    if (this.recordFailureThrows) throw new Error("D1 write failed");
    return super.recordFailure(source, attemptedAtIso, message, errorKind);
  }
}

function runnerRepo(): { repo: RunnerRepository; d1: D1Repository } {
  const repo = new RunnerRepository();
  return { repo, d1: repo as unknown as D1Repository };
}

function rssSource(respond: () => Response): RssSource {
  const fetchImpl = (async () => respond()) as typeof fetch;
  return new RssSource(FEED, { fetchImpl });
}

const embedder = new FakeEmbedder((texts) => texts.map(() => [1, 0]));

describe("refreshSourceGuarded feed state", () => {
  it("persists ETag, Last-Modified, title, and site URL on success", async () => {
    const { repo, d1 } = runnerRepo();
    const source = rssSource(
      () =>
        new Response(RSS2_FIXTURE, {
          status: 200,
          headers: {
            etag: '"v2"',
            "last-modified": "Tue, 03 Jun 2025 13:00:00 GMT",
          },
        }),
    );

    const attempt = await refreshSourceGuarded(source, d1, embedder);

    expect(attempt.status).toBe("refreshed");
    expect(repo.saveFeedRefreshCalls).toHaveLength(1);
    expect(repo.saveFeedRefreshCalls[0]!.feedId).toBe(7);
    expect(repo.saveFeedRefreshCalls[0]!.state).toMatchObject({
      ok: true,
      etag: '"v2"',
      lastModified: "Tue, 03 Jun 2025 13:00:00 GMT",
      title: "Example Engineering Blog",
      siteUrl: "https://blog.example.com/",
    });
    expect(repo.releaseCalls).toBe(1);
  });

  it("keeps validators from the row when a 304 answers", async () => {
    const { repo, d1 } = runnerRepo();
    const source = new RssSource(
      { ...FEED, etag: '"same"', lastModified: "Tue, 03 Jun 2025 12:00:00 GMT" },
      { fetchImpl: (async () => new Response(null, { status: 304 })) as typeof fetch },
    );

    const attempt = await refreshSourceGuarded(source, d1, embedder);

    expect(attempt).toMatchObject({
      status: "refreshed",
      outcome: { ok: true, notModified: true },
    });
    const state = repo.saveFeedRefreshCalls[0]!.state;
    expect(state.ok).toBe(true);
    expect(state.etag).toBe('"same"');
    expect(state.lastModified).toBe("Tue, 03 Jun 2025 12:00:00 GMT");
  });

  it("persists a fetch failure's error", async () => {
    const { repo, d1 } = runnerRepo();
    const source = rssSource(
      () => new Response("gone", { status: 500 }),
    );

    const attempt = await refreshSourceGuarded(source, d1, embedder);

    expect(attempt).toMatchObject({
      status: "refreshed",
      outcome: { ok: false },
    });
    const state = repo.saveFeedRefreshCalls[0]!.state;
    expect(state.ok).toBe(false);
    expect(state.error).toMatch(/unexpected status 500/);
  });

  it("records the failure before rethrowing when refreshOne throws", async () => {
    const { repo, d1 } = runnerRepo();
    repo.recordFailureThrows = true;
    const source = rssSource(
      () => new Response("", { status: 503 }),
    );

    await expect(refreshSourceGuarded(source, d1, embedder)).rejects.toThrow(
      "D1 write failed",
    );

    expect(repo.saveFeedRefreshCalls).toHaveLength(1);
    const state = repo.saveFeedRefreshCalls[0]!.state;
    expect(state.ok).toBe(false);
    expect(state.error).toBe("D1 write failed");
    expect(repo.releaseCalls).toBe(1);
  });

  it("does not run or persist when the refresh lock is held", async () => {
    const { repo, d1 } = runnerRepo();
    repo.lockBusy = true;
    const source = rssSource(() => new Response(RSS2_FIXTURE, { status: 200 }));

    await expect(
      refreshSourceGuarded(source, d1, embedder),
    ).resolves.toEqual({ status: "busy" });
    expect(repo.saveFeedRefreshCalls).toHaveLength(0);
    expect(repo.releaseCalls).toBe(0);
  });
});
