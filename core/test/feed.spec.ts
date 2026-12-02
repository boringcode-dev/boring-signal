import { describe, expect, it } from "vitest";
import type { FeedItem } from "../domain.ts";
import {
  buildFeedEntries,
  escapeXml,
  feedEtag,
  feedLinkHeader,
  feedUrl,
  isFeedNotModified,
  itemPermalink,
  renderFeed,
  sanitizeXmlText,
  type FeedOptions,
} from "../feed.ts";

function item(overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    source: "hackernews",
    externalId: "123",
    title: "Example story",
    url: "https://example.com/story",
    sourceRank: 1,
    metadata: {},
    publishedAt: "2026-12-01T00:00:00.000Z",
    fetchedAt: "2026-12-01T01:00:00.000Z",
    ...overrides,
  };
}

const options: FeedOptions = {
  origin: "https://signal.example",
  updatedAt: "2026-12-01T01:00:00.000Z",
};

/** Every `&` in the document must start a character reference — otherwise
 * the XML is not well-formed. */
function hasBareAmpersand(xml: string): boolean {
  return /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(xml);
}

describe("sanitizeXmlText", () => {
  it("strips C0 control characters but keeps tab, newline, and carriage return", () => {
    const raw = [
      "a",
      String.fromCharCode(0x00),
      "b",
      String.fromCharCode(0x07),
      "c\td\ne\rf",
    ].join("");
    expect(sanitizeXmlText(raw)).toBe("abc\td\ne\rf");
  });

  it("strips noncharacters and lone surrogates but keeps astral characters", () => {
    expect(sanitizeXmlText(`x${String.fromCharCode(0xfffe)}y`)).toBe("xy");
    expect(sanitizeXmlText(`x${String.fromCharCode(0xd800)}y`)).toBe("xy");
    expect(sanitizeXmlText("emoji 😀 stays")).toBe("emoji 😀 stays");
  });
});

describe("escapeXml", () => {
  it("escapes markup-significant characters", () => {
    expect(escapeXml(`Tom & Jerry's "quotes" <b>`)).toBe(
      "Tom &amp; Jerry&apos;s &quot;quotes&quot; &lt;b&gt;",
    );
  });
});

describe("itemPermalink", () => {
  it("builds an absolute, origin-relative permalink", () => {
    expect(itemPermalink("https://signal.example/", "hackernews", "123")).toBe(
      "https://signal.example/item/hackernews/123",
    );
  });

  it("keeps GitHub owner/repo slashes readable and encodes other ids", () => {
    expect(
      itemPermalink("https://signal.example", "github", "facebook/react"),
    ).toBe("https://signal.example/item/github/facebook/react");
    expect(
      itemPermalink("https://signal.example", "huggingface", "2501.00001 v2"),
    ).toBe("https://signal.example/item/huggingface/2501.00001%20v2");
  });
});

describe("feedUrl", () => {
  it("ignores a trailing origin slash and follows the format extension", () => {
    expect(feedUrl("https://signal.example/", "rss")).toBe(
      "https://signal.example/feed.xml",
    );
    expect(feedUrl("https://signal.example", "atom", "github")).toBe(
      "https://signal.example/feed/github.atom",
    );
    expect(feedUrl("https://signal.example", "json")).toBe(
      "https://signal.example/feed.json",
    );
  });
});

describe("buildFeedEntries", () => {
  it("keeps GUIDs stable across refreshes even as item data changes", () => {
    const first = buildFeedEntries([item({ score: 10 })], options)[0]!;
    const second = buildFeedEntries(
      [
        item({
          score: 99,
          title: "Edited title",
          fetchedAt: "2026-12-02T09:00:00.000Z",
        }),
      ],
      options,
    )[0]!;
    expect(first.id).toBe("https://signal.example/item/hackernews/123");
    expect(second.id).toBe(first.id);
    expect(second.permalink).toBe(first.permalink);
    expect(first.url).toBe("https://example.com/story");
  });
});

