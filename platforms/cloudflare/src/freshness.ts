// Shared "how fresh is the data" stamp over sync_state. The item/personalize
// cache keys (platforms/cloudflare/src/index.ts) and the digest staleness
// check (digestGenerator.ts) must agree on what the latest successful refresh
// means, so both import this helper.

import type { SyncState } from "../../../core/domain.ts";

export const KNOWN_SOURCES = new Set(["hackernews", "github", "huggingface"]);

/** Latest successful refresh among the sources in scope. */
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
        : Array.from(KNOWN_SOURCES);
  let latest = "";
  for (const key of relevant) {
    const at = states[key]?.lastSuccessAt ?? "";
    if (at > latest) latest = at;
  }
  return latest;
}
