import { describe, expect, it } from "vitest";
import { parseFeedPath, parseItemPath } from "../feedRoutes.ts";

describe("parseFeedPath", () => {
  it("matches the combined feeds", () => {
    expect(parseFeedPath("/feed.xml")).toEqual({ format: "rss", source: "" });
    expect(parseFeedPath("/feed.atom")).toEqual({ format: "atom", source: "" });
    expect(parseFeedPath("/feed.json")).toEqual({ format: "json", source: "" });
  });

  it("matches per-source variants", () => {
    expect(parseFeedPath("/feed/hackernews.xml")).toEqual({
      format: "rss",
      source: "hackernews",
    });
    expect(parseFeedPath("/feed/github.atom")).toEqual({
      format: "atom",
      source: "github",
    });
    expect(parseFeedPath("/feed/huggingface.json")).toEqual({
      format: "json",
      source: "huggingface",
    });
    expect(parseFeedPath("/feed/hacking%2Dface.json")).toEqual({
      format: "json",
      source: "hacking-face",
    });
  });

  it("accepts user-feed keys with a colon", () => {
    expect(parseFeedPath("/feed/feed:12.xml")).toEqual({
      format: "rss",
      source: "feed:12",
    });
    expect(parseFeedPath("/feed/feed%3A12.atom")).toEqual({
      format: "atom",
      source: "feed:12",
    });
  });

  it("rejects unknown shapes and malformed source segments", () => {
    expect(parseFeedPath("/feed")).toBeNull();
    expect(parseFeedPath("/feed.rss")).toBeNull();
    expect(parseFeedPath("/feed/hackernews")).toBeNull();
    expect(parseFeedPath("/feed/a/b.xml")).toBeNull();
    expect(parseFeedPath("/feed/%2F.xml")).toBeNull();
    expect(parseFeedPath("/feed/%E0%A4%A.xml")).toBeNull();
    expect(parseFeedPath("/api/feed.xml")).toBeNull();
  });
});

describe("parseItemPath", () => {
  it("parses a simple external id", () => {
    expect(parseItemPath("/item/hackernews/123")).toEqual({
      source: "hackernews",
      externalId: "123",
    });
  });

  it("treats everything after the source as the external id", () => {
    expect(parseItemPath("/item/github/facebook/react")).toEqual({
      source: "github",
      externalId: "facebook/react",
    });
    expect(parseItemPath("/item/huggingface/2501.00001")).toEqual({
      source: "huggingface",
      externalId: "2501.00001",
    });
  });

  it("decodes percent-encoded ids and source keys", () => {
    expect(parseItemPath("/item/github/facebook%2Freact")).toEqual({
      source: "github",
      externalId: "facebook/react",
    });
    expect(parseItemPath("/item/huggingface/2501.00001%20v2")).toEqual({
      source: "huggingface",
      externalId: "2501.00001 v2",
    });
    expect(parseItemPath("/item/hacker%6Eews/42")).toEqual({
      source: "hackernews",
      externalId: "42",
    });
  });

  it("accepts user-feed keys with a colon", () => {
    expect(parseItemPath("/item/feed:12/01b09c4b680e4718")).toEqual({
      source: "feed:12",
      externalId: "01b09c4b680e4718",
    });
  });

  it("rejects malformed, unsafe, or oversized paths", () => {
    expect(parseItemPath("/item/")).toBeNull();
    expect(parseItemPath("/item/hackernews")).toBeNull();
    expect(parseItemPath("/item/hackernews/")).toBeNull();
    expect(parseItemPath("/item//123")).toBeNull();
    expect(parseItemPath("/item/hacker%2Fnews/123")).toBeNull();
    expect(parseItemPath("/item/hackernews/%E0%A4%A")).toBeNull();
    expect(parseItemPath("/item/hackernews/%00")).toBeNull();
    expect(parseItemPath("/item/hackernews/%1F")).toBeNull();
    expect(parseItemPath("/item/hackernews/..")).toBeNull();
    expect(parseItemPath("/item/hackernews/.")).toBeNull();
    expect(parseItemPath(`/item/hackernews/${"x".repeat(201)}`)).toBeNull();
    expect(parseItemPath("/items/hackernews/123")).toBeNull();
  });
});
