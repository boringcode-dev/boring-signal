import { describe, expect, it } from "vitest";
import type { SyncState } from "../domain.ts";
import {
  buildSourceHealthReport,
  classifySourceError,
  deriveSourceHealth,
  evaluateSourceHealthEvents,
  parseMaxStalenessOverrides,
} from "../health.ts";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function at(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function state(overrides: Partial<SyncState> = {}): SyncState {
  return { source: "hackernews", itemCount: 20, ...overrides };
}

const hackerNews = { key: "hackernews", label: "Hacker News" };

describe("classifySourceError", () => {
  it("classifies 429s and rate-limit language as rate_limited", () => {
    expect(
      classifySourceError(
        "unexpected status 429: Too Many Requests",
      ),
    ).toBe("rate_limited");
    expect(
      classifySourceError(
        "GitHub is temporarily rate-limiting this source; showing cached items until the next refresh",
      ),
    ).toBe("rate_limited");
    expect(classifySourceError("429")).toBe("rate_limited");
  });

  it("classifies upstream status failures as http_error", () => {
    expect(
      classifySourceError(
        "unexpected status 503: upstream returned an HTML error page",
      ),
    ).toBe("http_error");
    expect(classifySourceError("upstream returned an HTML error page")).toBe(
      "http_error",
    );
    expect(classifySourceError("HTTP error 403")).toBe("http_error");
    expect(classifySourceError("status code 500")).toBe("http_error");
  });

  it("classifies malformed payloads as parse_error", () => {
    expect(
      classifySourceError(
        'Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON',
      ),
    ).toBe("parse_error");
    expect(classifySourceError("unexpected daily papers payload")).toBe(
      "parse_error",
    );
    expect(classifySourceError("source returned zero items")).toBe(
      "parse_error",
    );
  });

  it("classifies transport failures as unreachable", () => {
    expect(classifySourceError("fetch failed")).toBe("unreachable");
    expect(classifySourceError("Network connection lost.")).toBe(
      "unreachable",
    );
    expect(classifySourceError("connect ECONNREFUSED 1.2.3.4:443")).toBe(
      "unreachable",
    );
    expect(classifySourceError("The operation was aborted")).toBe(
      "unreachable",
    );
    expect(classifySourceError("headers timeout error")).toBe("unreachable");
  });

  it("leaves unrecognised internal errors unclassified", () => {
    expect(
      classifySourceError(
        "D1_ERROR: no such column: last_error_kind: SQLITE_ERROR",
      ),
    ).toBeUndefined();
    expect(classifySourceError("")).toBeUndefined();
    expect(classifySourceError(undefined)).toBeUndefined();
  });
});

describe("parseMaxStalenessOverrides", () => {
  it("parses source=hours pairs and ignores malformed entries", () => {
    expect(
      parseMaxStalenessOverrides(
        "hackernews=3, github=2.5,broken,huggingface=0,nope=x,=4",
      ),
    ).toEqual({
      hackernews: 3 * HOUR,
      github: 2.5 * HOUR,
    });
  });

  it("returns an empty map for missing input", () => {
    expect(parseMaxStalenessOverrides(undefined)).toEqual({});
    expect(parseMaxStalenessOverrides("")).toEqual({});
  });
});

describe("deriveSourceHealth", () => {
  it("treats a recent success with no items as quiet but healthy", () => {
    const health = deriveSourceHealth(
      hackerNews,
      state({
        lastAttemptAt: at(5 * MINUTE),
        lastSuccessAt: at(5 * MINUTE),
        itemCount: 0,
      }),
      NOW,
    );
    expect(health.state).toBe("ok");
    expect(health.stale).toBe(false);
    expect(health.ageMs).toBe(5 * MINUTE);
  });

  it("marks a failed attempt after a fresh success as degraded, never ok", () => {
    const health = deriveSourceHealth(
      hackerNews,
      state({
        lastAttemptAt: at(10 * MINUTE),
        lastSuccessAt: at(40 * MINUTE),
        lastError: "unexpected status 503: upstream returned an HTML error page",
        lastErrorKind: "http_error",
        consecutiveFailures: 1,
      }),
      NOW,
    );
    expect(health.state).toBe("degraded");
    expect(health.stale).toBe(false);
    expect(health.latestAttemptFailed).toBe(true);
    expect(health.lastErrorKind).toBe("http_error");
  });

  it("classifies a stored message when the kind column is absent", () => {
    const health = deriveSourceHealth(
      hackerNews,
      state({
        lastAttemptAt: at(10 * MINUTE),
        lastError: "fetch failed",
        consecutiveFailures: 2,
      }),
      NOW,
    );
    expect(health.lastErrorKind).toBe("unreachable");
    expect(health.state).toBe("stalled");
  });

  it("marks a source stalled once the freshness SLO is breached", () => {
    const health = deriveSourceHealth(
      hackerNews,
      state({
        lastAttemptAt: at(10 * MINUTE),
        lastSuccessAt: at(3 * HOUR),
        lastError: "source returned zero items",
        lastErrorKind: "parse_error",
        consecutiveFailures: 3,
      }),
      NOW,
    );
    expect(health.state).toBe("stalled");
    expect(health.stale).toBe(true);
    expect(health.staleByMs).toBe(HOUR);
  });

  it("marks a source that never succeeded as stalled", () => {
    const health = deriveSourceHealth(hackerNews, state(), NOW);
    expect(health.state).toBe("stalled");
    expect(health.ageMs).toBeNull();
    expect(health.stale).toBe(true);
  });

  it("ignores a stored error that predates the last success", () => {
    const health = deriveSourceHealth(
      hackerNews,
      state({
        lastAttemptAt: at(20 * MINUTE),
        lastSuccessAt: at(10 * MINUTE),
        lastError: "fetch failed",
      }),
      NOW,
    );
    expect(health.state).toBe("ok");
    expect(health.latestAttemptFailed).toBe(false);
  });

  it("keeps Hugging Face inside its daily SLO while Hacker News is stale", () => {
    const states = {
      hackernews: state({
        source: "hackernews",
        lastSuccessAt: at(20 * HOUR),
      }),
      huggingface: state({
        source: "huggingface",
        lastSuccessAt: at(20 * HOUR),
      }),
    };
    const report = buildSourceHealthReport(
      [
        hackerNews,
        { key: "huggingface", label: "Hugging Face" },
      ],
      states,
      NOW,
    );
    expect(report.map((entry) => entry.state)).toEqual(["stalled", "ok"]);
  });

  it("honours per-source SLO overrides", () => {
    const health = deriveSourceHealth(
      hackerNews,
      state({ lastSuccessAt: at(3 * HOUR) }),
      NOW,
      { maxStalenessMs: { hackernews: 6 * HOUR } },
    );
    expect(health.state).toBe("ok");
    expect(health.maxStalenessMs).toBe(6 * HOUR);
  });

  it("passes a source's icon path through to the health entry", () => {
    const [entry] = buildSourceHealthReport(
      [
        {
          key: "feed:8",
          label: "Example Blog",
          iconPath: "https://blog.example.com/favicon.ico",
        },
      ],
      {},
      NOW,
    );
    expect(entry!.iconPath).toBe("https://blog.example.com/favicon.ico");
  });
});

describe("evaluateSourceHealthEvents", () => {
  const current = (overrides: Partial<SyncState>) =>
    deriveSourceHealth(hackerNews, state(overrides), NOW);

  it("logs a transition once, then stays quiet while the state is stable", () => {
    const degraded = current({
      lastAttemptAt: at(5 * MINUTE),
      lastSuccessAt: at(30 * MINUTE),
      lastError: "fetch failed",
      consecutiveFailures: 1,
    });
    const first = evaluateSourceHealthEvents(
      { hackernews: state({ healthState: "ok" }) },
      [degraded],
    );
    expect(first.transitions).toHaveLength(1);
    expect(first.transitions[0]).toMatchObject({
      source: "hackernews",
      from: "ok",
      to: "degraded",
    });
    expect(first.alerts).toHaveLength(0);

    const second = evaluateSourceHealthEvents(
      {
        hackernews: state({
          healthState: "degraded",
          consecutiveFailures: 1,
          lastError: "fetch failed",
        }),
      },
      [degraded],
    );
    expect(second.transitions).toHaveLength(0);
    expect(second.alerts).toHaveLength(0);
  });

  it("alerts when consecutive failures cross the threshold even without a state change", () => {
    const failing = current({
      lastAttemptAt: at(5 * MINUTE),
      lastSuccessAt: at(30 * MINUTE),
      lastError: "fetch failed",
      consecutiveFailures: 3,
    });
    const events = evaluateSourceHealthEvents(
      {
        hackernews: state({
          healthState: "degraded",
          consecutiveFailures: 2,
          lastError: "fetch failed",
        }),
      },
      [failing],
    );
    expect(events.transitions).toHaveLength(0);
    expect(events.alerts).toHaveLength(1);
    expect(events.alerts[0]).toMatchObject({
      source: "hackernews",
      to: "degraded",
      consecutiveFailures: 3,
    });
  });

  it("does not alert again once the threshold is already crossed", () => {
    const failing = current({
      lastAttemptAt: at(5 * MINUTE),
      lastSuccessAt: at(30 * MINUTE),
      lastError: "fetch failed",
      consecutiveFailures: 4,
    });
    const events = evaluateSourceHealthEvents(
      {
        hackernews: state({
          healthState: "degraded",
          consecutiveFailures: 3,
          lastError: "fetch failed",
        }),
      },
      [failing],
    );
    expect(events.transitions).toHaveLength(0);
    expect(events.alerts).toHaveLength(0);
  });

  it("treats recovery as a transition, not an alert", () => {
    const healthy = current({
      lastAttemptAt: at(2 * MINUTE),
      lastSuccessAt: at(2 * MINUTE),
    });
    const events = evaluateSourceHealthEvents(
      {
        hackernews: state({
          healthState: "stalled",
          consecutiveFailures: 5,
          lastError: "fetch failed",
        }),
      },
      [healthy],
    );
    expect(events.transitions).toHaveLength(1);
    expect(events.transitions[0]).toMatchObject({ from: "stalled", to: "ok" });
    expect(events.alerts).toHaveLength(0);
  });
});
