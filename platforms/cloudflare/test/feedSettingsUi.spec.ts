// Behavioral coverage for Settings → Sources (issue #39): the real rendered
// home shell is loaded into jsdom, app.js is evaluated against it, and the
// actual click/change handlers are driven with a stubbed fetch. A hostile
// feed title is pushed through both the server-embedded source registry and
// the client-rendered feed rows / filter bar to prove the sinks escape it.

import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { renderIndexPage, type SourceRegistryEntry } from "../../../core/render.ts";

const APP_JS = readFileSync(
  new URL("../../../web-static/static/app.js", import.meta.url),
  "utf8",
);
const STATUS_JS = readFileSync(
  new URL("../../../web-static/static/status.js", import.meta.url),
  "utf8",
);

const HOSTILE_TITLE = '<img src=x onerror="window.__feedXss = true">';

interface FeedJson {
  id: number;
  source: string;
  url: string;
  title: string;
  site_url: string;
  enabled: boolean;
  last_fetched_at: string | null;
  last_error: string | null;
}

interface ApiCall {
  url: string;
  method: string;
  body?: unknown;
  rawBody?: string;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

class FakeApi {
  feeds: FeedJson[] = [];
  readonly calls: ApiCall[] = [];
  addRefreshQueued = true;
  syncBlob: unknown = null;
  private nextId = 1;

  fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    const rawBody = typeof init.body === "string" ? init.body : undefined;
    this.calls.push({
      url,
      method,
      ...(rawBody !== undefined ? { rawBody } : {}),
    });

    if (url === "/api/state" && method === "GET") {
      return jsonResponse(
        this.syncBlob ? { found: true, blob: this.syncBlob } : { found: false },
      );
    }
    if (url === "/api/feeds" && method === "GET") {
      return jsonResponse({ cap: 20, feeds: this.feeds });
    }
    if (url === "/api/feeds/discover") {
      return jsonResponse({
        feeds: [
          {
            url: "https://discovered.example.com/feed.xml",
            title: "",
            type: "rss",
          },
        ],
      });
    }
    if (url === "/api/feeds" && method === "POST") {
      const parsed = rawBody ? JSON.parse(rawBody) : {};
      const id = this.nextId++;
      const feed: FeedJson = {
        id,
        source: `feed:${id}`,
        url: String(parsed.url ?? ""),
        title: HOSTILE_TITLE,
        site_url: "",
        enabled: true,
        last_fetched_at: null,
        last_error: null,
      };
      this.feeds.push(feed);
      return jsonResponse(
        { feed, refresh_enqueued: this.addRefreshQueued },
        201,
      );
    }
    if (url === "/api/feeds/opml" && method === "POST") {
      const id = this.nextId++;
      const feed: FeedJson = {
        id,
        source: `feed:${id}`,
        url: "https://opml.example.com/rss",
        title: HOSTILE_TITLE,
        site_url: "",
        enabled: true,
        last_fetched_at: null,
        last_error: null,
      };
      this.feeds.push(feed);
      return jsonResponse({
        added: 1,
        duplicates: 1,
        skipped: 0,
        cap: 20,
        refresh_enqueued: 1,
        feeds: this.feeds,
      });
    }
    if (method === "DELETE" && /^\/api\/feeds\/\d+$/.test(url)) {
      const id = Number(url.split("/").pop());
      this.feeds = this.feeds.filter((feed) => feed.id !== id);
      return jsonResponse({ ok: true, id });
    }
    if (url.startsWith("/api/items")) {
      return jsonResponse({ items: [], has_next: false });
    }
    return jsonResponse({});
  };
}

interface Harness {
  window: any;
  document: any;
  api: FakeApi;
}

