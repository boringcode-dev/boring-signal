// Adapter for the Cloudflare Rate Limiting binding (wrangler `[[ratelimits]]`).
//
// The binding replaces the Cache API fixed-window limiter on the two routes
// that can spend Workers AI / Browser Run quota on a cache miss:
// /api/preview and /api/personalize. Sync and MCP traffic keep the Cache API
// limiter (platforms/cloudflare/src/rateLimit.ts) because they are cheap D1
// reads/writes rather than metered AI/browser work.
//
// Cloudflare keeps counters per location and applies them eventually
// consistently, so this remains an abuse speed bump rather than a strict
// global quota. For a hard global limit, add a zone-level WAF rate limiting
// rule (documented in docs/RUNBOOK.md). A missing binding (local tooling
// without the binding) or a binding error fails open: rate limiting must
// never take the reader down.

export interface RateLimitBinding {
  limit(options: {
    key: string;
    delta?: number;
  }): Promise<{ success: boolean }>;
}

/** Namespaced key so preview and personalization never share a counter even
 * if two bindings were mistakenly configured with the same namespace. */
export function rateLimitKey(namespace: string, clientIp: string): string {
  return `${namespace}:${clientIp}`;
}

/**
 * Returns true when the request may proceed. Fails open on a missing binding
 * or a binding error, matching the previous Cache API limiter's behavior.
 */
export async function takeBindingRateLimit(
  binding: RateLimitBinding | undefined,
  key: string,
): Promise<boolean> {
  if (!binding) return true;
  try {
    const outcome = await binding.limit({ key });
    return outcome.success;
  } catch {
    return true;
  }
}
