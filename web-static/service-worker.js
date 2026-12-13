const SHELL_CACHE = "signal-shell-v178";
const ITEMS_CACHE = "signal-items-v25";
// Saved read-later payloads (GET /api/saved) are cached here so a saved
// article opens with full text while offline. Deletions clear this cache
// through the "saved-forget" message below.
const SAVED_CACHE = "signal-saved-v1";
// Static shell entries that never change name. No ?v= stamps: the app script
// is content-hashed and appended from the manifest. Non-/static/ icon URLs
// keep their HTML stamps, which the cache lookup ignores (ignoreSearch).
const SHELL_ASSETS = [
  "/",
  "/static/source-icons/hackernews.svg",
  "/static/source-icons/github.svg",
  "/static/source-icons/huggingface.svg",
  "/static/source-icons/rss.svg",
  "/favicon.svg",
  "/site.webmanifest",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
];
// Used when there is no manifest: a checkout that has not run the asset build
// still serves the unhashed app.js.
const FALLBACK_CORE_ASSETS = [...SHELL_ASSETS, "/static/app.js"];
// Built assets the shell actually fetches. style.css and theme-init.js are
// inlined into the HTML, so precaching them would only waste quota.
const MANIFEST_PRECACHE = ["app.js"];
const STATIC_ASSET_PATHS = new Set([
  "/favicon.svg",
  "/site.webmanifest",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    loadCoreAssets().then((assets) =>
      caches.open(SHELL_CACHE).then((cache) => cache.addAll(assets)),
    ),
  );
  self.skipWaiting();
});

async function loadCoreAssets() {
  try {
    // The manifest is not content-hashed and /static/* is served immutable,
    // so a plain fetch could precache a previous deploy's filenames, which
    // are deleted by the next build. "reload" bypasses the HTTP cache.
    const response = await fetch("/static/manifest.json", { cache: "reload" });
    if (!response.ok) return FALLBACK_CORE_ASSETS;
    const manifest = await response.json();
    const hashed = MANIFEST_PRECACHE.map((name) => manifest?.[name])
      .filter((file) => typeof file === "string" && file !== "")
      .map((file) => `/static/${file}`);
    return [...SHELL_ASSETS, ...hashed];
  } catch {
    return FALLBACK_CORE_ASSETS;
  }
}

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
    event.respondWith(handleStaticAssetRequest(request));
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
      cache.put(request, response.clone());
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

async function handleStaticAssetRequest(request) {
  const cache = await caches.open(SHELL_CACHE);
  // /static/ files are content-hashed or carry an explicit ?v= version, so
  // the query is part of the cache key: a version bump must miss the old
  // entry. Precache entries for the remaining shell assets drop the ?v=
  // stamps the HTML uses (favicon, icons), so those still match by path.
  const isStatic = new URL(request.url).pathname.startsWith("/static/");
  const cached = isStatic
    ? await cache.match(request)
    : await cache.match(request, { ignoreSearch: true });
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response.ok) {
    cache.put(request, response.clone());
  }
  return response;
}
