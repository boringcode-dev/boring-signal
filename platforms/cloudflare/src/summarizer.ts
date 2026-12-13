// One-click AI summary for the preview side panel. The only accepted input
// is a URL that exactly matches a stored feed item, so this is never an open
// proxy. Article text comes from the preview edge cache (a guaranteed hit
// while the panel is open) or, on a cold edge, the same extractor and
// fallback chain /api/preview uses. This handler never writes the preview
// cache - preview owns its TTL policy.
//
// The summary itself is cached in D1 for seven days and is checked before any
// preview work, so repeat clicks and repeat visitors never reach Workers AI
// or the preview fallback chain. The rate limiter is consumed when this
// request can spend metered AI/Browser Run work: a cold-edge preview fetch or
// summary generation.

import {
  PreviewUnavailableError,
  fetchArticlePreview,
  normalizePreviewUrl,
  type PreviewBlock,
} from "../../../core/preview.ts";
import { markdownToPreviewBlocks } from "../../../core/previewMarkdown.ts";
import {
  buildSummaryPrompt,
  isSummaryFresh,
  parseSummaryResponse,
  type StoredSummary,
} from "../../../core/summarize.ts";
import { loadConfig } from "./config.ts";
import { previewCacheRequest, readEdgeCache } from "./edgeCache.ts";
import type { Env } from "./env.d.ts";
import { createPreviewFallback } from "./previewFallbackChain.ts";
import { rateLimitKey, takeBindingRateLimit } from "./rateLimitBinding.ts";
import { requestClientIp } from "./rateLimit.ts";
import type { D1Repository } from "./repository.ts";

const MAX_OUTPUT_TOKENS = 512;
const NO_STORE = "no-store";

interface SummaryModel {
  id: string;
  call: (ai: Ai, prompt: string) => Promise<string>;
}

// Primary: Gemma 4 26B-A4B with reasoning disabled. It is the closest live
// equivalent to the design's qwen3-30b-a3b and was materially more accurate
// than the 3B model on a real-article comparison. Reasoning stays off: with
// it enabled the model spends the whole output budget thinking and can return
// empty content. Llama 3.2 3B is the cheap, proven fallback. Both ids were
// exercised against the live binding on 2026-12-13; qwen3-30b-a3b returned
// error 5028 (deprecated 2026-11-20).
const MODEL_CHAIN: SummaryModel[] = [
  {
    id: "@cf/google/gemma-4-26b-a4b-it",
    call: (ai, prompt) =>
      ai
        .run("@cf/google/gemma-4-26b-a4b-it", {
          messages: [{ role: "user", content: prompt }],
          max_tokens: MAX_OUTPUT_TOKENS,
          chat_template_kwargs: { enable_thinking: false },
        })
        .then(responseText),
  },
  {
    id: "@cf/meta/llama-3.2-3b-instruct",
    call: (ai, prompt) =>
      ai
        .run("@cf/meta/llama-3.2-3b-instruct", {
          messages: [{ role: "user", content: prompt }],
          max_tokens: MAX_OUTPUT_TOKENS,
        })
        .then(responseText),
  },
];

