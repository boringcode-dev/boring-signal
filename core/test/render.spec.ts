import { describe, expect, it } from "vitest";
import type { CardView } from "../domain.ts";
import { renderIndexPage } from "../render.ts";

function renderPage(cards: CardView[] = []): string {
  return renderIndexPage({
    cards,
    errors: [],
    sourceFilters: [],
    currentSource: "all",
    searchQuery: "",
    searchOpen: false,
    emptyMessage: "No items yet.",
    pageSize: 12,
    hasNext: false,
    currentYear: 2026,
    canonicalUrl: "https://example.com/",
    socialImageUrl: "https://example.com/og.png",
    appVersion: "test",
    inlineCss: ":root{--bg:#000}",
    themeInitScript: "document.documentElement.dataset.theme='dark';",
  });
}

describe("renderIndexPage", () => {
  it("renders the launch veil and accessible feed status hooks", () => {
    const html = renderPage();
    expect(html).toContain('class="boot-veil" data-boot-veil aria-hidden="true"');
    expect(html).toContain(
      '<p class="sr-only" data-feed-status role="status" aria-live="polite"></p>',
    );
  });

  it("renders the digest lead card with a dismiss control and settings toggle", () => {
    const html = renderPage();
    expect(html).toContain('data-digest-card');
    expect(html).toContain('data-digest-close');
    expect(html).toContain('aria-label="Dismiss briefing"');
    expect(html).toContain("data-digest-body");
    expect(html).toContain("data-digest-toggle checked");
  });

  it("inlines the theme/bootstrap assets and versions app.js", () => {
    const html = renderPage();
    expect(html).toContain("<style>:root{--bg:#000}</style>");
    expect(html).toContain(
      "<script>document.documentElement.dataset.theme='dark';</script>",
    );
    expect(html).toContain('/static/app.js?v=127');
    expect(html).not.toContain("style.css");
    expect(html).not.toContain("theme-init.js");
  });

  it("renders cross-source chips and a collapsible duplicate list", () => {
    const card: CardView = {
      source: "hackernews",
      index: 1,
      title: "Attention Is All You Need",
      url: "https://example.com/attention",
      briefDateKind: "",
      host: "example.com",
      alsoOn: ["huggingface"],
      duplicates: [
        {
          source: "huggingface",
          title: "Paper title",
          url: "https://huggingface.co/papers/1",
          host: "huggingface.co",
        },
      ],
    };
    const html = renderPage([card]);
    expect(html).toContain('data-duplicates-toggle');
    expect(html).toContain('aria-controls="cluster-duplicates-1"');
    expect(html).toContain("Also on");
    expect(html).toContain("item-cluster-chip");
    expect(html).toContain(
      'class="item-duplicates is-hidden" id="cluster-duplicates-1"',
    );
    expect(html).toContain('class="item-duplicate-title"');
  });

  it("renders standalone cards without cluster controls", () => {
    const card: CardView = {
      source: "github",
      index: 2,
      title: "acme/repo",
      url: "https://github.com/acme/repo",
      briefDateKind: "",
      host: "github.com",
      alsoOn: [],
      duplicates: [],
    };
    const html = renderPage([card]);
    expect(html).not.toContain("data-duplicates-toggle");
    expect(html).not.toContain("item-duplicates");
  });

  it("uses the signal brand in browser and installed-app metadata", () => {
    const html = renderPage();
    expect(html).toContain(
      "<title>signal. — engineering and research signals</title>",
    );
    expect(html).toContain(
      '<meta name="application-name" content="signal." />',
    );
    expect(html).toContain(
      '<meta name="apple-mobile-web-app-title" content="signal." />',
    );
    expect(html).toContain(
      '<meta property="og:site_name" content="signal." />',
    );
    expect(html).toContain(
      '<meta property="og:title" content="signal. — engineering and research signals" />',
    );
    expect(html).toContain(
      '<meta name="twitter:title" content="signal. — engineering and research signals" />',
    );
    expect(html).toContain(
      '<meta property="og:image:alt" content="signal social preview showing branded feed cards for engineering and research sources" />',
    );
    expect(html).toContain(
      '<meta name="twitter:image:alt" content="signal social preview showing branded feed cards for engineering and research sources" />',
    );
    expect(html).toContain(
      '<link rel="manifest" href="/site.webmanifest?v=20" />',
    );
    expect(html).toContain('/favicon.svg?v=9');
  });
});
