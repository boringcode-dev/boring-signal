// Queue message validation, retry/dead-letter classification, and
// per-message fault isolation. The runtime Queue API is replaced by small
// fakes so these rules run without a Workers runtime.

import { describe, expect, it, vi } from "vitest";
import type { RefreshOutcome, SyncState } from "../../../core/domain.ts";
import type { Source } from "../../../core/sources/index.ts";
import {
  REFRESH_MAX_ATTEMPTS,
  classifyBusyAttempt,
  classifyRefreshResult,
  enqueueSourceRefresh,
  isRunComplete,
  parseRefreshQueueMessage,
  processRefreshBatch,
  type DeadLetterRefreshMessage,
  type QueueMessageLike,
  type RefreshAttempt,
  type RefreshQueueMessage,
} from "../src/refreshQueue.ts";

const SOURCES: Source[] = ["hackernews", "github", "huggingface"].map(
  (key) => ({
    key: () => key,
    label: () => key,
    homepageUrl: () => `https://example.com/${key}`,
    fetch: async () => [],
  }),
);
const SOURCE_KEYS = SOURCES.map((source) => source.key());

class FakeMessage implements QueueMessageLike {
  readonly acks: number[] = [];
  readonly retries: Array<{ delaySeconds?: number }> = [];

  constructor(
    readonly body: unknown,
    readonly attempts = 1,
  ) {}

  ack(): void {
    this.acks.push(this.attempts);
  }

  retry(options?: { delaySeconds?: number }): void {
    this.retries.push(options ?? {});
  }
}

function messageBody(source: string, overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    source,
    runId: 1_800_000_000_000,
    weekly: false,
    ...overrides,
  };
}

function outcome(
  source: string,
  ok: boolean,
  error?: string,
): RefreshOutcome {
  return { source, ok, itemCount: ok ? 5 : 0, ...(error ? { error } : {}) };
}

function attemptMap(
  outcomes: Record<string, RefreshAttempt>,
): (source: Source) => Promise<RefreshAttempt> {
  return async (source) =>
    outcomes[source.key()] ?? {
      status: "refreshed",
      outcome: outcome(source.key(), true),
    };
}

describe("parseRefreshQueueMessage", () => {
  it("accepts a version-1 refresh message", () => {
    expect(parseRefreshQueueMessage(messageBody("github"), SOURCE_KEYS)).toEqual({
      version: 1,
      source: "github",
      runId: 1_800_000_000_000,
      weekly: false,
    });
  });

  it("rejects unknown versions, sources, and malformed bodies", () => {
    expect(
      parseRefreshQueueMessage(messageBody("github", { version: 2 }), SOURCE_KEYS),
    ).toBeNull();
    expect(
      parseRefreshQueueMessage(messageBody("unknown"), SOURCE_KEYS),
    ).toBeNull();
    expect(
      parseRefreshQueueMessage(messageBody("github", { runId: "soon" }), SOURCE_KEYS),
    ).toBeNull();
    expect(
      parseRefreshQueueMessage(messageBody("github", { runId: 0 }), SOURCE_KEYS),
    ).toBeNull();
    expect(
      parseRefreshQueueMessage(messageBody("github", { weekly: "no" }), SOURCE_KEYS),
    ).toBeNull();
    expect(parseRefreshQueueMessage(null, SOURCE_KEYS)).toBeNull();
    expect(parseRefreshQueueMessage([], SOURCE_KEYS)).toBeNull();
  });
});

describe("retry classification", () => {
  it("acknowledges a successful refresh even at the attempt limit", () => {
    expect(classifyRefreshResult({ ok: true }, REFRESH_MAX_ATTEMPTS)).toBe(
      "ack",
    );
  });

  it("retries a failed refresh until the final delivery", () => {
    expect(classifyRefreshResult({ ok: false }, 1)).toBe("retry");
    expect(classifyRefreshResult({ ok: false }, REFRESH_MAX_ATTEMPTS - 1)).toBe(
      "retry",
    );
    expect(classifyRefreshResult({ ok: false }, REFRESH_MAX_ATTEMPTS)).toBe(
      "dead_letter",
    );
  });

  it("dead-letters a busy lock only when the attempt budget is spent", () => {
    expect(classifyBusyAttempt(1)).toBe("retry");
    expect(classifyBusyAttempt(REFRESH_MAX_ATTEMPTS)).toBe("dead_letter");
  });
});