export async function handleSummary(
  url: URL,
  env: Env,
  repo: D1Repository,
  request: Request,
): Promise<Response> {
  const requestedUrl = (url.searchParams.get("url") ?? "").trim();
  if (requestedUrl === "") {
    return summaryJson({ error: "url is required" }, 400);
  }

  // Same guard as /api/preview: only URLs that are currently stored feed
  // items can be summarized. No client-supplied text is ever accepted.
  const item = await repo.findItemByUrl(requestedUrl);
  if (!item) {
    return summaryJson({ error: "unknown article" }, 404);
  }

  const target = normalizePreviewUrl(item.url);
  if (!target) {
    return summaryJson(
      {
        error: "summary is not available for this article",
        reason: "invalid_url",
      },
      422,
    );
  }

  // `cached=1` is the preview-open probe: it returns a fresh stored summary
  // or 404 without reading the preview cache, fetching upstream, generating,
  // or consuming the rate limiter. It lets the panel show an existing summary
  // immediately without turning every preview open into an AI request.
  const cachedOnly = url.searchParams.get("cached") === "1";

  // A fresh summary is answered before any preview work: once the preview's
  // own 30-minute edge TTL expires, a repeat click must still return the
  // stored summary without re-running AI Markdown or Browser Run.
  const now = Date.now();
  const stored = await repo.getItemSummary(item.url);
  if (stored && isSummaryFresh(stored.createdAt, now)) {
    return summaryResponse(
      item.url,
      stored.summaryMarkdown,
      stored.model,
      stored.createdAt,
    );
  }
  if (cachedOnly) {
    return summaryJson(
      { error: "no cached summary", reason: "not_cached" },
      404,
    );
  }

  let blocks: PreviewBlock[];
  let rateLimitConsumed = false;
  const cachedBlocks = await readCachedPreviewBlocks(target);
  if (cachedBlocks !== null) {
    blocks = cachedBlocks;
  } else {
    // A cold edge runs the full extractor and AI/Browser Run fallback chain,
    // exactly like /api/preview's cache-miss path. Meter it here: the panel's
    // "already open" cache hit is the normal case, not a guarantee, and this
    // endpoint does not write the preview cache.
    if (!(await takeSummaryRateLimit(env, request, item.url))) {
      return summaryRateLimited();
    }
    rateLimitConsumed = true;
    try {
      blocks = await fetchPreviewBlocks(target, env, item.title);
    } catch (error) {
      const reason =
        error instanceof PreviewUnavailableError ? error.reason : "unexpected";
      console.warn(
        JSON.stringify({
          event: "summary_failed",
          url: item.url,
          phase: "preview",
          reason,
        }),
      );
      const status =
        error instanceof PreviewUnavailableError &&
        error.reason === "invalid_url"
          ? 422
          : error instanceof PreviewUnavailableError &&
              error.reason === "timeout"
            ? 504
            : 502;
      return summaryJson(
        { error: "summary is not available for this article", reason },
        status,
      );
    }
  }

  if (blocks.length === 0) {
    console.warn(
      JSON.stringify({
        event: "summary_invalid",
        url: item.url,
        reason: "no_content",
      }),
    );
    return summaryJson(
      {
        error: "summary is not available for this article",
        reason: "no_content",
      },
      422,
    );
  }

  // A cached preview still needs a token for generation; a cold-edge fetch
  // already consumed this request's token. Cached summaries never reach here.
  if (
    !rateLimitConsumed &&
    !(await takeSummaryRateLimit(env, request, item.url))
  ) {
    return summaryRateLimited();
  }

  const prompt = buildSummaryPrompt(blocks, item.title);
  for (const model of MODEL_CHAIN) {
    let raw: string;
    try {
      raw = await model.call(env.AI, prompt);
    } catch (error) {
      if (isBudgetExhausted(error)) {
        console.warn(
          JSON.stringify({
            event: "summary_failed",
            url: item.url,
            model: model.id,
            reason: "budget_exhausted",
          }),
        );
        return summaryJson(
          {
            error: "AI summary budget exhausted",
            reason: "unavailable",
          },
          503,
          { "Retry-After": "3600" },
        );
      }
      console.warn(
        JSON.stringify({
          event: "summary_failed",
          url: item.url,
          model: model.id,
          error: errorMessage(error),
        }),
      );
      continue;
    }

    const summaryMarkdown = parseSummaryResponse(raw);
    if (!summaryMarkdown) {
      console.warn(
        JSON.stringify({
          event: "summary_invalid",
          url: item.url,
          model: model.id,
          raw_preview: raw.slice(0, 300),
        }),
      );
      continue;
    }

    const generatedAt = new Date().toISOString();
    const record: StoredSummary = {
      url: item.url,
      summaryMarkdown,
      model: model.id,
      createdAt: generatedAt,
    };
    try {
      await repo.upsertItemSummary(record);
    } catch (error) {
      // The reader still gets the summary; the next click regenerates it.
      console.warn(
        JSON.stringify({
          event: "summary_failed",
          url: item.url,
          model: model.id,
          reason: "save_failed",
          error: errorMessage(error),
        }),
      );
    }
    console.log(
      JSON.stringify({
        event: "summary_generated",
        url: item.url,
        model: model.id,
        chars: summaryMarkdown.length,
      }),
    );
    return summaryResponse(item.url, summaryMarkdown, model.id, generatedAt);
  }

  console.warn(
    JSON.stringify({
      event: "summary_failed",
      url: item.url,
      reason: "chain_exhausted",
    }),
  );
  return summaryJson(
    {
      error: "summary is not available for this article",
      reason: "generation_failed",
    },
    502,
  );
}

