// Workers AI-backed daily briefing generator. Runs at most once per refresh
// window, never per visitor: scheduled() calls this after the per-source
// fan-out completes, and a digest whose window_end already covers the latest
// source success stamp is reused instead of regenerated. Everything here is
// best-effort — any failure is logged and skipped, so a missing digest only
// hides the lead card until the next window rather than failing the refresh.

import type {
  DigestRecord,
  FeedItem,
  SyncState,
} from "../../../core/domain.ts";
import {
  DIGEST_PROMPT_ITEM_LIMIT,
  buildDigestPrompt,
  parseDigestResponse,
  selectDigestItems,
} from "../../../core/digest.ts";
import { digestEnabled, loadConfig } from "./config.ts";
import type { Env } from "./env.d.ts";
import type { D1Repository } from "./repository.ts";

const MAX_OUTPUT_TOKENS = 1200;
const SOURCE_SCOPE = "all";

interface DigestModel {
  id: string;
  call: (ai: Ai, prompt: string) => Promise<string>;
}

// Primary, then fallback, mirroring llmRanker.ts's chain. The 70B model
// leads because synthesis quality matters more here than for ranking (the
// output is rendered verbatim); the 3B model still produces usable JSON when
// the big model is unavailable. Cost stays bounded because this runs once
// per hourly window, not per request — see docs/RUNBOOK.md.
const MODEL_CHAIN: DigestModel[] = [
  {
    id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    call: (ai, prompt) =>
      ai
        .run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
          messages: [{ role: "user", content: prompt }],
          max_tokens: MAX_OUTPUT_TOKENS,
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

function responseText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  // Chat-completion shape used by most Workers AI text-generation models.
  if ("response" in result) {
    const response = (result as { response?: unknown }).response;
    if (typeof response === "string") return response;
  }
  // OpenAI-compatible shape some models (including
  // llama-3.3-70b-instruct-fp8-fast) return instead.
  const choices = (result as { choices?: unknown }).choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const choice = choices[0] as {
      message?: { content?: unknown };
      text?: unknown;
    };
    if (typeof choice.message?.content === "string") return choice.message.content;
    if (typeof choice.text === "string") return choice.text;
  }
  return "";
}

/**
 * Generates and stores a digest when `freshness` (the latest successful
 * source refresh stamp) is newer than the stored digest's window. Callers
 * pass the same stamp they use for the /api/digest cache key, so generation
 * and invalidation always agree on what "this window" means.
 */
export async function generateDigestIfStale(
  env: Env,
  repo: D1Repository,
  sourceKeys: string[],
  states: Record<string, SyncState>,
  freshness: string,
): Promise<void> {
  if (!digestEnabled(env) || freshness === "") return;

  const latest = await repo.getLatestDigest(SOURCE_SCOPE);
  if (latest && latest.windowEnd >= freshness) return;

  const candidates = await loadCandidates(env, repo, sourceKeys, states);
  const selected = selectDigestItems(candidates, DIGEST_PROMPT_ITEM_LIMIT);
  if (selected.length === 0) return;

  const prompt = buildDigestPrompt(selected);
  for (const model of MODEL_CHAIN) {
    let raw: string;
    try {
      raw = await model.call(env.AI, prompt);
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "digest_generation_failed",
          model: model.id,
          error: errorMessage(error),
        }),
      );
      continue;
    }
    const body = parseDigestResponse(raw, selected);
    if (!body) {
      console.warn(
        JSON.stringify({
          event: "digest_generation_invalid",
          model: model.id,
          raw_preview: raw.slice(0, 300),
        }),
      );
      continue;
    }
    const record: DigestRecord = {
      windowStart: latest?.windowEnd ?? freshness,
      windowEnd: freshness,
      sourceScope: SOURCE_SCOPE,
      body,
      model: model.id,
      createdAt: new Date().toISOString(),
    };
    try {
      await repo.saveDigest(record);
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "digest_save_failed",
          model: model.id,
          error: errorMessage(error),
        }),
      );
      return;
    }
    console.log(
      JSON.stringify({
        event: "digest_generated",
        model: model.id,
        bullets: body.bullets.length,
        window_end: freshness,
      }),
    );
    return;
  }
}

/**
 * Collects the current items of every healthy source. A source whose latest
 * attempt failed is skipped entirely, and a source with no successful
 * snapshot contributes nothing — the briefing must never invent content for
 * an empty or failed source.
 */
async function loadCandidates(
  env: Env,
  repo: D1Repository,
  sourceKeys: string[],
  states: Record<string, SyncState>,
): Promise<FeedItem[]> {
  const { itemsPerSource } = loadConfig(env);
  const pages = await Promise.all(
    sourceKeys.map(async (key) => {
      const state = states[key];
      if (!state?.lastSuccessAt) return [];
      if ((state.lastError ?? "").trim() !== "") return [];
      try {
        return await repo.getCurrentItems(key, itemsPerSource);
      } catch (error) {
        console.warn(
          JSON.stringify({
            event: "digest_candidates_failed",
            source: key,
            error: errorMessage(error),
          }),
        );
        return [];
      }
    }),
  );
  return pages.flat();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