describe("isRunComplete", () => {
  const runId = Date.parse("2026-12-02T16:00:00.000Z");
  const state = (key: string, lastAttemptAt?: string): SyncState => ({
    source: key,
    lastAttemptAt,
    itemCount: 0,
  });

  it("is true when every source attempted after the run started", () => {
    expect(
      isRunComplete(
        {
          hackernews: state("hackernews", "2026-12-02T16:00:05.000Z"),
          github: state("github", "2026-12-02T16:00:10.000Z"),
          huggingface: state("huggingface", "2026-12-02T16:00:20.000Z"),
        },
        SOURCE_KEYS,
        runId,
      ),
    ).toBe(true);
  });

  it("is false while any source has not attempted the run", () => {
    expect(
      isRunComplete(
        {
          hackernews: state("hackernews", "2026-12-02T16:00:05.000Z"),
          github: state("github", "2026-12-02T15:00:00.000Z"),
          huggingface: state("huggingface"),
        },
        SOURCE_KEYS,
        runId,
      ),
    ).toBe(false);
  });
});

describe("processRefreshBatch", () => {
  it("retries only the failed source and acknowledges the others", async () => {
    const messages = SOURCE_KEYS.map(
      (source) => new FakeMessage(messageBody(source)),
    );
    const runRefresh = attemptMap({
      github: {
        status: "refreshed",
        outcome: outcome("github", false, "upstream 503"),
      },
    });
    const deadLetters: DeadLetterRefreshMessage[] = [];

    await processRefreshBatch(
      { messages },
      {
        sources: SOURCES,
        runRefresh,
        sendToDeadLetter: async (entry) => {
          deadLetters.push(entry);
        },
      },
    );

    expect(messages[0]!.acks).toEqual([1]);
    expect(messages[0]!.retries).toEqual([]);
    expect(messages[1]!.acks).toEqual([]);
    expect(messages[1]!.retries).toEqual([{ delaySeconds: 30 }]);
    expect(messages[2]!.acks).toEqual([1]);
    expect(deadLetters).toEqual([]);
  });

  it("dead-letters a source on its final failed attempt", async () => {
    const message = new FakeMessage(messageBody("github"), REFRESH_MAX_ATTEMPTS);
    const deadLetters: DeadLetterRefreshMessage[] = [];

    await processRefreshBatch(
      { messages: [message] },
      {
        sources: SOURCES,
        runRefresh: attemptMap({
          github: {
            status: "refreshed",
            outcome: outcome("github", false, "upstream 503"),
          },
        }),
        sendToDeadLetter: async (entry) => {
          deadLetters.push(entry);
        },
      },
    );

    expect(message.acks).toEqual([REFRESH_MAX_ATTEMPTS]);
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({
      reason: "refresh_failed",
      source: "github",
      attempts: REFRESH_MAX_ATTEMPTS,
      error: "upstream 503",
    });
  });

  it("dead-letters malformed messages without running a refresh", async () => {
    const message = new FakeMessage({ version: 99, source: "github" });
    const runRefresh = vi.fn();
    const deadLetters: DeadLetterRefreshMessage[] = [];

    await processRefreshBatch(
      { messages: [message] },
      {
        sources: SOURCES,
        runRefresh,
        sendToDeadLetter: async (entry) => {
          deadLetters.push(entry);
        },
      },
    );

    expect(runRefresh).not.toHaveBeenCalled();
    expect(message.acks).toEqual([1]);
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({
      reason: "invalid_message",
      source: "github",
    });
  });

  it("retries a busy source instead of failing it", async () => {
    const message = new FakeMessage(messageBody("hackernews"));
    const deadLetters: DeadLetterRefreshMessage[] = [];

    await processRefreshBatch(
      { messages: [message] },
      {
        sources: SOURCES,
        runRefresh: async () => ({ status: "busy" }),
        sendToDeadLetter: async (entry) => {
          deadLetters.push(entry);
        },
      },
    );

    expect(message.acks).toEqual([]);
    expect(message.retries).toEqual([{ delaySeconds: 20 }]);
    expect(deadLetters).toEqual([]);
  });

  it("dead-letters a busy source once the attempt budget is spent", async () => {
    const message = new FakeMessage(
      messageBody("hackernews"),
      REFRESH_MAX_ATTEMPTS,
    );
    const deadLetters: DeadLetterRefreshMessage[] = [];

    await processRefreshBatch(
      { messages: [message] },
      {
        sources: SOURCES,
        runRefresh: async () => ({ status: "busy" }),
        sendToDeadLetter: async (entry) => {
          deadLetters.push(entry);
        },
      },
    );

    expect(message.acks).toEqual([REFRESH_MAX_ATTEMPTS]);
    expect(deadLetters[0]).toMatchObject({ reason: "refresh_busy" });
  });

  it("retries unexpected thrown refreshes and dead-letters the last one", async () => {
    const retried = new FakeMessage(messageBody("hackernews"));
    const deadLettered = new FakeMessage(
      messageBody("hackernews"),
      REFRESH_MAX_ATTEMPTS,
    );
    const deadLetters: DeadLetterRefreshMessage[] = [];

    await processRefreshBatch(
      { messages: [retried, deadLettered] },
      {
        sources: SOURCES,
        runRefresh: async () => {
          throw new Error("D1 unavailable");
        },
        sendToDeadLetter: async (entry) => {
          deadLetters.push(entry);
        },
      },
    );

    expect(retried.retries).toEqual([{ delaySeconds: 30 }]);
    expect(retried.acks).toEqual([]);
    expect(deadLettered.acks).toEqual([REFRESH_MAX_ATTEMPTS]);
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({
      reason: "refresh_failed",
      error: "D1 unavailable",
    });
  });

  it("keeps a message in the retry loop when the dead-letter write fails", async () => {
    const message = new FakeMessage(
      messageBody("github"),
      REFRESH_MAX_ATTEMPTS,
    );

    await processRefreshBatch(
      { messages: [message] },
      {
        sources: SOURCES,
        runRefresh: attemptMap({
          github: {
            status: "refreshed",
            outcome: outcome("github", false, "upstream 503"),
          },
        }),
        sendToDeadLetter: async () => {
          throw new Error("queue unavailable");
        },
      },
    );

    expect(message.acks).toEqual([]);
    expect(message.retries).toEqual([{ delaySeconds: 30 }]);
  });

  it("reports run completion once a message settles", async () => {
    const completed: RefreshQueueMessage[] = [];
    const messages = [new FakeMessage(messageBody("hackernews"))];

    await processRefreshBatch(
      { messages },
      {
        sources: SOURCES,
        runRefresh: attemptMap({}),
        sendToDeadLetter: async () => {},
        onRunComplete: async (message) => {
          completed.push(message);
        },
      },
    );

    expect(completed).toEqual([
      {
        version: 1,
        source: "hackernews",
        runId: 1_800_000_000_000,
        weekly: false,
      },
    ]);
  });

  it("does not report completion while a message will be retried", async () => {
    const completed: RefreshQueueMessage[] = [];

    await processRefreshBatch(
      { messages: [new FakeMessage(messageBody("github"))] },
      {
        sources: SOURCES,
        runRefresh: attemptMap({
          github: {
            status: "refreshed",
            outcome: outcome("github", false, "upstream 503"),
          },
        }),
        sendToDeadLetter: async () => {},
        onRunComplete: async (message) => {
          completed.push(message);
        },
      },
    );

    expect(completed).toEqual([]);
  });
});

