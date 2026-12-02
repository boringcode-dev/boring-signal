// Per-IP fixed-window limiter for expensive cache misses. Cached responses
// bypass it; a miss can fetch upstream content and run Workers AI / Browser
// Run, so the limiter protects those quotas from a single client enumerating
// stored articles or varying personalization interests. The Cache API is
// best-effort and per-colo, so this is an abuse speed bump, not a strict
// global quota; failures fail open so a cache outage never breaks requests.

const DEFAULT_WINDOW_MS = 60_000;
export const PREVIEW_RATE_LIMIT_PER_MINUTE = 20;
export const PERSONALIZE_RATE_LIMIT_PER_MINUTE = 10;
// Sync costs one D1 read (GET) or a read+merge+write (PUT) per request, so
// the buckets are separate: a device polls on focus far more often than it
// pushes local changes.
export const SYNC_READ_RATE_LIMIT_PER_MINUTE = 60;
export const SYNC_WRITE_RATE_LIMIT_PER_MINUTE = 30;
// The read-later archive reads/writes D1 only; the write bucket also bounds
// "Download for offline" sweeps over a Saved list.
export const SAVED_READ_RATE_LIMIT_PER_MINUTE = 60;
export const SAVED_WRITE_RATE_LIMIT_PER_MINUTE = 30;
export const MCP_RATE_LIMIT_PER_MINUTE = 60;

/** Cloudflare supplies this header; do not trust client-forwarded headers.
 * Local dev has no header, so all local requests share one bucket. */
export function requestClientIp(request: Request): string {
  const ip = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  return ip !== "" ? ip : "unknown";
}

export interface RateLimitCache {
  match(request: Request): Promise<Response | null | undefined>;
  put(
    request: Request,
    response: Response,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

export interface RateLimitOptions {
  /** Separate buckets, e.g. "preview" and "personalize". */
  namespace: string;
  limit: number;
  windowMs?: number;
  /** Test seam; defaults to Date.now(). */
  nowMs?: number;
}

export async function takeRateLimit(
  cache: RateLimitCache,
  clientIp: string,
  options: RateLimitOptions,
): Promise<boolean> {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const nowMs = options.nowMs ?? Date.now();
  const window = Math.floor(nowMs / windowMs);
  const key = `rate-limit:v1:${options.namespace}:${clientIp}:${window}`;
  const cacheRequest = new Request(
    `https://signal-internal.invalid/rate-limit?k=${encodeURIComponent(key)}`,
    { method: "GET" },
  );

  let count = 0;
  try {
    const cached = await cache.match(cacheRequest);
    if (cached) {
      const parsed = Number.parseInt(await cached.text(), 10);
      if (Number.isFinite(parsed) && parsed >= 0) count = parsed;
    }
  } catch {
    count = 0;
  }

  if (count >= options.limit) return false;

  const ttlSeconds = Math.max(1, Math.ceil(windowMs / 1000) * 2);
  try {
    await cache.put(
      cacheRequest,
      new Response(String(count + 1), {
        headers: {
          "Content-Type": "text/plain",
          "Cache-Control": `public, max-age=${ttlSeconds}`,
        },
      }),
      { expirationTtl: ttlSeconds },
    );
  } catch {
    // Fail open; the next request re-checks the previous count.
  }
  return true;
}
