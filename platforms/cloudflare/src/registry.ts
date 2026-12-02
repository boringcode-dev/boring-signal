// Source-registry loading with an explicit failure policy. User feeds live
// in D1, so building the registry needs a repository read; whether a failed
// read may degrade to the built-ins depends on the caller:
//
//   - The Queue consumer must fail loudly. If a transient D1 error silently
//     produced a built-ins-only registry, every valid `feed:<id>` message
//     would fail membership and be dead-lettered as invalid (acked, never
//     retried).
//   - The scheduled handler logs the real error and still enqueues the
//     built-ins, so one failed read does not also skip them.
//   - HTTP handlers log and fall back, so a feed read failure never takes
//     the whole site down.

import type { FeedRecord } from "../../../core/domain.ts";
import { build, type Source } from "../../../core/sources/index.ts";

export interface FeedReader {
  listFeeds(): Promise<FeedRecord[]>;
}

export type RegistryLoadPolicy =
  | { mode: "strict" }
  | { mode: "fallback"; onError: (error: unknown) => void };

/** Builds the registry from the repository's feeds under the given policy. */
export async function loadSourceRegistry(
  reader: FeedReader,
  policy: RegistryLoadPolicy,
): Promise<Source[]> {
  if (policy.mode === "strict") return build(await reader.listFeeds());
  try {
    return build(await reader.listFeeds());
  } catch (error) {
    policy.onError(error);
    return build();
  }
}
