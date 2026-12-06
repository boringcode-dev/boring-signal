// The user-feed icon route: upstream fetch validation, D1 persistence,
// edge/browser cache headers, and the bundled fallback. The repository side
// (save/read/removal cascade) is covered in feedsRepository.spec.ts.

import { describe, expect, it } from "vitest";
import type { Source } from "../../../core/sources/index.ts";
import {
  FEED_ICON_FALLBACK_MAX_AGE_SECONDS,
  FEED_ICON_MAX_AGE_SECONDS,
  MAX_FEED_ICON_BYTES,
  fetchFeedIcon,
  handleFeedIconRequest,
  sniffFeedIconType,
  type FeedIconCache,
  type StoredFeedIcon,
} from "../src/feedIcons.ts";
import { sourceIconPath } from "../src/sourceIcons.ts";

const ICON_URL = "https://blog.example.com/favicon.ico";

function pngBytes(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
}

class FakeStore {
  icons = new Map<number, StoredFeedIcon>();
  saves = 0;
  reads = 0;

  async getFeedIcon(feedId: number): Promise<StoredFeedIcon | null> {
    this.reads += 1;
    return this.icons.get(feedId) ?? null;
  }

  async saveFeedIcon(feedId: number, icon: StoredFeedIcon): Promise<void> {
    this.saves += 1;
    this.icons.set(feedId, icon);
  }
}

class FakeCache implements FeedIconCache {
  entries = new Map<string, Response>();

  async match(request: Request): Promise<Response | null> {
    const entry = this.entries.get(request.url);
    return entry ? entry.clone() : null;
  }

  async put(request: Request, response: Response): Promise<void> {
    this.entries.set(request.url, response.clone());
  }
}

const FALLBACK_SVG = new TextEncoder().encode("<svg></svg>")
  .buffer as ArrayBuffer;

function iconOptions(overrides: {
  store: FakeStore;
  fetchImpl?: typeof fetch;
  cache?: FeedIconCache | null;
  resolveIconUrl?: (feedId: number) => Promise<string | null>;
  loadFallback?: () => Promise<ArrayBuffer>;
}) {
  return {
    store: overrides.store,
    resolveIconUrl:
      overrides.resolveIconUrl ?? (async () => ICON_URL),
    cache: overrides.cache ?? null,
    loadFallback: overrides.loadFallback ?? (async () => FALLBACK_SVG),
    fetchImpl: overrides.fetchImpl,
    userAgent: "signal-test",
  };
}

describe("sniffFeedIconType", () => {
  it("recognizes the raster formats favicons use and rejects everything else", () => {
    expect(sniffFeedIconType(pngBytes())).toBe("image/png");
    expect(
      sniffFeedIconType(new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01])),
    ).toBe("image/x-icon");
    expect(sniffFeedIconType(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(
      "image/jpeg",
    );
    expect(
      sniffFeedIconType(new TextEncoder().encode("GIF89a....")),
    ).toBe("image/gif");
    const webp = new Uint8Array(16);
    webp.set(new TextEncoder().encode("RIFF"), 0);
    webp.set(new TextEncoder().encode("WEBP"), 8);
    expect(sniffFeedIconType(webp)).toBe("image/webp");
    expect(
      sniffFeedIconType(new TextEncoder().encode("<svg></svg>")),
    ).toBeNull();
    expect(
      sniffFeedIconType(new TextEncoder().encode("<!doctype html>")),
    ).toBeNull();
  });
});

