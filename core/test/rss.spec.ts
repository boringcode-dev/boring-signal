import { describe, expect, it } from "vitest";
import type { FeedRecord } from "../domain.ts";
import {
  parseFeedDocument,
  RssSource,
  stableItemId,
} from "../sources/rss.ts";
import { ATOM_FIXTURE, RSS2_FIXTURE } from "./fixtures/feeds.ts";

function feedRecord(overrides: Partial<FeedRecord> = {}): FeedRecord {
  return {
    id: 7,
    url: "https://blog.example.com/feed.xml",
    title: "Stored title",
    siteUrl: "",
    enabled: true,
    ...overrides,
  };
}

type FetchCall = { url: string; init: RequestInit };

function fakeFetch(
  respond: (call: FetchCall) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return await respond({ url: String(input), init });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("parseFeedDocument (RSS 2.0)", () => {
  it("maps channel and item fields into FeedItems", () => {
    const parsed = parseFeedDocument(
      RSS2_FIXTURE,
      "feed:7",
      "https://blog.example.com/feed.xml",
    );
    expect(parsed.title).toBe("Example Engineering Blog");
    expect(parsed.siteUrl).toBe("https://blog.example.com/");
    expect(parsed.items).toHaveLength(2);

    const [first, second] = parsed.items;
    expect(first).toMatchObject({
      source: "feed:7",
      title: "Shipping fast & safely",
      url: "https://blog.example.com/shipping-fast",
      summary: "A short summary with a link .",
      author: "Jane Doe",
      publishedAt: "2025-06-03T12:00:00.000Z",
      commentsUrl: "https://blog.example.com/shipping-fast#comments",
      sourceRank: 1,
      metadata: {},
    });
    expect(first!.externalId).toBe(stableItemId("post-1001"));

    // A guid that is itself a URL doubles as the item link.
    expect(second).toMatchObject({
      title: "Guid-only item",
      url: "https://blog.example.com/guid-only",
      sourceRank: 2,
    });
    expect(second!.externalId).toBe(
      stableItemId("https://blog.example.com/guid-only"),
    );
  });

  it("caps a huge feed at the refresh limit", () => {
    const items = Array.from(
      { length: 90 },
      (_, i) =>
        `<item><title>Post ${i}</title><link>https://blog.example.com/${i}</link></item>`,
    ).join("");
    const parsed = parseFeedDocument(
      `<rss version="2.0"><channel><title>Big</title><link>https://blog.example.com/</link>${items}</channel></rss>`,
      "feed:1",
      "https://blog.example.com/feed.xml",
    );
    expect(parsed.items).toHaveLength(50);
    expect(parsed.items[49]!.sourceRank).toBe(50);
  });

  it("rejects documents that are neither RSS nor Atom", () => {
    expect(() =>
      parseFeedDocument(
        "<html><body>not a feed</body></html>",
        "feed:1",
        "https://example.com/",
      ),
    ).toThrow(/could not parse feed/);
  });
});

describe("parseFeedDocument (Atom)", () => {
  it("maps entries, resolves relative hrefs, and prefers the alternate link", () => {
    const parsed = parseFeedDocument(
      ATOM_FIXTURE,
      "feed:3",
      "https://atom.example.com/feed.xml",
    );
    expect(parsed.title).toBe("Atom Example");
    // rel=self sorts after rel=alternate for the feed's homepage.
    expect(parsed.siteUrl).toBe("https://atom.example.com/");

    const [first, second] = parsed.items;
    expect(first).toMatchObject({
      source: "feed:3",
      title: "Relative links resolve",
      url: "https://atom.example.com/entries/relative",
      summary: "Entry summary text",
      author: "Alice Example",
      publishedAt: "2025-06-03T12:00:00.000Z",
      sourceRank: 1,
    });
    expect(first!.externalId).toBe(
      stableItemId("tag:atom.example.com,2025:1"),
    );

    expect(second).toMatchObject({
      title: "Second entry",
      url: "https://atom.example.com/entries/second",
      summary: "Content as escaped HTML",
      publishedAt: "2025-06-01T08:30:00.000Z",
    });
  });
});

describe("RssSource.fetchResult", () => {
  it("sends the stored validators and captures new ETag/Last-Modified and feed metadata", async () => {
    const { fetchImpl, calls } = fakeFetch(
      () =>
        new Response(RSS2_FIXTURE, {
          status: 200,
          headers: {
            "content-type": "application/rss+xml",
            etag: '"v2"',
            "last-modified": "Tue, 03 Jun 2025 13:00:00 GMT",
          },
        }),
    );
    const source = new RssSource(
      feedRecord({
        etag: '"v1"',
        lastModified: "Tue, 03 Jun 2025 12:00:00 GMT",
      }),
      { fetchImpl },
    );

    const result = await source.fetchResult();
    expect(result.notModified).toBeFalsy();
    expect(result.items).toHaveLength(2);

    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("if-none-match")).toBe('"v1"');
    expect(headers.get("if-modified-since")).toBe(
      "Tue, 03 Jun 2025 12:00:00 GMT",
    );

    expect(source.label()).toBe("Stored title");
    const state = source.lastFetchState();
    expect(state).toMatchObject({
      notModified: false,
      etag: '"v2"',
      lastModified: "Tue, 03 Jun 2025 13:00:00 GMT",
      title: "Example Engineering Blog",
      siteUrl: "https://blog.example.com/",
    });
  });

  it("reports a 304 as not modified without reading a body", async () => {
    const { fetchImpl } = fakeFetch(
      () => new Response(null, { status: 304 }),
    );
    const source = new RssSource(
      feedRecord({ etag: '"same"', title: "Stored title" }),
      { fetchImpl },
    );

    const result = await source.fetchResult();
    expect(result).toEqual({ items: [], notModified: true });
    expect(source.lastFetchState()).toMatchObject({
      notModified: true,
      etag: '"same"',
    });
  });

  it("caps items at its configured maxItems", async () => {
    const body = `<rss version="2.0"><channel><title>T</title><link>https://x.example.com/</link>${Array.from(
      { length: 10 },
      (_, i) => `<item><title>${i}</title><link>https://x.example.com/${i}</link></item>`,
    ).join("")}</channel></rss>`;
    const { fetchImpl } = fakeFetch(() => new Response(body, { status: 200 }));
    const source = new RssSource(feedRecord(), { fetchImpl, maxItems: 3 });
    const result = await source.fetchResult();
    expect(result.items.map((item) => item.title)).toEqual(["0", "1", "2"]);
  });

  it("throws an HttpError on a non-OK status", async () => {
    const { fetchImpl } = fakeFetch(
      () =>
        new Response("missing", {
          status: 404,
          headers: { "content-type": "text/plain" },
        }),
    );
    const source = new RssSource(feedRecord(), { fetchImpl });
    await expect(source.fetch()).rejects.toThrow(/unexpected status 404/);
  });

  it("follows validated redirects and rejects redirects into private hosts", async () => {
    const { fetchImpl, calls } = fakeFetch(({ url }) => {
      if (url === "https://blog.example.com/feed.xml") {
        return new Response(null, {
          status: 301,
          headers: { location: "https://cdn.example.com/feed.xml" },
        });
      }
      return new Response(RSS2_FIXTURE, { status: 200 });
    });
    const source = new RssSource(feedRecord(), { fetchImpl });
    const result = await source.fetchResult();
    expect(result.items).toHaveLength(2);
    expect(calls.map((call) => call.url)).toEqual([
      "https://blog.example.com/feed.xml",
      "https://cdn.example.com/feed.xml",
    ]);

    const blocked = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:8080/feed.xml" },
        }),
    );
    const blockedSource = new RssSource(feedRecord(), {
      fetchImpl: blocked.fetchImpl,
    });
    await expect(blockedSource.fetch()).rejects.toThrow(/blocked URL/);
  });
});

describe("stableItemId", () => {
  it("is deterministic and bounded to 16 hex characters", () => {
    const longGuid = `tag:example.com,2025:${"x".repeat(500)}`;
    expect(stableItemId(longGuid)).toBe(stableItemId(longGuid));
    expect(stableItemId(longGuid)).toMatch(/^[0-9a-f]{16}$/);
    expect(stableItemId("a")).not.toBe(stableItemId("b"));
  });
});
