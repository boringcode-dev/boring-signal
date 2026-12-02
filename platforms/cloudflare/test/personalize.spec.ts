// POST /api/personalize at the Worker boundary: the finished response is
// edge-cached per interests hash + scope + paging + source freshness, so a
// repeat request returns without reading the item pool from D1.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.d.ts";
import worker from "../src/index.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;
const T0 = "2026-12-01T12:00:00.000Z";

function seed(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO sync_state (source, last_attempt_at, last_success_at, item_count)
     VALUES ('hackernews', ?, ?, 1)`,
  ).run(T0, T0);
  db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at
    ) VALUES ('hackernews', 'hn1', 'Seed item', 'https://example.com/hn1',
      NULL, NULL, NULL, NULL, ?, 1, '{}', ?, ?, ?)
  `).run(T0, T0, T0, T0);
}

function recordingDb(db: DatabaseSync): { d1: D1Database; sql: string[] } {
  const sql: string[] = [];
  const inner = asD1(db) as unknown as {
    prepare(statement: string): unknown;
    batch(statements: unknown[]): Promise<unknown>;
  };
  return {
    d1: {
      prepare(statement: string) {
        sql.push(statement);
        return inner.prepare(statement);
      },
      batch(statements: unknown[]) {
        return inner.batch(statements);
      },
    } as unknown as D1Database,
    sql,
  };
}

function makeEnv(db: D1Database): Env {
  return {
    DB: db,
    AI: {
      run: async () => {
        throw new Error("AI unavailable");
      },
    },
    PERSONALIZE_RATE_LIMITER: { limit: async () => ({ success: true }) },
    SIGNAL_PERSONALIZE_POLISH_POOL_SIZE: "0",
  } as unknown as Env;
}

function personalizeRequest(): Request {
  return new Request("https://signal.test/api/personalize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ interests: "rust systems", limit: 12, offset: 0 }),
  });
}

describe("POST /api/personalize caching", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openMigratedDb();
    seed(db);
  });

  afterEach(() => {
    db.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("serves a cached response before reading any items", async () => {
    const marker = {
      generated_at: T0,
      personalization: "similarity",
      has_next: false,
      items: [{ source: "hackernews", title: "cached" }],
    };
    vi.stubGlobal("caches", {
      default: {
        match: vi.fn(async (cacheRequest: Request) =>
          cacheRequest.url.includes("personalize-response")
            ? new Response(JSON.stringify(marker), {
                headers: { "Content-Type": "application/json" },
              })
            : null,
        ),
        put: vi.fn(async () => {}),
      },
    });
    const { d1, sql } = recordingDb(db);

    const response = await worker.fetch(
      personalizeRequest(),
      makeEnv(d1),
      ctx,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(marker);
    expect(
      sql.some((statement) => statement.includes("embedding_json")),
    ).toBe(false);
  });

  it("writes the finished response to the cache on a ranking hit", async () => {
    const put = vi.fn(
      async (
        _cacheRequest: Request,
        _response: Response,
        _options?: { expirationTtl?: number },
      ) => {},
    );
    vi.stubGlobal("caches", {
      default: {
        match: vi.fn(async (cacheRequest: Request) =>
          cacheRequest.url.includes("personalize-rank")
            ? new Response(
                JSON.stringify({
                  personalization: "similarity",
                  rankedKeys: ["hackernews hn1"],
                }),
                { headers: { "Content-Type": "application/json" } },
              )
            : null,
        ),
        put,
      },
    });
    const { d1 } = recordingDb(db);

    const response = await worker.fetch(
      personalizeRequest(),
      makeEnv(d1),
      ctx,
    );

    expect(response.status).toBe(200);
    const cachedCall = put.mock.calls.find(([cacheRequest]) =>
      cacheRequest.url.includes("personalize-response"),
    );
    expect(cachedCall).toBeTruthy();
    const cachedResponse = cachedCall![1];
    expect(cachedResponse.headers.get("Cache-Control")).toBe("max-age=21600");
    const body = (await cachedResponse.json()) as {
      items: Array<{ title: string }>;
    };
    expect(body.items.map((item) => item.title)).toEqual(["Seed item"]);
  });
});
