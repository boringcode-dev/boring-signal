// GET /api/preview?cached=1: the cache probe the admin (and the panel) uses
// to show an already-previewed article without generating. A hit returns the
// stored payload; a miss returns 404 without fetching upstream, generating,
// consuming the rate limiter, or writing the cache.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import type { Env } from "../src/env.d.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

const ITEM_URL = "https://example.com/preview-probe";

function seed(db: ReturnType<typeof openMigratedDb>): void {
  db.prepare(
    `INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at
    ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, 0, '{}', ?, ?, ?)`,
  ).run(
    "hackernews",
    "hn-preview-probe",
    "Preview probe",
    ITEM_URL,
    "2026-12-01T00:00:00.000Z",
    "2026-12-01T00:00:00.000Z",
    "2026-12-01T00:00:00.000Z",
  );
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

function makeEnv(db: ReturnType<typeof openMigratedDb>, overrides = {}): Env {
  return {
    DB: asD1(db),
    PREVIEW_RATE_LIMITER: { limit: async () => ({ success: true }) },
    ...overrides,
  } as unknown as Env;
}

function previewRequest(suffix = ""): Request {
  return new Request(
    `https://signal.test/api/preview?url=${encodeURIComponent(ITEM_URL)}${suffix}`,
  );
}

describe("GET /api/preview cached probe", () => {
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

  it("returns the cached payload without touching the limiter", async () => {
    const payload = {
      url: ITEM_URL,
      title: "Probe",
      site_name: null,
      byline: null,
      published_at: null,
      reading_minutes: null,
      blocks: [{ type: "paragraph", text: "Cached article body." }],
    };
    stubCache(
      new Response(JSON.stringify(payload), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=1800",
        },
      }),
    );
    const limiter = { limit: vi.fn(async () => ({ success: true })) };

    const response = await worker.fetch(
      previewRequest("&cached=1"),
      makeEnv(db, { PREVIEW_RATE_LIMITER: limiter }),
      ctx,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { blocks: unknown[] };
    expect(body.blocks).toHaveLength(1);
    expect(limiter.limit).not.toHaveBeenCalled();
  });

  it("returns 404 on a miss without fetching, generating, or writing", async () => {
    const { put } = stubCache(null);
    const fetchSpy = vi.fn(async () => {
      throw new Error("must not fetch upstream");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const limiter = { limit: vi.fn(async () => ({ success: true })) };

    const response = await worker.fetch(
      previewRequest("&cached=1"),
      makeEnv(db, { PREVIEW_RATE_LIMITER: limiter }),
      ctx,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "no cached preview",
      reason: "not_cached",
    });
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});
