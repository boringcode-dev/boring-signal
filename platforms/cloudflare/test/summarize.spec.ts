// GET /api/summary at the Worker boundary: URL allowlisting, preview-cache
// reuse, the seven-day D1 cache, and the distinction between a failed model
// chain (502) and an exhausted Workers AI budget (503).

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreviewBlock } from "../../../core/preview.ts";
import type { Env } from "../src/env.d.ts";
import worker from "../src/index.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;
const T0 = "2026-12-01T12:00:00.000Z";
const ARTICLE_URL = "https://example.com/article";
const STORED_SUMMARY =
  "A one-line summary of the article that explains its main idea.\n\n- First supporting point from the article.\n- Second supporting point from the article.\n- Third supporting point from the article.";
const ARTICLE_BLOCKS: PreviewBlock[] = [
  {
    type: "paragraph",
    text: "The article explains a Rust build cache that type-checks as it goes.",
  },
  {
    type: "paragraph",
    text: "It cuts rebuild times roughly in half for large workspaces.",
  },
];

function insertItem(
  db: DatabaseSync,
  url: string,
  title = "Seed item",
  externalId = "hn1",
): void {
  db.prepare(`
    INSERT INTO items (
      source, external_id, title, url, summary, author, score, comments_url,
      published_at, source_rank, metadata_json, first_seen_at, last_seen_at,
      updated_at
    ) VALUES ('hackernews', ?, ?, ?, NULL, NULL, NULL, NULL, ?, 1, '{}', ?, ?, ?)
  `).run(externalId, title, url, T0, T0, T0, T0);
}

function insertSummary(
  db: DatabaseSync,
  url: string,
  markdown: string,
  model: string,
  createdAt: string,
): void {
  db.prepare(
    `INSERT INTO item_summaries (url, summary_markdown, model, created_at)
     VALUES (?, ?, ?, ?)`,
  ).run(url, markdown, model, createdAt);
}

function summaryRow(db: DatabaseSync, url: string) {
  return db
    .prepare(
      `SELECT summary_markdown, model, created_at FROM item_summaries WHERE url = ?`,
    )
    .all(url)[0] as
    | { summary_markdown: string; model: string; created_at: string }
    | undefined;
}

function stubPreviewCache(blocks: PreviewBlock[] = ARTICLE_BLOCKS): void {
  vi.stubGlobal("caches", {
    default: {
      match: vi.fn(async (cacheRequest: Request) =>
        cacheRequest.url.includes("preview-cache")
          ? new Response(JSON.stringify({ blocks }), {
              headers: { "Content-Type": "application/json" },
            })
          : null,
      ),
      put: vi.fn(async () => {}),
    },
  });
}

interface EnvOptions {
  run?: (model: string) => Promise<unknown>;
  limit?: () => Promise<{ success: boolean }>;
  extra?: Partial<Env>;
}

function makeEnv(db: D1Database, options: EnvOptions = {}): Env {
  return {
    DB: db,
    AI: {
      run:
        options.run ??
        (async () => {
          throw new Error("AI unavailable");
        }),
    },
    SUMMARY_RATE_LIMITER: {
      limit: options.limit ?? (async () => ({ success: true })),
    },
    SIGNAL_AI_PREVIEW_FALLBACK: "false",
    SIGNAL_BROWSER_PREVIEW_FALLBACK: "false",
    ...options.extra,
  } as unknown as Env;
}

function summaryRequest(itemUrl: string, extra = ""): Request {
  return new Request(
    `https://signal.test/api/summary?url=${encodeURIComponent(itemUrl)}${extra}`,
  );
}