describe("isRunComplete with sources that have no state row", () => {
  const runId = Date.parse("2026-12-02T16:00:00.000Z");

  it("does not wait for a feed added after the run was published", () => {
    expect(
      isRunComplete(
        {
          hackernews: {
            source: "hackernews",
            lastAttemptAt: "2026-12-02T16:00:05.000Z",
            itemCount: 0,
          },
        },
        ["hackernews", "feed:9"],
        runId,
      ),
    ).toBe(true);
  });

  it("still waits for a source whose state row exists without an attempt", () => {
    expect(
      isRunComplete(
        { hackernews: { source: "hackernews", itemCount: 0 } },
        ["hackernews"],
        runId,
      ),
    ).toBe(false);
  });
});

describe("enqueueSourceRefresh", () => {
  it("publishes a one-off refresh message for the source", async () => {
    const sent: RefreshQueueMessage[] = [];
    const result = await enqueueSourceRefresh(
      async (message) => {
        sent.push(message);
      },
      "feed:7",
      1234,
    );
    expect(result).toEqual({ ok: true });
    expect(sent).toEqual([
      { version: 1, source: "feed:7", runId: 1234, weekly: false },
    ]);
  });

  it("reports a send failure instead of throwing", async () => {
    const result = await enqueueSourceRefresh(
      async () => {
        throw new Error("queue unavailable");
      },
      "feed:7",
      1234,
    );
    expect(result).toEqual({ ok: false, error: "queue unavailable" });
  });
});
