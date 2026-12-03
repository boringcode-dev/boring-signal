const SHELL_CACHE = "signal-shell-v176";
const ITEMS_CACHE = "signal-items-v26";
// Saved read-later payloads (GET /api/saved) are cached here so a saved
// article opens with full text while offline. Deletions clear this cache
// through the "saved-forget" message below.
const SAVED_CACHE = "signal-saved-v1";
// Precached on install. The icon URLs keep the ?v= stamps the HTML also
// uses: they are not content-hashed by the build, and matching the exact
// request URL is what makes them available offline. The hashed app assets
// are appended from /static/manifest.json by resolveShellAssets().
const CORE_ASSETS = [
  "/",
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
// /api/items requests differ by source, query, sort, and offset; keep only
// the most recently used pages so the cache cannot grow without bound.
const ITEMS_CACHE_MAX_ENTRIES = 40;

// The build's content-hashed file names. Each deploy produces new names, so
// a successful install also drops the previous deploy's copies instead of
// letting the shell cache grow by one generation per release.
const GENERATED_ASSET_PATH =
  /^\/static\/(?:app|notifications|style|theme-init)-[0-9a-f]{10}\.(?:js|css)$/;

async function pruneStaleGeneratedAssets(cache, keepPaths) {
  const requests = await cache.keys();
  await Promise.all(
    requests
      .filter((request) => {
        const { pathname } = new URL(request.url);
        return GENERATED_ASSET_PATH.test(pathname) && !keepPaths.has(pathname);
      })
      .map((request) => cache.delete(request)),
  );
}

// The build writes hashed file names, so the precache list is read from the
// manifest at install time. Without a manifest (a source checkout that has
// not run `npm run build:assets`) the unhashed app.js is still served by the
// assets binding, so offline support keeps working in local dev.
async function resolveShellAssets() {
  try {
    const response = await fetch("/static/manifest.json", {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`manifest ${response.status}`);
    const manifest = await response.json();
    const hashed = Object.values(manifest)
      .filter((file) => typeof file === "string" && file !== "")
      .map((file) => `/static/${file}`);
    return [...CORE_ASSETS, ...hashed];
  } catch {
    return [...CORE_ASSETS, "/static/app.js"];
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const assets = await resolveShellAssets();
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(assets);
      const keepPaths = new Set(
        assets.map((url) => new URL(url, self.location.origin).pathname),
      );
      await pruneStaleGeneratedAssets(cache, keepPaths).catch(() => {});
    })(),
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

async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(
    keys.slice(0, keys.length - maxEntries).map((key) => cache.delete(key)),
  );
}

async function handleItemsRequest(request) {
  const cache = await caches.open(ITEMS_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
      await trimCache(cache, ITEMS_CACHE_MAX_ENTRIES).catch(() => {});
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

// Stale-while-revalidate for static assets: a cached copy answers
// immediately and the network refresh lands in the background, so an update
// is picked up on the next load without ever blocking this one. Hashed files
// are immutable, so they are returned from cache without a revalidation
// request at all.
function isImmutable(response) {
  return (response.headers.get("Cache-Control") || "").includes("immutable");
}

async function handleStaticAssetRequest(event) {
  const { request } = event;
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached && isImmutable(cached)) {
    return cached;
  }
  const networkUpdate = fetch(request)
    .then(async (response) => {
      if (response.ok) {
        await cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(networkUpdate);
    return cached;
  }
  const response = await networkUpdate;
  return response || new Response("", { status: 504 });
}