describe("GET /api/summary", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openMigratedDb();
    insertItem(db, ARTICLE_URL);
    stubPreviewCache();
  });

  afterEach(() => {
    db.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns 404 for a URL that is not a stored feed item", async () => {
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest("https://example.com/not-stored"),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  it("returns 422 for a stored item whose URL is not previewable", async () => {
    insertItem(db, "ftp://example.com/file", "FTP item", "hn2");
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));
    vi.stubGlobal("fetch", vi.fn());

    const response = await worker.fetch(
      summaryRequest("ftp://example.com/file"),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(422);
    expect(run).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("returns 422 without an AI call when the preview has no text blocks", async () => {
    stubPreviewCache([]);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(422);
    expect(run).not.toHaveBeenCalled();
  });

  it("serves a fresh D1 summary without calling AI or upstream fetch", async () => {
    const fresh = new Date(Date.now() - 60_000).toISOString();
    insertSummary(db, ARTICLE_URL, STORED_SUMMARY, "stored-model", fresh);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));
    vi.stubGlobal("fetch", vi.fn());

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      url: string;
      blocks: Array<{ type: string }>;
      model: string;
      generated_at: string;
    };
    expect(payload.url).toBe(ARTICLE_URL);
    expect(payload.model).toBe("stored-model");
    expect(payload.generated_at).toBe(fresh);
    expect(payload.blocks.length).toBeGreaterThan(0);
    expect(run).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("serves a fresh D1 summary for cached=1 without preview or AI", async () => {
    const fresh = new Date(Date.now() - 60_000).toISOString();
    insertSummary(db, ARTICLE_URL, STORED_SUMMARY, "stored-model", fresh);
    vi.stubGlobal("caches", {
      default: { match: vi.fn(async () => null), put: vi.fn(async () => {}) },
    });
    const upstream = vi.fn(async () => {
      throw new Error("upstream should not be called");
    });
    vi.stubGlobal("fetch", upstream);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));
    const limit = vi.fn(async () => ({ success: true }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL, "&cached=1"),
      makeEnv(asD1(db), { run, limit }),
      ctx,
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { model: string };
    expect(payload.model).toBe("stored-model");
    expect(run).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("returns 404 for cached=1 when no fresh summary exists", async () => {
    vi.stubGlobal("caches", {
      default: { match: vi.fn(async () => null), put: vi.fn(async () => {}) },
    });
    const upstream = vi.fn(async () => {
      throw new Error("upstream should not be called");
    });
    vi.stubGlobal("fetch", upstream);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));
    const limit = vi.fn(async () => ({ success: true }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL, "&cached=1"),
      makeEnv(asD1(db), { run, limit }),
      ctx,
    );

    expect(response.status).toBe(404);
    const payload = (await response.json()) as { reason: string };
    expect(payload.reason).toBe("not_cached");
    expect(run).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("does not serve a stale summary for cached=1", async () => {
    insertSummary(
      db,
      ARTICLE_URL,
      "Old summary.",
      "stored-model",
      "2026-01-01T00:00:00.000Z",
    );
    vi.stubGlobal("caches", {
      default: { match: vi.fn(async () => null), put: vi.fn(async () => {}) },
    });
    const upstream = vi.fn(async () => {
      throw new Error("upstream should not be called");
    });
    vi.stubGlobal("fetch", upstream);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));
    const limit = vi.fn(async () => ({ success: true }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL, "&cached=1"),
      makeEnv(asD1(db), { run, limit }),
      ctx,
    );

    expect(response.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("returns a fresh D1 summary before loading the preview", async () => {
    const fresh = new Date(Date.now() - 60_000).toISOString();
    insertSummary(db, ARTICLE_URL, STORED_SUMMARY, "stored-model", fresh);
    vi.stubGlobal("caches", {
      default: { match: vi.fn(async () => null), put: vi.fn(async () => {}) },
    });
    const upstream = vi.fn(async () => {
      throw new Error("upstream should not be called");
    });
    vi.stubGlobal("fetch", upstream);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(200);
    expect(upstream).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("rate-limits a cold-edge preview fetch before the upstream request", async () => {
    vi.stubGlobal("caches", {
      default: { match: vi.fn(async () => null), put: vi.fn(async () => {}) },
    });
    const upstream = vi.fn(async () => {
      throw new Error("upstream should not be called");
    });
    vi.stubGlobal("fetch", upstream);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), {
        run,
        limit: async () => ({ success: false }),
      }),
      ctx,
    );

    expect(response.status).toBe(429);
    expect(upstream).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("consumes one generation token on a cold-edge summary", async () => {
    vi.stubGlobal("caches", {
      default: { match: vi.fn(async () => null), put: vi.fn(async () => {}) },
    });
    const upstream = vi.fn(
      async () =>
        new Response(
          `<html><body><article><p>${"A long readable article paragraph. ".repeat(10)}</p></article></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        ),
    );
    vi.stubGlobal("fetch", upstream);
    const limit = vi.fn(async () => ({ success: true }));
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run, limit }),
      ctx,
    );

    expect(response.status).toBe(200);
    expect(limit).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("regenerates and updates a stale row", async () => {
    const stale = new Date("2026-01-01T00:00:00.000Z").toISOString();
    insertSummary(db, ARTICLE_URL, "Old summary.", "stored-model", stale);
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { model: string };
    expect(payload.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(
      "@cf/google/gemma-4-26b-a4b-it",
      expect.objectContaining({
        chat_template_kwargs: { enable_thinking: false },
      }),
    );
    const row = summaryRow(db, ARTICLE_URL);
    expect(row?.summary_markdown).toBe(STORED_SUMMARY);
    expect(row?.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(row?.created_at).not.toBe(stale);
  });

  it("falls back to llama when Gemma fails", async () => {
    const run = vi.fn(async (model: string) => {
      if (model.includes("gemma")) throw new Error("gemma unavailable");
      return { response: STORED_SUMMARY };
    });

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { model: string };
    expect(payload.model).toBe("@cf/meta/llama-3.2-3b-instruct");
    expect(run).toHaveBeenCalledTimes(2);
    expect(summaryRow(db, ARTICLE_URL)?.model).toBe(
      "@cf/meta/llama-3.2-3b-instruct",
    );
  });

  it("returns 429 without generating when the rate limit is exhausted", async () => {
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), {
        run,
        limit: async () => ({ success: false }),
      }),
      ctx,
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(run).not.toHaveBeenCalled();
    expect(summaryRow(db, ARTICLE_URL)).toBeUndefined();
  });

  it("returns 502 when both models fail and writes no row", async () => {
    const run = vi.fn(async () => {
      throw new Error("model unavailable");
    });

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(502);
    expect(run).toHaveBeenCalledTimes(2);
    expect(summaryRow(db, ARTICLE_URL)).toBeUndefined();
  });

  it("returns 503 when the Workers AI budget is exhausted and writes no row", async () => {
    const run = vi.fn(async () => {
      throw Object.assign(new Error("daily neuron budget exhausted"), {
        status: 429,
        code: 3036,
      });
    });

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), { run }),
      ctx,
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("3600");
    expect(run).toHaveBeenCalledTimes(1);
    expect(summaryRow(db, ARTICLE_URL)).toBeUndefined();
  });

  it("returns 404 when SIGNAL_AI_SUMMARIZE is disabled", async () => {
    const run = vi.fn(async () => ({ response: STORED_SUMMARY }));

    const response = await worker.fetch(
      summaryRequest(ARTICLE_URL),
      makeEnv(asD1(db), {
        run,
        extra: { SIGNAL_AI_SUMMARIZE: "false" },
      }),
      ctx,
    );

    expect(response.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });
});
