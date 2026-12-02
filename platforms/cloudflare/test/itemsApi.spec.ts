// GET /api/items search behaviour at the Worker boundary: the Cache API
// short-circuits before any rate-limit or embedding work, an exhausted
// search bucket degrades to the lexical path (200, never 429), and a
// degraded search logs one structured event with its failure kind.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import type { Env } from "../src/env.d.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

const REQUEST_URL =
  "https://signal.test/api/items?q=tinygo&mode=hybrid&limit=5";

function makeEnv(db: ReturnType<typeof openMigratedDb>, overrides = {}): Env {
  return {
    DB: asD1(db),
    AI: {
      run: async () => {
        throw new Error("AI unavailable");
      },
    },
    SEARCH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    ...overrides,
  } as unknown as Env;
}

function stubCache(hit: Response | null): {
  match: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
} {
  const match = vi.fn(async () => hit);
  const put = vi.fn(async () => {});
  vi.stubGlobal("caches", { default: { match, put } });
  return { match, put };
}

function seed(db: ReturnType<typeof openMigratedDb>): void {
  db.prepare(
    `INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, '{}', ?, ?, ?)`,
  ).run(
    "hackernews",
    "hn-tinygo",
    "TinyGo 0.45.0",
    "https://example.com/tinygo",
    "Go for microcontrollers",
    "2026-11-30T00:00:00.000Z",
    1,
    "2026-11-30T00:00:00.000Z",
    "2026-11-30T00:00:00.000Z",
    "2026-11-30T00:00:00.000Z",
  );
}

function searchEvents(warn: ReturnType<typeof vi.spyOn>): Array<
  Record<string, unknown>
> {
  return warn.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((line: string) => line.startsWith("{"))
    .map((line: string) => JSON.parse(line) as Record<string, unknown>);
}

describe("GET /api/items search", () => {
  let db: ReturnType<typeof openMigratedDb>;

  beforeEach(() => {
    db = openMigratedDb();
    seed(db);
  });

  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("serves a cache hit without consuming the search rate limiter", async () => {
    const cached = new Response(
      JSON.stringify({ cached: true, mode: "hybrid" }),
      {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=300",
        },
      },
    );
    const { match, put } = stubCache(cached);
    const limiter = { limit: vi.fn(async () => ({ success: true })) };

    const response = await worker.fetch(
      new Request(REQUEST_URL),
      makeEnv(db, { SEARCH_RATE_LIMITER: limiter }),
      ctx,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cached: true, mode: "hybrid" });
    expect(match).toHaveBeenCalledTimes(1);
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("degrades to the lexical ranking instead of returning 429 when the bucket is empty", async () => {
    stubCache(null);
    const aiRun = vi.fn(async () => {
      throw new Error("must not embed");
    });
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await worker.fetch(
      new Request(REQUEST_URL),
      makeEnv(db, {
        AI: { run: aiRun },
        SEARCH_RATE_LIMITER: limiter,
      }),
      ctx,
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.mode).toBe("hybrid");
    expect(body.ranking).toBe("lexical");
    expect(body).not.toHaveProperty("diagnostics");
    expect(limiter.limit).toHaveBeenCalledTimes(1);
    expect(aiRun).not.toHaveBeenCalled();
    expect(searchEvents(warn).map((event) => event.event)).toContain(
      "search_rate_limited",
    );
  });

  it("does not treat a plain feed carrying a search mode as degraded", async () => {
    const { put } = stubCache(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await worker.fetch(
      new Request("https://signal.test/api/items?mode=hybrid&limit=5"),
      makeEnv(db),
      ctx,
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.query).toBe("");
    expect(body.ranking).toBe("lexical");
    const cached = put.mock.calls[0]?.[1] as Response;
    expect(cached.headers.get("Cache-Control")).toBe("public, max-age=21600");
    expect(searchEvents(warn).map((event) => event.event)).not.toContain(
      "search_degraded",
    );
  });

  it("logs the AI failure and serves lexical when the embedder throws", async () => {
    stubCache(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await worker.fetch(
      new Request(REQUEST_URL),
      makeEnv(db, {
        AI: {
          run: async () => {
            throw new Error("model unavailable");
          },
        },
      }),
      ctx,
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.ranking).toBe("lexical");
    const degraded = searchEvents(warn).find(
      (event) => event.event === "search_degraded",
    );
    expect(degraded).toMatchObject({
      mode: "hybrid",
      ranking: "lexical",
      lexical: "ok",
      semantic: "unavailable",
      failures: [{ kind: "ai", message: "model unavailable" }],
    });
  });
});
