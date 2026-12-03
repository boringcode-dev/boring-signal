const SHELL_CACHE = "signal-shell-v176";
const ITEMS_CACHE = "signal-items-v26";
/** Caps how many distinct /api/items URLs stay offline-cached. Search terms
 * and filters each produce their own key, so without a bound the cache grows
 * with every query a reader types. */
const ITEMS_CACHE_LIMIT = 24;
// Saved read-later payloads (GET /api/saved) are cached here so a saved
// article opens with full text while offline. Deletions clear this cache
// through the "saved-forget" message below.
const SAVED_CACHE = "signal-saved-v1";
const CORE_ASSETS = [
  "/",
  "/static/app.min.js?v=147",
  "/static/source-icons/hackernews.svg",
  "/static/source-icons/github.svg",
  "/static/source-icons/huggingface.svg",
  "/static/source-icons/rss.svg",
  "/favicon.svg?v=9",
  "/site.webmanifest?v=20",
  "/apple-touch-icon.png?v=8",
  "/icon-192.png?v=8",
  "/icon-512.png?v=8",
];
const STATIC_ASSET_PATHS = new Set([
  "/favicon.svg",
  "/site.webmanifest",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(CORE_ASSETS)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await Promise.all(
        (await caches.keys())
          .filter(
            (key) =>
              (key.startsWith("reader-") || key.startsWith("signal-")) &&
              ![SHELL_CACHE, ITEMS_CACHE, SAVED_CACHE].includes(key),
          )
          .map((key) => caches.delete(key)),
      );
      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable();
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(handleNavigationRequest(event));
    return;
  }

  if (url.pathname === "/api/items") {
    event.respondWith(handleItemsRequest(request));
    return;
  }

  if (url.pathname === "/api/saved") {
    event.respondWith(handleSavedRequest(request));
    return;
  }

  if (
    url.pathname.startsWith("/static/") ||
    STATIC_ASSET_PATHS.has(url.pathname)
  ) {
    event.respondWith(handleStaticAssetRequest(event));
  }
});

async function handleNavigationRequest(event) {
  const { request, preloadResponse } = event;
  const cache = await caches.open(SHELL_CACHE);
  try {
    const preloaded = await preloadResponse;
    if (preloaded) {
      if (preloaded.ok) {
        cache.put(request, preloaded.clone());
      }
      return preloaded;
    }
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    return (
      (await cache.match(request)) ||
      (await cache.match("/")) ||
      Response.error()
    );
  }
}

async function handleItemsRequest(request) {
  const cache = await caches.open(ITEMS_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
      await trimItemsCache(cache);
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    return new Response(
      JSON.stringify({
        items: [],
        has_next: false,
        offline: true,
        cache_miss: true,
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }
}

async function handleSavedRequest(request) {
  const cache = await caches.open(SAVED_CACHE);
  try {
    const response = await fetch(request);
    if (request.method === "GET" && response.ok) {
      await cache.put(request, response.clone()).catch(() => {
        // Quota or an opaque response: the archive still lives in D1.
      });
    }
    if (response.status >= 500) {
      // A transient server failure should not lose the offline copy.
      const cached = await cache.match(request);
      if (cached) return cached;
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    // A single archived payload (the request carries ?url=) must fail like a
    // missing archive so the client can fall back to the live preview; a
    // list request gets an empty offline result.
    const single = new URL(request.url).searchParams.has("url");
    return new Response(
      JSON.stringify({
        items: [],
        offline: true,
        cache_miss: true,
        ...(single ? { error: "not archived offline" } : {}),
      }),
      {
        status: single ? 503 : 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }
}

// Removing a bookmark drops only that cached archived payload, so an offline
// open can never serve an article that is no longer saved while the other
// saved articles stay readable offline. A sync-key change clears them all.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (
    !data ||
    (data.type !== "saved-forget" && data.type !== "saved-forget-all")
  ) {
    return;
  }
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SAVED_CACHE);
      if (data.type === "saved-forget-all") {
        const keys = await cache.keys();
        await Promise.all(keys.map((key) => cache.delete(key)));
        return;
      }
      if (typeof data.url !== "string" || data.url.trim() === "") return;
      const request = new Request(
        `${self.location.origin}/api/saved?url=${encodeURIComponent(data.url.trim())}`,
      );
      await cache.delete(request);
    })(),
  );
});

async function trimItemsCache(cache) {
  const keys = await cache.keys();
  const excess = keys.length - ITEMS_CACHE_LIMIT;
  for (let index = 0; index < excess; index += 1) {
    await cache.delete(keys[index]);
  }
}

// Stale-while-revalidate: a cached asset answers immediately and refreshes in
// the background, so a version bump never makes the shell wait on the network.
async function handleStaticAssetRequest(event) {
  const { request } = event;
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const refreshed = fetch(request)
    .then((response) => {
      if (!response.ok) return response;
      return cache
        .put(request, response.clone())
        .catch(() => {})
        .then(() => response);
    })
    .catch(() => null);
  if (cached) {
    // Keep the worker alive until the background refresh settles.
    event.waitUntil(refreshed);
    return cached;
  }
  const response = await refreshed;
  return response || Response.error();
}