describe("fetchFeedIcon", () => {
  it("returns the bytes with the sniffed content type", async () => {
    const icon = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async () =>
        new Response(pngBytes(), {
          headers: { "content-type": "application/octet-stream" },
        }),
    });
    expect(icon?.contentType).toBe("image/png");
    expect(new Uint8Array(icon!.data)).toEqual(pngBytes());
  });

  it("falls back to /favicon.png when /favicon.ico is missing", async () => {
    const requests: string[] = [];
    const icon = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async (input) => {
        const url = String(input);
        requests.push(url);
        if (url.endsWith("/favicon.ico")) {
          return new Response("missing", { status: 404 });
        }
        return new Response(pngBytes(), {
          headers: { "content-type": "image/png" },
        });
      },
    });
    expect(icon?.contentType).toBe("image/png");
    expect(requests).toEqual([
      "https://blog.example.com/favicon.ico",
      "https://blog.example.com/favicon.png",
    ]);
  });

  it("discovers icons the site page declares when conventional paths are missing", async () => {
    const requests: string[] = [];
    const icon = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async (input) => {
        const url = String(input);
        requests.push(url);
        if (url === "https://blog.example.com/") {
          return new Response(
            `<html><head><link rel="icon" href="/static/favicon-32x32.png" type="image/png"></head></html>`,
            { headers: { "content-type": "text/html" } },
          );
        }
        if (url === "https://blog.example.com/static/favicon-32x32.png") {
          return new Response(pngBytes(), {
            headers: { "content-type": "image/png" },
          });
        }
        return new Response("missing", { status: 404 });
      },
    });
    expect(icon?.contentType).toBe("image/png");
    expect(requests).toEqual([
      "https://blog.example.com/favicon.ico",
      "https://blog.example.com/favicon.png",
      "https://blog.example.com/",
      "https://blog.example.com/static/favicon-32x32.png",
    ]);
  });

  it("resolves relative icon links and skips SVG declarations", async () => {
    const requests: string[] = [];
    const icon = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async (input) => {
        const url = String(input);
        requests.push(url);
        if (url === "https://blog.example.com/") {
          return new Response(
            `<link rel="mask-icon" href="/pinned.svg"><link rel="icon" type="image/svg+xml" href="/logo.svg"><link rel="shortcut icon" href="icon.png">`,
            { headers: { "content-type": "text/html" } },
          );
        }
        if (url === "https://blog.example.com/icon.png") {
          return new Response(pngBytes(), {
            headers: { "content-type": "image/png" },
          });
        }
        return new Response("missing", { status: 404 });
      },
    });
    expect(icon?.contentType).toBe("image/png");
    expect(requests).toEqual([
      "https://blog.example.com/favicon.ico",
      "https://blog.example.com/favicon.png",
      "https://blog.example.com/",
      "https://blog.example.com/icon.png",
    ]);
  });

  it("rejects HTML and SVG payloads even when declared as images", async () => {
    const html = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async () =>
        new Response("<html>not an icon</html>", {
          headers: { "content-type": "text/html" },
        }),
    });
    expect(html).toBeNull();

    const svg = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async () =>
        new Response("<svg><script>alert(1)</script></svg>", {
          headers: { "content-type": "image/svg+xml" },
        }),
    });
    expect(svg).toBeNull();
  });

  it("rejects non-OK responses and bodies over the size cap", async () => {
    const missing = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async () => new Response("gone", { status: 404 }),
    });
    expect(missing).toBeNull();

    const oversized = await fetchFeedIcon(ICON_URL, {
      fetchImpl: async () =>
        new Response(new Uint8Array(MAX_FEED_ICON_BYTES + 1), {
          headers: { "content-type": "image/png" },
        }),
    });
    expect(oversized).toBeNull();
  });
});

describe("handleFeedIconRequest", () => {
  it("serves a stored icon with a long browser cache without touching upstream", async () => {
    const store = new FakeStore();
    store.icons.set(7, { data: pngBytes().buffer, contentType: "image/png" });
    const response = await handleFeedIconRequest(
      7,
      iconOptions({
        store,
        fetchImpl: async () => {
          throw new Error("upstream must not be fetched");
        },
        resolveIconUrl: async () => {
          throw new Error("the feed list must not be read");
        },
      }),
    );
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      `public, max-age=${FEED_ICON_MAX_AGE_SECONDS}, immutable`,
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(pngBytes());
  });

  it("fetches once, stores in D1, and serves later requests from the edge cache", async () => {
    const store = new FakeStore();
    const cache = new FakeCache();
    let fetches = 0;
    const fetchImpl: typeof fetch = async () => {
      fetches += 1;
      return new Response(pngBytes(), {
        headers: { "content-type": "image/png" },
      });
    };

    const first = await handleFeedIconRequest(
      5,
      iconOptions({ store, cache, fetchImpl }),
    );
    expect(first.status).toBe(200);
    expect(fetches).toBe(1);
    expect(store.saves).toBe(1);

    const second = await handleFeedIconRequest(
      5,
      iconOptions({ store, cache, fetchImpl }),
    );
    expect(second.status).toBe(200);
    expect(fetches).toBe(1);
    expect(store.reads).toBe(1);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(pngBytes());
  });

  it("serves the bundled fallback with a short cache when upstream fails", async () => {
    const store = new FakeStore();
    const events: string[] = [];
    const response = await handleFeedIconRequest(5, {
      ...iconOptions({
        store,
        fetchImpl: async () => new Response("gone", { status: 404 }),
      }),
      onEvent: (event) => events.push(event),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("cache-control")).toBe(
      `public, max-age=${FEED_ICON_FALLBACK_MAX_AGE_SECONDS}`,
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array(FALLBACK_SVG),
    );
    expect(store.saves).toBe(0);
    expect(events).toContain("feed_icon_fetch_failed");
  });

  it("returns 404 for a feed the registry does not know", async () => {
    const store = new FakeStore();
    const response = await handleFeedIconRequest(
      99,
      iconOptions({ store, resolveIconUrl: async () => null }),
    );
    expect(response.status).toBe(404);
    expect(store.saves).toBe(0);
  });
});

describe("sourceIconPath", () => {
  function feedSource(key: string): Source {
    return {
      key: () => key,
      label: () => "Feed",
      homepageUrl: () => "https://blog.example.com/",
      fetch: async () => [],
    };
  }

  it("routes user-feed icons through the Worker cache", () => {
    expect(sourceIconPath(feedSource("feed:12"))).toBe("/feed-icons/12");
    expect(sourceIconPath(feedSource("feed:not-a-number"))).toBe(
      "/static/source-icons/rss.svg",
    );
    expect(sourceIconPath(feedSource("hackernews"))).toBe(
      "/static/source-icons/hackernews.svg",
    );
  });
});