function makeHarness(
  api: FakeApi,
  sourceRegistry: SourceRegistryEntry[] = [],
  storedSources?: string[],
  storage: Record<string, string> = {},
): Harness {
  const html = renderIndexPage({
    cards: [],
    errors: [],
    sourceFilters: [],
    sourceRegistry,
    currentSource: "all",
    searchQuery: "",
    searchOpen: false,
    emptyMessage: "No items yet.",
    pageSize: 12,
    hasNext: false,
    currentYear: 2026,
    canonicalUrl: "https://signal.test/",
    socialImageUrl: "https://signal.test/og.png",
    appVersion: "test",
    inlineCss: ":root{}",
    themeInitScript: "",
    nonce: "test-nonce",
  });
  const dom = new JSDOM(html, {
    url: "https://signal.test/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  if (storedSources) {
    window.localStorage.setItem("signal.sources", JSON.stringify(storedSources));
  }
  window.fetch = api.fetch;
  window.confirm = () => true;
  window.matchMedia = () => ({
    matches: false,
    media: "",
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });
  window.Element.prototype.scrollTo = () => {};
  window.Element.prototype.animate = () => ({
    cancel() {},
    finished: Promise.resolve(),
    addEventListener() {},
    removeEventListener() {},
  });
  window.scrollTo = () => {};
  for (const [key, value] of Object.entries(storage)) {
    window.localStorage.setItem(key, value);
  }
  // Evaluates this repository's own app.js inside the throwaway jsdom DOM
  // (test scaffolding, not untrusted input); jsdom is not involved in
  // production.
  window.eval(APP_JS);
  return { window, document: window.document, api };
}

function openReadingSettings(harness: Harness): void {
  harness.document.querySelector("[data-source-config-open]").click();
  harness.document.querySelector('[data-config-tab="reading"]').click();
}

function itemsSortParam(callUrl: string): string | null {
  try {
    const url = new URL(callUrl);
    return url.pathname === "/api/items" ? url.searchParams.get("sort") : null;
  } catch {
    return null;
  }
}

async function waitFor(
  window: any,
  predicate: () => boolean,
  description: string,
): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${description}`);
}

function openSettings(harness: Harness): void {
  harness.document.querySelector("[data-source-config-open]").click();
  harness.document.querySelector('[data-config-tab="sources"]').click();
}

function assertNoInjectedImage(scope: any): void {
  expect(scope.querySelector("img[onerror]")).toBeNull();
  expect(scope.querySelector('img[src="x"]')).toBeNull();
}

function seededFeed(id: number, title: string): FeedJson {
  return {
    id,
    source: `feed:${id}`,
    url: `https://feed${id}.example.com/rss`,
    title,
    site_url: "",
    enabled: true,
    last_fetched_at: "2026-12-02T00:00:00.000Z",
    last_error: null,
  };
}

