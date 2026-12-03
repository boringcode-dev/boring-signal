import { describe, expect, it } from "vitest";
import { renderSitemap } from "../sitemap.ts";

describe("renderSitemap", () => {
  it("lists the home page first, then the item permalinks", () => {
    const xml = renderSitemap("https://signal.example", [
      {
        source: "hackernews",
        externalId: "123",
        lastmod: "2026-12-01T00:00:00.000Z",
      },
      { source: "github", externalId: "owner/repo" },
    ]);

    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain("<loc>https://signal.example/</loc>");
    expect(xml).toContain(
      "<loc>https://signal.example/item/hackernews/123</loc>",
    );
    expect(xml).toContain(
      "<lastmod>2026-12-01T00:00:00.000Z</lastmod>",
    );
    expect(xml).toContain(
      "<loc>https://signal.example/item/github/owner/repo</loc>",
    );
    expect(xml.match(/<url>/g)).toHaveLength(3);
    // The second entry has no timestamp, so only one <lastmod> is emitted.
    expect(xml.match(/<lastmod>/g)).toHaveLength(1);
  });

  it("normalizes a trailing slash on the origin", () => {
    const xml = renderSitemap("https://signal.example/", []);
    expect(xml).toContain("<loc>https://signal.example/</loc>");
    expect(xml).not.toContain("https://signal.example//");
  });

  it("escapes XML-significant characters in the permalink", () => {
    const xml = renderSitemap("https://signal.example", [
      { source: "feed:1", externalId: "a&b" },
    ]);
    expect(xml).toContain(
      "<loc>https://signal.example/item/feed%3A1/a%26b</loc>",
    );
  });
});
