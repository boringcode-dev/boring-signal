import { describe, expect, it } from "vitest";
import {
  discoverFeedLinks,
  feedSiteUrlFromUrl,
  feedTitleFromUrl,
  looksLikeFeedDocument,
  normalizeFeedTitle,
  normalizeFeedUrl,
  parseOpmlFeeds,
} from "../feeds.ts";
import {
  DISCOVERY_HTML_FIXTURE,
  OPML_FIXTURE,
  RSS2_FIXTURE,
  ATOM_FIXTURE,
} from "./fixtures/feeds.ts";

describe("normalizeFeedUrl", () => {
  it("accepts public http(s) feed URLs", () => {
    expect(normalizeFeedUrl("https://blog.example.com/feed.xml")).toBe(
      "https://blog.example.com/feed.xml",
    );
    expect(normalizeFeedUrl("http://example.com/rss")).toBe(
      "http://example.com/rss",
    );
  });

  it("rejects non-http schemes, credentials, odd ports, and private hosts", () => {
    expect(normalizeFeedUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeFeedUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeFeedUrl("https://user:pass@example.com/feed")).toBeNull();
    expect(normalizeFeedUrl("https://example.com:8443/feed")).toBeNull();
    expect(normalizeFeedUrl("http://localhost/feed")).toBeNull();
    expect(normalizeFeedUrl("http://127.0.0.1/feed")).toBeNull();
    expect(normalizeFeedUrl("http://192.168.1.10/feed")).toBeNull();
    expect(normalizeFeedUrl("")).toBeNull();
  });
});

describe("feed metadata helpers", () => {
  it("derives a display title and site URL from a feed URL", () => {
    expect(feedTitleFromUrl("https://www.example.com/feed.xml")).toBe(
      "example.com",
    );
    expect(feedSiteUrlFromUrl("https://example.com/blog/feed.xml")).toBe(
      "https://example.com",
    );
  });

  it("normalizes user-provided titles", () => {
    expect(normalizeFeedTitle("  My feed  ")).toBe("My feed");
    expect(normalizeFeedTitle(42)).toBe("");
    expect(normalizeFeedTitle("x".repeat(500))).toHaveLength(160);
  });
});

describe("parseOpmlFeeds", () => {
  it("extracts nested outlines, dedupes URLs, and skips invalid entries", () => {
    const feeds = parseOpmlFeeds(OPML_FIXTURE);
    expect(feeds).toEqual([
      { url: "https://a.example.com/feed.xml", title: "Blog A" },
      { url: "http://b.example.com/rss", title: "Blog B" },
    ]);
  });

  it("falls back to the feed host when the outline has no title", () => {
    const feeds = parseOpmlFeeds(
      `<opml version="2.0"><body><outline type="rss" xmlUrl="https://www.untitled.example.com/rss"/></body></opml>`,
    );
    expect(feeds).toEqual([
      { url: "https://www.untitled.example.com/rss", title: "untitled.example.com" },
    ]);
  });

  it("throws on documents that are not OPML", () => {
    expect(() => parseOpmlFeeds("<html><body>nope</body></html>")).toThrow(
      /invalid OPML/,
    );
    expect(() => parseOpmlFeeds("not xml at all")).toThrow(/invalid OPML/);
  });
});

describe("discoverFeedLinks", () => {
  it("finds alternate feed links, resolves relative URLs, and prefers RSS", () => {
    const feeds = discoverFeedLinks(
      DISCOVERY_HTML_FIXTURE,
      "https://site.example.com/blog/post",
    );
    // The JSON Feed link in the fixture is deliberately ignored: the
    // RssSource adapter parses XML feeds only.
    expect(feeds).toEqual([
      {
        url: "https://site.example.com/rss.xml",
        title: "Main RSS",
        type: "rss",
      },
      {
        url: "https://site.example.com/atom.xml",
        title: "Atom",
        type: "atom",
      },
    ]);
  });

  it("returns nothing when the page advertises no feeds", () => {
    expect(
      discoverFeedLinks("<html><head><title>x</title></head></html>", "https://x.example.com/"),
    ).toEqual([]);
  });
});

describe("looksLikeFeedDocument", () => {
  it("recognizes RSS and Atom bodies regardless of content type", () => {
    expect(looksLikeFeedDocument("text/html", RSS2_FIXTURE)).toBe(true);
    expect(looksLikeFeedDocument("application/octet-stream", ATOM_FIXTURE)).toBe(
      true,
    );
    expect(
      looksLikeFeedDocument(
        "application/rss+xml",
        "anything at all",
      ),
    ).toBe(true);
  });

  it("rejects HTML, JSON, RSS 1.0, and sitemaps", () => {
    expect(
      looksLikeFeedDocument(
        "application/json",
        '{"version":"https://jsonfeed.org/version/1.1","items":[]}',
      ),
    ).toBe(false);
    expect(looksLikeFeedDocument("text/html", DISCOVERY_HTML_FIXTURE)).toBe(
      false,
    );
    // The parser handles RSS 2.0 and Atom only, so detection must agree.
    expect(
      looksLikeFeedDocument(
        "application/xml",
        '<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF>',
      ),
    ).toBe(false);
    expect(
      looksLikeFeedDocument(
        "application/xml",
        '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
      ),
    ).toBe(false);
  });
});
