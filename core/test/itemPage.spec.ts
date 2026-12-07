import { describe, expect, it } from "vitest";
import type { FeedItem } from "../domain.ts";
import { buildItemJsonLd, renderItemPage } from "../itemPage.ts";

function item(overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    source: "hackernews",
    externalId: "123",
    title: "Example story",
    url: "https://example.com/story",
    summary: "A readable summary.",
    author: "jane",
    score: 321,
    commentsUrl: "https://news.ycombinator.com/item?id=123",
    publishedAt: "2026-12-01T00:00:00.000Z",
    fetchedAt: "2026-12-01T01:00:00.000Z",
    sourceRank: 1,
    metadata: { comments_count: 45 },
    ...overrides,
  };
}

function render(overrides: Partial<FeedItem> = {}): string {
  const entry = item(overrides);
  return renderItemPage({
    item: entry,
    canonicalUrl: `https://signal.example/item/${entry.source}/${entry.externalId}`,
    siteUrl: "https://signal.example",
    socialImageUrl: "https://signal.example/og-image.png?v=3",
    appVersion: "test",
    inlineCss: ":root{--bg:#000}",
    themeInitScript: "document.documentElement.dataset.theme='dark';",
    currentYear: 2026,
    sidebarSources: [
      {
        key: "hackernews",
        label: "Hacker News",
        iconPath: "/static/source-icons/hackernews.svg",
      },
    ],
    categoryRegistry: [],
    appScriptUrl: "/static/app.js",
  });
}

function extractJsonLd(html: string): Record<string, unknown> {
  const match =
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]!) as Record<string, unknown>;
}

describe("buildItemJsonLd", () => {
  it("renders the shared sidebar navigation and header actions", () => {
    const html = render();
    expect(html).toContain('class="controls-row sidebar-only"');
    expect(html).toContain('id="signal-search"');
    expect(html).toContain('data-refresh-button');
    expect(html).toContain('data-source-config-dialog');
    expect(html).toContain('src="/static/app.js"');
    expect(html).toContain('class="sidebar-footer"');
    expect(html).toContain(
      'data-source-registry="[{&quot;key&quot;:&quot;hackernews&quot;',
    );
  });

  it("describes Hacker News items as discussions", () => {
    const json = buildItemJsonLd(
      item(),
      "https://signal.example/item/hackernews/123",
      "https://signal.example",
    );
    expect(json["@context"]).toBe("https://schema.org");
    expect(json["@type"]).toBe("DiscussionForumPosting");
    expect(json.headline).toBe("Example story");
    expect(json.url).toBe("https://signal.example/item/hackernews/123");
    expect(json.datePublished).toBe("2026-12-01T00:00:00.000Z");
    expect(json.author).toEqual({ "@type": "Person", name: "jane" });
    expect(json.sameAs).toBe("https://example.com/story");
    expect(json.discussionUrl).toBe("https://news.ycombinator.com/item?id=123");
    expect(json.interactionStatistic).toEqual([
      {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/CommentAction",
        userInteractionCount: 45,
      },
      {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/LikeAction",
        userInteractionCount: 321,
      },
    ]);
  });

  it("describes GitHub and Hugging Face items as articles", () => {
    const github = buildItemJsonLd(
      item({ source: "github", externalId: "facebook/react" }),
      "https://signal.example/item/github/facebook/react",
      "https://signal.example",
    );
    expect(github["@type"]).toBe("Article");
    expect(github.discussionUrl).toBeUndefined();
    const huggingface = buildItemJsonLd(
      item({ source: "huggingface", externalId: "2501.00001" }),
      "https://signal.example/item/huggingface/2501.00001",
      "https://signal.example",
    );
    expect(huggingface["@type"]).toBe("Article");
  });
});

describe("renderItemPage", () => {
  it("renders canonical, Open Graph, and JSON-LD server-side", () => {
    const html = render();
    expect(html).toContain(
      '<link rel="canonical" href="https://signal.example/item/hackernews/123" />',
    );
    expect(html).toContain('<meta property="og:type" content="article" />');
    expect(html).toContain(
      '<meta property="og:url" content="https://signal.example/item/hackernews/123" />',
    );
    expect(html).toContain(
      '<meta property="og:title" content="Example story" />',
    );
    expect(html).toContain(
      '<link rel="alternate" type="application/rss+xml" title="signal. — RSS" href="https://signal.example/feed.xml" />',
    );
    const jsonLd = extractJsonLd(html);
    expect(jsonLd["@type"]).toBe("DiscussionForumPosting");
    expect(jsonLd.headline).toBe("Example story");
    expect(jsonLd.url).toBe("https://signal.example/item/hackernews/123");
  });

  it("escapes upstream HTML and cannot break out of the JSON-LD script", () => {
    const html = render({
      title: `</script><script>alert("x")</script> & "quotes"`,
      summary: `Summary <img src=x onerror=alert(1)> & more`,
    });
    expect(html).not.toContain("</script><script>alert");
    const jsonLd = extractJsonLd(html);
    expect(jsonLd.headline).toBe(
      `</script><script>alert("x")</script> & "quotes"`,
    );
    // The rendered heading is HTML-escaped.
    expect(html).toContain(
      "&lt;/script&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;quotes&quot;",
    );
    expect(html).toContain(
      "Summary &lt;img src=x onerror=alert(1)&gt; &amp; more",
    );
  });

  it("strips control characters from upstream text", () => {
    const html = render({
      title: `title${String.fromCharCode(0)}`,
      summary: `summary${String.fromCharCode(7)}`,
    });
    expect(html).not.toContain(String.fromCharCode(0));
    expect(html).not.toContain(String.fromCharCode(7));
  });

  it("links to the original article and stored comments", () => {
    const html = render();
    expect(html).toContain('href="https://example.com/story"');
    expect(html).toContain('href="https://news.ycombinator.com/item?id=123"');
    expect(html).toContain("Read original");
    expect(html).toContain("Comments");
  });

  it("omits links that are not public http(s) URLs", () => {
    const html = render({
      url: "javascript:alert(1)",
      commentsUrl: "javascript:alert(1)",
    });
    expect(html).not.toContain("javascript:alert(1)");
    expect(html).toContain(
      'href="https://signal.example/item/hackernews/123"',
    );
  });
});
