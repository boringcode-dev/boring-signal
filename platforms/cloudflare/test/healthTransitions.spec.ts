import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  RefreshOutcome,
  SourceHealthState,
  SyncState,
} from "../../../core/domain.ts";
import type { Source } from "../../../core/sources/index.ts";
import type { Config } from "../src/config.ts";
import {
  recordSourceHealthTransitions,
  recordUnrecordedRefreshFailures,
  type SourceHealthStateWriter,
} from "../src/healthTransitions.ts";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const sources: Source[] = [
  {
    key: () => "hackernews",
    label: () => "Hacker News",
    homepageUrl: () => "https://news.ycombinator.com/",
    fetch: async () => [],
  },
];

const config: Config = {
  itemsPerSource: 20,
  maxItemsPerSource: 1000,
  userAgent: "signal/0.1",
  clusterPoolSize: 150,
  clusterCosineThreshold: 0.86,
  clusterTokenOverlap: 0.5,
  sourceMaxStalenessMs: { hackernews: 2 * HOUR },
  healthFailureAlertThreshold: 3,
  savedMaxArticleBytes: 128 * 1024,
  savedMaxItems: 200,
  savedMaxBytes: 16 * 1024 * 1024,
};

class FakeHealthWriter implements SourceHealthStateWriter {
  readonly calls: Array<Array<{ source: string; healthState: SourceHealthState }>> =
    [];
  readonly failures: Array<{
    source: string;
    attemptedAtIso: string;
    message: string;
    errorKind?: string;
  }> = [];

  async saveSourceHealthStates(
    states: ReadonlyArray<{ source: string; healthState: SourceHealthState }>,
  ): Promise<void> {
    this.calls.push(states.map((state) => ({ ...state })));
  }

  async recordFailure(
    source: string,
    attemptedAtIso: string,
    message: string,
    errorKind?: string,
  ): Promise<void> {
    this.failures.push({ source, attemptedAtIso, message, errorKind });
  }
}

function at(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function state(overrides: Partial<SyncState> = {}): SyncState {
  return { source: "hackernews", itemCount: 20, ...overrides };
}

async function run(
  beforeStates: Record<string, SyncState>,
  afterStates: Record<string, SyncState>,
): Promise<FakeHealthWriter> {
  const writer = new FakeHealthWriter();
  await recordSourceHealthTransitions({
    sources,
    beforeStates,
    afterStates,
    config,
    nowMs: NOW,
    repo: writer,
  });
  return writer;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("recordSourceHealthTransitions", () => {
  it("logs and persists a state transition once", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const writer = await run(
      { hackernews: state({ healthState: "ok" }) },
      {
        hackernews: state({
          lastAttemptAt: at(5 * MINUTE),
          lastSuccessAt: at(30 * MINUTE),
          lastError: "fetch failed",
          lastErrorKind: "unreachable",
          consecutiveFailures: 1,
        }),
      },
    );

    expect(log).toHaveBeenCalledTimes(1);
    const event = JSON.parse(log.mock.calls[0]![0] as string);
    expect(event).toMatchObject({
      event: "source_health_transition",
      source: "hackernews",
      from: "ok",
      to: "degraded",
      consecutive_failures: 1,
      last_error_kind: "unreachable",
    });
    expect(warn).not.toHaveBeenCalled();
    expect(writer.calls).toEqual([
      [{ source: "hackernews", healthState: "degraded" }],
    ]);
  });

  it("stays silent and write-free while the state is unchanged", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const writer = await run(
      { hackernews: state({ healthState: "ok" }) },
      {
        hackernews: state({
          lastAttemptAt: at(5 * MINUTE),
          lastSuccessAt: at(5 * MINUTE),
        }),
      },
    );

    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(writer.calls).toHaveLength(0);
  });

  it("logs an alert when consecutive failures cross the threshold", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const writer = await run(
      {
        hackernews: state({
          healthState: "degraded",
          consecutiveFailures: 2,
          lastError: "fetch failed",
        }),
      },
      {
        hackernews: state({
          lastAttemptAt: at(5 * MINUTE),
          lastSuccessAt: at(30 * MINUTE),
          lastError: "fetch failed",
          lastErrorKind: "unreachable",
          consecutiveFailures: 3,
        }),
      },
    );

    expect(log).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const event = JSON.parse(warn.mock.calls[0]![0] as string);
    expect(event).toMatchObject({
      event: "source_health_alert",
      source: "hackernews",
      to: "degraded",
      consecutive_failures: 3,
    });
    expect(writer.calls).toHaveLength(0);
  });

  it("persists a recovery without alerting", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const writer = await run(
      {
        hackernews: state({
          healthState: "stalled",
          consecutiveFailures: 5,
          lastError: "fetch failed",
        }),
      },
      {
        hackernews: state({
          lastAttemptAt: at(2 * MINUTE),
          lastSuccessAt: at(2 * MINUTE),
        }),
      },
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(writer.calls).toEqual([[{ source: "hackernews", healthState: "ok" }]]);
  });
});

describe("recordUnrecordedRefreshFailures", () => {
  const attemptedAtIso = new Date(NOW).toISOString();

  function failure(source = "hackernews"): RefreshOutcome {
    return { source, ok: false, itemCount: 0, error: "fetch failed" };
  }

  it("records a fan-out failure that never reached an internal invocation", async () => {
    const writer = new FakeHealthWriter();
    const recorded = await recordUnrecordedRefreshFailures({
      outcomes: [failure()],
      afterStates: { hackernews: state({ lastAttemptAt: at(5 * MINUTE) }) },
      attemptedAtIso,
      repo: writer,
    });

    expect(recorded).toBe(1);
    expect(writer.failures).toEqual([
      {
        source: "hackernews",
        attemptedAtIso,
        message: "fetch failed",
        errorKind: "unreachable",
      },
    ]);
  });

  it("does not double-record a failure the internal invocation already stored", async () => {
    const writer = new FakeHealthWriter();
    const recorded = await recordUnrecordedRefreshFailures({
      outcomes: [failure()],
      afterStates: {
        hackernews: state({
          lastAttemptAt: attemptedAtIso,
          lastError: "fetch failed",
        }),
      },
      attemptedAtIso,
      repo: writer,
    });

    expect(recorded).toBe(0);
    expect(writer.failures).toHaveLength(0);
  });

  it("ignores successful outcomes", async () => {
    const writer = new FakeHealthWriter();
    const recorded = await recordUnrecordedRefreshFailures({
      outcomes: [{ source: "hackernews", ok: true, itemCount: 20 }],
      afterStates: {},
      attemptedAtIso,
      repo: writer,
    });

    expect(recorded).toBe(0);
    expect(writer.failures).toHaveLength(0);
  });
});
