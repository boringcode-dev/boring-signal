// Best-effort Cache API access for edge-cached responses. A cache failure is
// treated as a miss - it must never take the reader down.

// @cloudflare/workers-types omits the runtime's `expirationTtl` put option, so
// declare the small Cache surface used here.
interface EdgeCache {
  match(request: Request): Promise<Response | null | undefined>;
  put(
    request: Request,
    response: Response,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

function defaultEdgeCache(): EdgeCache {
  return caches.default;
}

export async function readEdgeCache(
  cacheRequest: Request,
): Promise<Response | null> {
  try {
    return (await defaultEdgeCache().match(cacheRequest)) ?? null;
  } catch {
    // Cache API is best-effort - any failure here is just a cache miss,
    // never an error.
    return null;
  }
}

export async function writeEdgeCache(
  cacheRequest: Request,
  response: Response,
  expirationTtl?: number,
): Promise<void> {
  try {
    const cache = defaultEdgeCache();
    if (expirationTtl) {
      await cache.put(cacheRequest, response, { expirationTtl });
    } else {
      await cache.put(cacheRequest, response);
    }
  } catch {
    // A failed write just means the next request redoes the work.
  }
}

/** Synthetic GET request used purely as a Cache API key - never fetched.
 * `.invalid` is reserved by RFC 2606 for exactly this kind of placeholder
 * use, so it's guaranteed not to collide with a real host. */
export function previewCacheRequest(target: string): Request {
  // v11 adds the Browser Run fallback, so previously cached empty previews
  // get a JavaScript-rendered attempt; v10 added the Workers AI Markdown
  // fallback, v9 added paper resource/citation sections, v8 added arXiv
  // links, and v7 covered author bylines.
  const raw = `preview:v11:${target}`;
  const url = `https://signal-internal.invalid/preview-cache?k=${encodeURIComponent(raw)}`;
  return new Request(url, { method: "GET" });
}