describe("RSS 2.0", () => {
  it("renders a well-formed channel with stable GUIDs and escaped text", () => {
    const tricky = item({
      title: `Rust & "async" <futures> aren't magic`,
      summary: `Summary with NUL${String.fromCharCode(0)} and BEL${String.fromCharCode(7)} plus 😀 & <b>.`,
      author: "Jane & John",
      commentsUrl: "https://news.ycombinator.com/item?id=123&x=1",
    });
    const rss = renderFeed("rss", options, [tricky]);

    expect(rss.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(rss).toContain('<rss version="2.0"');
    expect(rss).toContain('xmlns:atom="http://www.w3.org/2005/Atom"');
    expect(rss).toContain(
      "Rust &amp; &quot;async&quot; &lt;futures&gt; aren&apos;t magic",
    );
    expect(rss).toContain(
      '<guid isPermaLink="true">https://signal.example/item/hackernews/123</guid>',
    );
    expect(rss).toContain(
      "<comments>https://news.ycombinator.com/item?id=123&amp;x=1</comments>",
    );
    // RSS descriptions are HTML; plain text is HTML-escaped and then
    // XML-escaped (the usual double escape), so `<b>` renders literally.
    expect(rss).toContain(
      "<description>Summary with NUL and BEL plus 😀 &amp;amp; &amp;lt;b&amp;gt;.</description>",
    );
    expect(rss).toContain("😀");
    expect(rss).not.toContain(String.fromCharCode(0));
    expect(rss).not.toContain(String.fromCharCode(7));
    expect(hasBareAmpersand(rss)).toBe(false);
    expect((rss.match(/<item>/g) ?? []).length).toBe(1);
    expect((rss.match(/<\/item>/g) ?? []).length).toBe(1);
  });

  it("uses the source label and per-source self URL", () => {
    const rss = renderFeed(
      "rss",
      { ...options, source: "hackernews", sourceLabel: "Hacker News" },
      [item()],
    );
    expect(rss).toContain("<title>signal. — Hacker News</title>");
    expect(rss).toContain(
      '<atom:link href="https://signal.example/feed/hackernews.xml" rel="self"',
    );
  });

  it("advertises a WebSub hub only when one is configured", () => {
    const withHub = renderFeed(
      "rss",
      { ...options, hubUrl: "https://hub.example/" },
      [item()],
    );
    expect(withHub).toContain(
      '<atom:link href="https://hub.example/" rel="hub"/>',
    );
    const withoutHub = renderFeed("rss", options, [item()]);
    expect(withoutHub).not.toContain('rel="hub"');
  });
});

describe("Atom", () => {
  it("renders RFC 4287 feed and entry metadata", () => {
    const atom = renderFeed("atom", options, [item()]);
    expect(atom).toContain('<feed xmlns="http://www.w3.org/2005/Atom"');
    expect(atom).toContain("<id>https://signal.example/feed.atom</id>");
    expect(atom).toContain("<updated>2026-12-01T01:00:00.000Z</updated>");
    expect(atom).toContain(
      '<link rel="alternate" type="text/html" href="https://example.com/story"/>',
    );
    expect(atom).toContain(
      "<id>https://signal.example/item/hackernews/123</id>",
    );
    expect(atom).toContain(
      "<published>2026-12-01T00:00:00.000Z</published>",
    );
    expect(hasBareAmpersand(atom)).toBe(false);
  });

  it("advertises a WebSub hub only when one is configured", () => {
    const withHub = renderFeed(
      "atom",
      { ...options, hubUrl: "https://hub.example/" },
      [item()],
    );
    expect(withHub).toContain(
      '<link rel="hub" href="https://hub.example/"/>',
    );
    expect(renderFeed("atom", options, [item()])).not.toContain('rel="hub"');
  });
});

describe("JSON Feed 1.1", () => {
  it("renders a parseable feed with stable ids and absolute URLs", () => {
    const json = JSON.parse(renderFeed("json", options, [item()])) as {
      version: string;
      feed_url: string;
      home_page_url: string;
      items: Array<Record<string, unknown>>;
    };
    expect(json.version).toBe("https://jsonfeed.org/version/1.1");
    expect(json.feed_url).toBe("https://signal.example/feed.json");
    expect(json.home_page_url).toBe("https://signal.example/");
    expect(json.items).toHaveLength(1);
    expect(json.items[0]!.id).toBe(
      "https://signal.example/item/hackernews/123",
    );
    expect(json.items[0]!.url).toBe("https://example.com/story");
    expect(json.items[0]!._signal).toMatchObject({
      source: "hackernews",
      permalink: "https://signal.example/item/hackernews/123",
    });
  });

  it("advertises a WebSub hub through the _websub extension", () => {
    const withHub = JSON.parse(
      renderFeed("json", { ...options, hubUrl: "https://hub.example/" }, [
        item(),
      ]),
    ) as { _websub?: { hub: string } };
    expect(withHub._websub).toEqual({ hub: "https://hub.example/" });
    const withoutHub = JSON.parse(
      renderFeed("json", options, [item()]),
    ) as Record<string, unknown>;
    expect(withoutHub._websub).toBeUndefined();
  });

  it("satisfies the 1.1 required structure, including for a minimal item", () => {
    const minimal = item({
      summary: undefined,
      author: undefined,
      commentsUrl: undefined,
      score: undefined,
    });
    const feed = JSON.parse(renderFeed("json", options, [minimal])) as {
      version: string;
      title: string;
      home_page_url: string;
      feed_url: string;
      items: Array<{ id: string; url: string }>;
    };
    expect(feed.version).toBe("https://jsonfeed.org/version/1.1");
    expect(typeof feed.title).toBe("string");
    expect(() => new URL(feed.home_page_url)).not.toThrow();
    expect(() => new URL(feed.feed_url)).not.toThrow();
    for (const entry of feed.items) {
      expect(typeof entry.id).toBe("string");
      expect(entry.id.length).toBeGreaterThan(0);
      expect(() => new URL(entry.url)).not.toThrow();
    }
  });

  it("uses per-source URLs", () => {
    const json = JSON.parse(
      renderFeed(
        "json",
        { ...options, source: "hackernews", sourceLabel: "Hacker News" },
        [item()],
      ),
    ) as { feed_url: string; title: string };
    expect(json.feed_url).toBe("https://signal.example/feed/hackernews.json");
    expect(json.title).toBe("signal. — Hacker News");
  });
});

describe("feedEtag", () => {
  const base = {
    format: "rss" as const,
    source: "",
    lastSuccessAt: "2026-12-01T00:00:00.000Z",
    appVersion: "1.0.0",
  };

  it("is deterministic for the same inputs", () => {
    expect(feedEtag(base)).toBe(feedEtag({ ...base }));
  });

  it("changes when the refresh stamp, version, or hub changes", () => {
    expect(feedEtag(base)).not.toBe(
      feedEtag({ ...base, lastSuccessAt: "2026-12-01T01:00:00.000Z" }),
    );
    expect(feedEtag(base)).not.toBe(
      feedEtag({ ...base, appVersion: "1.0.1" }),
    );
    expect(feedEtag(base)).not.toBe(
      feedEtag({ ...base, hubUrl: "https://hub.example/" }),
    );
  });
});

describe("isFeedNotModified", () => {
  const etag = feedEtag({
    format: "rss",
    lastSuccessAt: "2026-12-01T01:00:00.000Z",
    appVersion: "1.0.0",
  });
  const lastModified = "2026-12-01T01:00:00.000Z";

  it("matches If-None-Match values, lists, and the wildcard", () => {
    expect(
      isFeedNotModified(
        new Headers({ "If-None-Match": etag }),
        etag,
        lastModified,
      ),
    ).toBe(true);
    expect(
      isFeedNotModified(
        new Headers({ "If-None-Match": `"other", ${etag}` }),
        etag,
        lastModified,
      ),
    ).toBe(true);
    expect(
      isFeedNotModified(new Headers({ "If-None-Match": "*" }), etag, lastModified),
    ).toBe(true);
    expect(
      isFeedNotModified(
        new Headers({ "If-None-Match": '"other"' }),
        etag,
        lastModified,
      ),
    ).toBe(false);
  });

  it("treats weak and strong tags as equivalent", () => {
    expect(
      isFeedNotModified(
        new Headers({ "If-None-Match": 'W/"abc"' }),
        '"abc"',
        undefined,
      ),
    ).toBe(true);
  });

  it("falls back to If-Modified-Since only without If-None-Match", () => {
    const since = new Date(lastModified).toUTCString();
    expect(
      isFeedNotModified(
        new Headers({ "If-Modified-Since": since }),
        etag,
        lastModified,
      ),
    ).toBe(true);
    expect(
      isFeedNotModified(
        new Headers({
          "If-Modified-Since": new Date(
            Date.parse(lastModified) - 60_000,
          ).toUTCString(),
        }),
        etag,
        lastModified,
      ),
    ).toBe(false);
    // If-None-Match takes precedence, even when it does not match.
    expect(
      isFeedNotModified(
        new Headers({
          "If-None-Match": '"other"',
          "If-Modified-Since": since,
        }),
        etag,
        lastModified,
      ),
    ).toBe(false);
  });

  it("is not modified when there is nothing to compare", () => {
    expect(isFeedNotModified(new Headers(), etag, undefined)).toBe(false);
  });
});

describe("feedLinkHeader", () => {
  it("advertises self and hub links", () => {
    expect(
      feedLinkHeader("https://signal.example/feed.xml", "https://hub.example/"),
    ).toBe(
      '<https://signal.example/feed.xml>; rel="self", <https://hub.example/>; rel="hub"',
    );
    expect(feedLinkHeader("https://signal.example/feed.xml")).toBe(
      '<https://signal.example/feed.xml>; rel="self"',
    );
  });
});