describe("Settings → Sources feed management", () => {
  let activeWindow: { close(): void } | null = null;

  afterEach(() => {
    activeWindow?.close();
    activeWindow = null;
  });

  it("adds a site URL through discovery and renders the hostile title as text", async () => {
    const api = new FakeApi();
    const harness = makeHarness(api);
    activeWindow = harness.window;
    openSettings(harness);

    await waitFor(
      harness.window,
      () =>
        harness.document.querySelector("[data-feed-list]")?.textContent
          ?.includes("No custom feeds yet") === true,
      "feeds panel to load",
    );

    const input = harness.document.querySelector("[data-feed-url-input]");
    input.value = "https://site.example.com/blog";
    harness.document.querySelector("[data-feed-add-button]").click();

    await waitFor(
      harness.window,
      () => harness.document.querySelectorAll("[data-feed-row]").length === 1,
      "the new feed row",
    );

    const discoverCall = api.calls.find((call) => call.url === "/api/feeds/discover");
    expect(JSON.parse(discoverCall!.rawBody!)).toEqual({
      url: "https://site.example.com/blog",
    });
    const createCall = api.calls.find(
      (call) => call.url === "/api/feeds" && call.method === "POST",
    );
    expect(JSON.parse(createCall!.rawBody!)).toEqual({
      url: "https://discovered.example.com/feed.xml",
    });

    const row = harness.document.querySelector("[data-feed-row]");
    expect(row.textContent).toContain(HOSTILE_TITLE);
    expect(
      row.querySelector("img.source-icon-image--feed").getAttribute("src"),
    ).toBe("https://discovered.example.com/favicon.ico");
    // Status is a compact inline meta, not a second line of copy.
    expect(row.querySelector(".feed-row-meta").textContent).toContain("New");
    expect(row.querySelector(".config-option-copy")).toBeNull();
    assertNoInjectedImage(row);
    expect(harness.window.__feedXss).toBeUndefined();

    await waitFor(
      harness.window,
      () => harness.document.querySelector('[data-filter="feed:1"]') !== null,
      "the feed filter button",
    );
    assertNoInjectedImage(
      harness.document.querySelector("[data-filter-nav]"),
    );
    expect(harness.window.__feedXss).toBeUndefined();
    expect(
      harness.document.querySelector("[data-feed-manage-status]").textContent,
    ).toContain("refresh is queued");
  });

  it("says the feed refreshes on the next hourly run when enqueueing failed", async () => {
    const api = new FakeApi();
    api.addRefreshQueued = false;
    const harness = makeHarness(api);
    activeWindow = harness.window;
    openSettings(harness);
    await waitFor(
      harness.window,
      () => harness.document.querySelector("[data-feed-list]") !== null,
      "feeds panel",
    );

    harness.document.querySelector("[data-feed-url-input]").value =
      "https://site.example.com/blog";
    harness.document.querySelector("[data-feed-add-button]").click();

    await waitFor(
      harness.window,
      () =>
        harness.document
          .querySelector("[data-feed-manage-status]")
          .textContent.includes("next hourly run"),
      "the enqueue-failure message",
    );
  });

  it("imports OPML through the file input and reports the counts", async () => {
    const api = new FakeApi();
    const harness = makeHarness(api);
    activeWindow = harness.window;
    openSettings(harness);
    await waitFor(
      harness.window,
      () => harness.document.querySelector("[data-feed-list]") !== null,
      "feeds panel",
    );

    const opml = '<opml version="2.0"><body><outline xmlUrl="https://opml.example.com/rss"/></body></opml>';
    const fileInput = harness.document.querySelector("[data-feed-opml-input]");
    Object.defineProperty(fileInput, "files", {
      configurable: true,
      value: [{ size: opml.length, text: async () => opml }],
    });
    fileInput.dispatchEvent(new harness.window.Event("change"));

    await waitFor(
      harness.window,
      () => harness.document.querySelectorAll("[data-feed-row]").length === 1,
      "the imported feed row",
    );
    const opmlCall = api.calls.find((call) => call.url === "/api/feeds/opml");
    expect(opmlCall?.rawBody).toBe(opml);
    const status = harness.document.querySelector(
      "[data-feed-manage-status]",
    ).textContent;
    expect(status).toContain("Imported 1 feed");
    expect(status).toContain("1 already added");

    const row = harness.document.querySelector("[data-feed-row]");
    expect(row.textContent).toContain(HOSTILE_TITLE);
    expect(
      row.querySelector("img.source-icon-image--feed").getAttribute("src"),
    ).toBe("https://opml.example.com/favicon.ico");
    // Status is a compact inline meta, not a second line of copy.
    expect(row.querySelector(".feed-row-meta").textContent).toContain("New");
    expect(row.querySelector(".config-option-copy")).toBeNull();
    assertNoInjectedImage(row);
    expect(harness.window.__feedXss).toBeUndefined();
  });

  it("removes a feed after confirmation and drops its filter", async () => {
    const api = new FakeApi();
    const harness = makeHarness(api);
    activeWindow = harness.window;
    api.feeds.push({
      id: 5,
      source: "feed:5",
      url: "https://remove.example.com/rss",
      title: "Remove Me",
      site_url: "",
      enabled: true,
      last_fetched_at: "2026-12-02T00:00:00.000Z",
      last_error: null,
    });
    openSettings(harness);
    await waitFor(
      harness.window,
      () => harness.document.querySelectorAll("[data-feed-row]").length === 1,
      "the existing feed row",
    );

    let confirmed = "";
    harness.window.confirm = (message: string) => {
      confirmed = message;
      return true;
    };
    harness.document.querySelector("[data-feed-remove]").click();

    await waitFor(
      harness.window,
      () =>
        api.calls.some(
          (call) => call.url === "/api/feeds/5" && call.method === "DELETE",
        ),
      "the delete request",
    );
    await waitFor(
      harness.window,
      () => harness.document.querySelectorAll("[data-feed-row]").length === 0,
      "the row to disappear",
    );
    expect(confirmed).toContain("Remove Me");
    await waitFor(
      harness.window,
      () => harness.document.querySelector('[data-filter="feed:5"]') === null,
      "the removed feed's filter",
    );
  });

  it("auto-selects feeds that appeared before this browser knew them", () => {
    const api = new FakeApi();
    const harness = makeHarness(
      api,
      [
        {
          key: "feed:3",
          label: "Pre-existing Feed",
          iconPath: "https://feed.example.com/favicon.ico",
        },
      ],
      ["hackernews", "github"],
    );
    activeWindow = harness.window;

    // The stored selection predates the feed; the filter bar and the stored
    // selection both gain it once.
    expect(
      harness.document.querySelector('[data-filter="feed:3"]'),
    ).not.toBeNull();
    expect(
      JSON.parse(harness.window.localStorage.getItem("signal.sources")),
    ).toContain("feed:3");
    // Built-ins the user hid stay hidden.
    expect(
      JSON.parse(harness.window.localStorage.getItem("signal.sources")),
    ).not.toContain("huggingface");
  });

  it("enables native drag only for mouse pointers so touch can scroll", async () => {
    const api = new FakeApi();
    api.feeds.push(seededFeed(1, "First"), seededFeed(2, "Second"));
    const harness = makeHarness(api);
    activeWindow = harness.window;
    openSettings(harness);
    await waitFor(
      harness.window,
      () => harness.document.querySelectorAll("[data-feed-row]").length === 2,
      "the two feed rows",
    );

    const handle = harness.document.querySelector('[data-feed-handle="1"]');
    const row = handle.closest("[data-feed-row]");

    const touch = new harness.window.MouseEvent("pointerdown", {
      bubbles: true,
    });
    handle.dispatchEvent(touch);
    expect(row.draggable).toBe(false);

    const mouse = new harness.window.MouseEvent("pointerdown", {
      bubbles: true,
    });
    Object.defineProperty(mouse, "pointerType", { value: "mouse" });
    handle.dispatchEvent(mouse);
    expect(row.draggable).toBe(true);

    row.dispatchEvent(
      new harness.window.MouseEvent("pointercancel", { bubbles: true }),
    );
    expect(row.draggable).toBe(false);
  });

  it("falls back through conventional favicon paths before the RSS glyph", () => {
    const api = new FakeApi();
    const harness = makeHarness(api);
    activeWindow = harness.window;
    const image = harness.document.createElement("img");
    image.className = "source-icon-image";
    image.src = "https://feed.example.com/favicon.ico";
    harness.document.body.appendChild(image);

    image.dispatchEvent(new harness.window.Event("error"));
    expect(image.getAttribute("src")).toBe(
      "https://feed.example.com/favicon.png",
    );
    image.dispatchEvent(new harness.window.Event("error"));
    expect(image.getAttribute("src")).toBe(
      "https://feed.example.com/favicon.svg",
    );
    image.dispatchEvent(new harness.window.Event("error"));
    expect(image.getAttribute("src")).toBe("/static/source-icons/rss.svg");
    // A further error must not loop.
    image.dispatchEvent(new harness.window.Event("error"));
    expect(image.getAttribute("src")).toBe("/static/source-icons/rss.svg");
  });

  it("applies the same favicon fallback on the server-rendered status page", () => {
    const dom = new JSDOM(
      '<!doctype html><html><body><a class="status-back" href="/">Back</a><img class="source-icon-image" src="https://feed.example.com/favicon.ico"></body></html>',
      { url: "https://signal.test/status", runScripts: "outside-only" },
    );
    const { window } = dom;
    activeWindow = window;
    window.eval(STATUS_JS);
    const image = window.document.querySelector("img.source-icon-image");
    image.dispatchEvent(new window.Event("error"));
    expect(image.getAttribute("src")).toBe(
      "https://feed.example.com/favicon.png",
    );
    image.dispatchEvent(new window.Event("error"));
    image.dispatchEvent(new window.Event("error"));
    expect(image.getAttribute("src")).toBe("/static/source-icons/rss.svg");
  });

  it("reorders feeds with the keyboard and persists the full order", async () => {
    const api = new FakeApi();
    api.feeds.push(seededFeed(1, "First"), seededFeed(2, "Second"));
    const harness = makeHarness(api);
    activeWindow = harness.window;
    openSettings(harness);
    await waitFor(
      harness.window,
      () => harness.document.querySelectorAll("[data-feed-row]").length === 2,
      "the two feed rows",
    );

    const handle = harness.document.querySelector('[data-feed-handle="1"]');
    handle.focus();
    handle.dispatchEvent(
      new harness.window.KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
      }),
    );

    expect(
      Array.from(harness.document.querySelectorAll("[data-feed-row]")).map(
        (row: any) => row.dataset.feedRow,
      ),
    ).toEqual(["2", "1"]);
    await waitFor(
      harness.window,
      () =>
        harness.window.localStorage.getItem("signal.feedOrder") ===
        JSON.stringify(["feed:2", "feed:1"]),
      "the locally saved order",
    );
    expect(
      api.calls.some((call) => call.url === "/api/feeds/order"),
    ).toBe(false);
    expect(
      Array.from(harness.document.querySelectorAll("[data-filter]")).map(
        (button: any) => button.dataset.filter,
      ),
    ).toEqual(["all", "hackernews", "github", "huggingface", "feed:2", "feed:1"]);
    expect(
      harness.document.querySelector("[data-feed-manage-status]").textContent,
    ).toContain("Moved First to position 2 of 2");
  });

  it("places a picked feed with a second tap", async () => {
    const api = new FakeApi();
    api.feeds.push(seededFeed(1, "First"), seededFeed(2, "Second"));
    const harness = makeHarness(api);
    activeWindow = harness.window;
    openSettings(harness);
    await waitFor(
      harness.window,
      () => harness.document.querySelectorAll("[data-feed-row]").length === 2,
      "the two feed rows",
    );

    harness.document.querySelector('[data-feed-handle="1"]').click();
    expect(
      harness.document.querySelector("[data-feed-manage-status]").textContent,
    ).toContain("Moving First");
    harness.document.querySelector('[data-feed-handle="2"]').click();

    expect(
      Array.from(harness.document.querySelectorAll("[data-feed-row]")).map(
        (row: any) => row.dataset.feedRow,
      ),
    ).toEqual(["2", "1"]);
    await waitFor(
      harness.window,
      () =>
        harness.window.localStorage.getItem("signal.feedOrder") ===
        JSON.stringify(["feed:2", "feed:1"]),
      "the locally saved order",
    );
    expect(
      api.calls.some((call) => call.url === "/api/feeds/order"),
    ).toBe(false);
  });

  it("escapes a hostile title embedded in the server source registry", async () => {
    const api = new FakeApi();
    const harness = makeHarness(api, [
      {
        key: "feed:3",
        label: HOSTILE_TITLE,
        iconPath: "/static/source-icons/rss.svg",
      },
    ]);
    activeWindow = harness.window;

    const nav = harness.document.querySelector("[data-filter-nav]");
    // Feed filters are icon-only, so the label lives in aria-label/title; it
    // must survive as an attribute value without creating markup.
    const feedButton = nav.querySelector('[data-filter="feed:3"]');
    expect(feedButton).not.toBeNull();
    expect(feedButton.getAttribute("aria-label")).toContain(HOSTILE_TITLE);
    assertNoInjectedImage(nav);
    expect(harness.window.__feedXss).toBeUndefined();
  });
});

