import { describe, expect, it } from "vitest";
import { feedTitleFromUrl, normalizeFeedUrl } from "../feeds.ts";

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
  it("derives a display title from a feed URL", () => {
    expect(feedTitleFromUrl("https://www.example.com/feed.xml")).toBe(
      "example.com",
    );
  });
});
