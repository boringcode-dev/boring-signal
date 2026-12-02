import { describe, expect, it } from "vitest";
import type { FeedRecord } from "../domain.ts";
import { build } from "../sources/index.ts";

function feed(overrides: Partial<FeedRecord> = {}): FeedRecord {
  return {
    id: 1,
    url: "https://blog.example.com/feed.xml",
    title: "Example Blog",
    siteUrl: "https://blog.example.com/",
    enabled: true,
    ...overrides,
  };
}

describe("build", () => {
  it("registers only the built-in sources when no feeds are configured", () => {
    expect(build().map((source) => source.key())).toEqual([
      "hackernews",
      "github",
      "huggingface",
    ]);
  });

  it("appends one source per enabled user feed", () => {
    const sources = build([
      feed({ id: 4, title: "" }),
      feed({
        id: 9,
        title: "Second Blog",
        url: "https://second.example.com/rss",
        siteUrl: "",
      }),
    ]);
    expect(sources.map((source) => source.key())).toEqual([
      "hackernews",
      "github",
      "huggingface",
      "feed:4",
      "feed:9",
    ]);
    expect(sources[3]!.label()).toBe("blog.example.com");
    expect(sources[4]!.label()).toBe("Second Blog");
    expect(sources[4]!.homepageUrl()).toBe("https://second.example.com");
  });

  it("keeps disabled feeds stored but out of the registry", () => {
    const sources = build([feed({ id: 2, enabled: false })]);
    expect(sources.map((source) => source.key())).toEqual([
      "hackernews",
      "github",
      "huggingface",
    ]);
  });

  it("gives feed sources the fetchResult conditional-fetch hook", () => {
    const [, , , feedSource] = build([feed()]);
    expect(feedSource!.fetchResult).toBeTypeOf("function");
  });
});