/**
 * The panel already loaded /api/preview for this URL, so its edge-cache
 * entry is normally a hit: no upstream fetch and no duplicated extraction
 * work. A miss falls through to the same extractor/fallback chain; this
 * handler never writes the preview cache.
 */
async function readCachedPreviewBlocks(
  target: string,
): Promise<PreviewBlock[] | null> {
  const cached = await readEdgeCache(previewCacheRequest(target));
  if (!cached) return null;
  return cachedPreviewBlocks(cached);
}

async function fetchPreviewBlocks(
  target: string,
  env: Env,
  title: string,
): Promise<PreviewBlock[]> {
  const fallback = createPreviewFallback(env, title);
  const preview = await fetchArticlePreview(target, {
    userAgent: loadConfig(env).userAgent,
    ...(fallback ? { fallback } : {}),
  });
  return preview.blocks;
}

async function takeSummaryRateLimit(
  env: Env,
  request: Request,
  itemUrl: string,
): Promise<boolean> {
  const allowed = await takeBindingRateLimit(
    env.SUMMARY_RATE_LIMITER,
    rateLimitKey("summary", requestClientIp(request)),
  );
  if (!allowed) {
    console.warn(
      JSON.stringify({
        event: "summary_rate_limited",
        url: itemUrl,
      }),
    );
  }
  return allowed;
}

function summaryRateLimited(): Response {
  return summaryJson(
    { error: "too many summary requests", reason: "rate_limited" },
    429,
    { "Retry-After": "60" },
  );
}

async function cachedPreviewBlocks(
  response: Response,
): Promise<PreviewBlock[] | null> {
  try {
    const payload = (await response.json()) as { blocks?: unknown };
    if (!Array.isArray(payload.blocks)) return null;
    return payload.blocks as PreviewBlock[];
  } catch {
    return null;
  }
}

function summaryResponse(
  itemUrl: string,
  summaryMarkdown: string,
  model: string,
  generatedAt: string,
): Response {
  return Response.json(
    {
      url: itemUrl,
      blocks: markdownToPreviewBlocks(summaryMarkdown, { pageUrl: itemUrl }),
      model,
      generated_at: generatedAt,
    },
    { headers: { "Cache-Control": NO_STORE } },
  );
}

function summaryJson(
  payload: unknown,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": NO_STORE, ...headers },
  });
}

/** Workers AI reports a depleted daily neuron budget as HTTP 429 with error
 * code 3036. That is distinct from a model being unavailable (502): the next
 * click should retry, and no D1 row is written. */
function isBudgetExhausted(error: unknown): boolean {
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (
      record.status === 429 ||
      record.code === 3036 ||
      record.code === "3036"
    ) {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return /\b3036\b/.test(message) || /neuron/i.test(message);
}

function responseText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  // Chat-completion shape used by most Workers AI text-generation models.
  if ("response" in result) {
    const response = (result as { response?: unknown }).response;
    if (typeof response === "string") return response;
  }
  // OpenAI-compatible shape some models return instead.
  const choices = (result as { choices?: unknown }).choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const choice = choices[0] as {
      message?: { content?: unknown };
      text?: unknown;
    };
    if (typeof choice.message?.content === "string") {
      return choice.message.content;
    }
    if (typeof choice.text === "string") return choice.text;
  }
  return "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
