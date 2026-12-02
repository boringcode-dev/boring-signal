// Shared "how fresh is the data" stamp over sync_state. The item/personalize
// cache keys (platforms/cloudflare/src/index.ts) and the digest staleness
// check (digestGenerator.ts) must agree on what the latest successful refresh
// means, so both import this helper.

import type { SyncState } from "../../../core/domain.ts";

export const KNOWN_SOURCES = new Set(["hackernews", "github", "huggingface"]);

/** User-managed feed source keys (issue #39); their rows live in D1, so only
 * the key shape can be validated without a repository read. */
const CUSTOM_SOURCE_PATTERN = /^feed:\d+$/;

export function isKnownSourceKey(key: string): boolean {
  return KNOWN_SOURCES.has(key) || CUSTOM_SOURCE_PATTERN.test(key);
}

/** Latest successful refresh among the sources in scope. The unfiltered
 * scope covers every sync_state row (built-ins and user feeds), so a feed
 * refresh invalidates the same edge caches and combined-feed ETags a
 * built-in refresh does. */
export function latestSuccessAt(
  states: Record<string, SyncState>,
  source: string,
  sources: string[],
): string {
  const relevant =
    source !== ""
      ? [source]
      : sources.length > 0
        ? sources
        : Object.keys(states);
  let latest = "";
  for (const key of relevant) {
    const at = states[key]?.lastSuccessAt ?? "";
    if (at > latest) latest = at;
  }
  return latest;
}
