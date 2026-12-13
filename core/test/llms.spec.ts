import { describe, expect, it } from "vitest";
import { buildLlmsTxt } from "../llms.ts";

describe("buildLlmsTxt", () => {
  const text = buildLlmsTxt({
    origin: "https://signal.example",
    serverVersion: "1.2.3",
  });

  it("documents endpoints on the serving origin", () => {
    expect(text).toContain("https://signal.example/api/items");
    expect(text).toContain("https://signal.example/api/notifications");
    expect(text).toContain("https://signal.example/api/summary");
    expect(text).toContain("cached=1");
    expect(text).toContain("https://signal.example/feed.xml");
    expect(text).toContain("https://signal.example/feed.atom");
    expect(text).toContain("https://signal.example/feed.json");
    expect(text).toContain("/item/<source>/<external_id>");
    expect(text).toContain("https://signal.example/mcp");
    expect(text).toContain("https://signal.example/llms.txt");
    expect(text).toContain("- [Site](https://signal.example/)");
    expect(text).toContain("- [MCP endpoint](https://signal.example/mcp)");
    expect(text).toContain("- [llms.txt](https://signal.example/llms.txt)");
    expect(text).toContain("Server version: 1.2.3");
  });

  it("documents the MCP tool surface and rate limits", () => {
    expect(text).toContain("search_items");
    expect(text).toContain("get_item");
    expect(text).toContain("list_sources");
    expect(text).toContain("60 requests per minute");
    expect(text).toContain("10 generation requests per minute");
    expect(text).toContain("2026-07-28");
  });

  it("states that only stored items are served", () => {
    expect(text).toContain("never fetched");
    expect(text).toContain("arbitrary URL");
  });

  it("normalizes a trailing slash on the origin", () => {
    const withSlash = buildLlmsTxt({
      origin: "https://signal.example/",
      serverVersion: "dev",
    });
    expect(withSlash).not.toContain("https://signal.example//api/items");
    expect(withSlash).toContain("https://signal.example/api/items");
  });
});
