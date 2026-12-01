// Workers AI-backed LlmRanker. Tries each model in MODEL_CHAIN in order —
// falling through on error or unparseable output — before giving up. Workers
// AI (env.AI) is a first-party binding (no API key/secret to manage) with a
// 10,000 Neurons/day free allocation, so it's the provider used here instead
// of a third-party gateway like OpenRouter. Model ids below are verified
// against this account's live Workers AI binding as of 2026-12-01: the
// previous primary, llama-3.1-8b-instruct-fp8, was deprecated on 2026-11-20
// (error 5028). The catalog page (https://developers.cloudflare.com/workers-ai/models/)
// can lag the runtime's deprecation state, so exercise the endpoint after
// changing an id.

import type { FeedItem } from "../../../core/domain.ts";
import type { LlmRanker } from "../../../core/ports.ts";
import { buildRankingPrompt, parseRankedIndices } from "../../../core/personalize/rank.ts";

const MAX_OUTPUT_TOKENS = 512;

type ModelCall = (ai: Ai, prompt: string) => Promise<string>;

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

// Primary, then one fallback of a different size, so a single model outage
// doesn't take down personalization. The 70B model leads because the ranking
// is user-facing and the result is cached per (interests, source filter,
// source freshness), so the model runs only on personalize cache misses —
// quality wins over the per-call neuron difference. The 3B model covers
// outages and throttling.
const MODEL_CHAIN: ModelCall[] = [
  (ai, prompt) =>
    ai
      .run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: [{ role: "user", content: prompt }],
        max_tokens: MAX_OUTPUT_TOKENS,
      })
      .then(responseText),
  (ai, prompt) =>
    ai
      .run("@cf/meta/llama-3.2-3b-instruct", {
        messages: [{ role: "user", content: prompt }],
        max_tokens: MAX_OUTPUT_TOKENS,
      })
      .then(responseText),
];

export class CloudflareLlmRanker implements LlmRanker {
  constructor(private readonly ai: Ai) {}

  async rank(items: FeedItem[], interests: string): Promise<number[]> {
    if (items.length === 0 || interests.trim() === "") return [];
    const prompt = buildRankingPrompt(items, interests);

    let lastError: unknown;
    for (const call of MODEL_CHAIN) {
      try {
        const raw = await call(this.ai, prompt);
        const ranked = parseRankedIndices(raw, items.length);
        if (ranked.length > 0) return ranked;
      } catch (error) {
        lastError = error;
      }
    }
    // Every model either errored or returned unparseable output. Throw only
    // if at least one was a genuine error — a clean run of parse failures
    // alone resolves to [] (caller treats that as "no ranking available",
    // not a hard failure).
    if (lastError) {
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }
    return [];
  }
}