describe("Settings → Reading momentum option", () => {
  let activeWindow: { close(): void } | null = null;

  afterEach(() => {
    activeWindow?.close();
    activeWindow = null;
  });

  it("leaves momentum off by default and keeps it out of the homepage", () => {
    const harness = makeHarness(new FakeApi());
    activeWindow = harness.window;

    expect(harness.document.querySelector("[data-sort-toggle]")).toBeNull();
    openReadingSettings(harness);
    const toggle = harness.document.querySelector(
      "[data-momentum-sort-toggle]",
    );
    expect(toggle.checked).toBe(false);
    expect(
      harness.document.documentElement.classList.contains(
        "is-momentum-enabled",
      ),
    ).toBe(false);
    expect(
      harness.api.calls.some(
        (call) => itemsSortParam(call.url) === "momentum",
      ),
    ).toBe(false);
  });

  it("sorts by momentum after enabling the Settings option", async () => {
    const api = new FakeApi();
    const harness = makeHarness(api);
    activeWindow = harness.window;
    openReadingSettings(harness);

    harness.document.querySelector("[data-momentum-sort-toggle]").checked =
      true;
    harness.document.querySelector("[data-source-config-save]").click();

    await waitFor(
      harness.window,
      () =>
        api.calls.some((call) => itemsSortParam(call.url) === "momentum"),
      "the momentum-sorted feed fetch",
    );
    expect(
      harness.window.localStorage.getItem("signal.momentumSortEnabled"),
    ).toBe("true");
    expect(
      harness.document.documentElement.classList.contains(
        "is-momentum-enabled",
      ),
    ).toBe(true);
  });

  it("adopts momentum from a synced preferences blob", async () => {
    const api = new FakeApi();
    api.syncBlob = {
      version: 1,
      bookmarks: [],
      removedBookmarks: [],
      visited: [],
      interests: "",
      notificationsSeenAt: "",
      preferences: {
        theme: "system",
        density: "current",
        sources: ["hackernews", "github", "huggingface"],
        aiPersonalizationEnabled: false,
        articlePreviewEnabled: false,
        mermaidEnabled: false,
        bookmarksEnabled: false,
        momentumSortEnabled: true,
      },
    };
    const harness = makeHarness(api, [], undefined, {
      "signal.syncKey": "a".repeat(43),
    });
    activeWindow = harness.window;

    await waitFor(
      harness.window,
      () =>
        harness.document.documentElement.classList.contains(
          "is-momentum-enabled",
        ),
      "the synced momentum UI state",
    );
    expect(
      harness.window.localStorage.getItem("signal.momentumSortEnabled"),
    ).toBe("true");
    await waitFor(
      harness.window,
      () =>
        api.calls.some((call) => itemsSortParam(call.url) === "momentum"),
      "the synced momentum-sorted fetch",
    );
  });

  it("returns to date order after disabling the Settings option", async () => {
    const api = new FakeApi();
    const harness = makeHarness(api, [], undefined, {
      "signal.momentumSortEnabled": "true",
    });
    activeWindow = harness.window;
    await waitFor(
      harness.window,
      () =>
        api.calls.some((call) => itemsSortParam(call.url) === "momentum"),
      "the initial momentum-sorted fetch",
    );
    expect(
      harness.document.documentElement.classList.contains(
        "is-momentum-enabled",
      ),
    ).toBe(true);

    api.calls.length = 0;
    openReadingSettings(harness);
    const toggle = harness.document.querySelector(
      "[data-momentum-sort-toggle]",
    );
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    harness.document.querySelector("[data-source-config-save]").click();

    await waitFor(
      harness.window,
      () =>
        api.calls.some(
          (call) =>
            call.url.includes("/api/items") && itemsSortParam(call.url) === null,
        ),
      "the date-ordered feed fetch",
    );
    expect(
      harness.window.localStorage.getItem("signal.momentumSortEnabled"),
    ).toBe("false");
    expect(
      harness.document.documentElement.classList.contains(
        "is-momentum-enabled",
      ),
    ).toBe(false);
  });
});
