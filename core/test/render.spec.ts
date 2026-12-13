import { describe, expect, it } from "vitest";
import type { CardView, ErrorView } from "../domain.ts";
import {
  renderIndexPage,
  renderNotificationsPage,
  type BriefingEntryData,
  type NotificationsPageData,
  type SourceFilterView,
} from "../render.ts";

function renderPage(
  cards: CardView[] = [],
  notificationsHref?: string,
  sourceFilters: SourceFilterView[] = [],
  hasNext = false,
  errors: ErrorView[] = [],
  summarizeEnabled?: boolean,
): string {
  return renderIndexPage({
    cards,
    errors,
    sourceFilters,
    sourceRegistry: [],
    categoryRegistry: [],
    currentSource: "all",
    searchQuery: "",
    searchOpen: false,
    emptyMessage: "No items yet.",
    pageSize: 12,
    hasNext,
    currentYear: 2026,
    canonicalUrl: "https://example.com/",
    socialImageUrl: "https://example.com/og.png",
    appVersion: "test",
    inlineCss: ":root{--bg:#000}",
    themeInitScript: "document.documentElement.dataset.theme='dark';",
    appScriptUrl: "/static/app.js",
    nonce: "test-nonce",
    ...(notificationsHref ? { notificationsHref } : {}),
    ...(summarizeEnabled ? { summarizeEnabled } : {}),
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

  it("renders the related-reading strip hook hidden by default", () => {
    const html = renderPage();
    expect(html).toContain('class="preview-related is-hidden"');
    expect(html).toContain("data-preview-related");
    expect(html).toContain("data-preview-related-list");
  });

  it("renders the summarize button and summary section when enabled", () => {
    const html = renderPage([], undefined, [], false, [], true);
    expect(html).toContain("data-preview-summarize");
    expect(html).toContain("data-preview-summary");
    expect(html).toContain("data-preview-summary-content");
  });

  it("omits the summarize controls when the feature is disabled", () => {
    const html = renderPage();
    expect(html).not.toContain("data-preview-summarize");
    expect(html).not.toContain("data-preview-summary");
  });

  it("renders an in-app keyboard shortcuts dialog", () => {
    const html = renderPage();
    expect(html).toContain('data-shortcuts-dialog');
    expect(html).toContain('id="shortcuts-dialog-title"');
    expect(html).toContain('aria-labelledby="shortcuts-dialog-title"');
    expect(html).toContain("Keyboard shortcuts");
    expect(html).toContain('<kbd data-shortcut-key="search">/</kbd>');
    expect(html).toContain('<kbd data-shortcut-key="next">j</kbd>');
    expect(html).toContain('<kbd data-shortcut-key="prev">k</kbd>');
    expect(html).toContain('<kbd data-shortcut-key="open">o</kbd>');
    expect(html).toContain('<kbd data-shortcut-key="save">s</kbd>');
    expect(html).toContain("Focus search");
    expect(html).toContain("Next article");
    expect(html).toContain("Previous article");
    expect(html).toContain("Open focused article");
    expect(html).toContain("Save focused article");
    expect(html).toContain('data-shortcuts-close');
    expect(html).toContain('data-shortcuts-open-settings');
  });

  it("renders a keyboard settings tab with disable and remap controls", () => {
    const html = renderPage();
    expect(html).toContain('data-config-tab="keyboard"');
    expect(html).toContain('id="config-panel-keyboard"');
    expect(html).toContain('aria-controls="config-panel-keyboard"');
    expect(html).toContain("data-keyboard-shortcuts-toggle");
    for (const action of ["next", "prev", "open", "save"]) {
      expect(html).toContain(`data-shortcut-input="${action}"`);
    }
    expect(html).toContain('type="text" data-shortcut-input="next" maxlength="1"');
    expect(html).toContain("data-shortcuts-open");
  });

  it("renders the notifications bell only when the feature is enabled", () => {
    const withBell = renderPage([], "/notifications");
    expect(withBell).toContain("data-notifications-button");
    expect(withBell).toContain('aria-label="Notifications"');
    expect(withBell).toContain('href="/notifications"');
    expect(withBell).toContain("data-notification-dot");
    expect(renderPage()).not.toContain("data-notifications-button");
  });

  it("no longer renders the feed digest card or its settings toggle", () => {
    const html = renderPage([], "/notifications");
    expect(html).not.toContain("data-digest-card");
    expect(html).not.toContain("data-digest-close");
    expect(html).not.toContain("data-digest-toggle");
    expect(html).not.toContain("Show the daily briefing");
  });

  it("advertises the published feeds as alternate links", () => {
    const html = renderPage();
    expect(html).toContain(
      '<link rel="alternate" type="application/rss+xml" title="signal. - RSS" href="https://example.com/feed.xml" />',
    );
    expect(html).toContain(
      '<link rel="alternate" type="application/atom+xml" title="signal. - Atom" href="https://example.com/feed.atom" />',
    );
    expect(html).toContain(
      '<link rel="alternate" type="application/feed+json" title="signal. - JSON Feed" href="https://example.com/feed.json" />',
    );
  });

  it("inlines the theme/bootstrap assets and takes the app script from the platform", () => {
    const html = renderPage();
    expect(html).toContain('<style nonce="test-nonce">:root{--bg:#000}</style>');
    expect(html).toContain(
      '<script nonce="test-nonce">document.documentElement.dataset.theme=\'dark\';</script>',
    );
    expect(html).toContain('<script src="/static/app.js" defer></script>');
    expect(html).not.toContain("style.css");
    expect(html).not.toContain("theme-init.js");
  });

  it("exposes the CSP nonce to the inline assets and the client", () => {
    const html = renderPage();
    expect(html).toContain('data-csp-nonce="test-nonce"');
    // The nonce attribute is escaped like every other interpolated value.
    const escaped = renderIndexPage({
      cards: [],
      errors: [],
      sourceFilters: [],
      sourceRegistry: [],
      categoryRegistry: [],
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
      inlineCss: ":root{}",
      themeInitScript: "",
      appScriptUrl: "/static/app.js",
      nonce: 'abc"def',
    });
    expect(escaped).toContain('data-csp-nonce="abc&quot;def"');
    expect(escaped).toContain('<style nonce="abc&quot;def">:root{}</style>');
  });

  it("renders a stale badge on a source filter past its freshness SLO", () => {
    const html = renderPage([], undefined, [
      { key: "all", label: "For You", active: true },
      {
        key: "hackernews",
        label: "Hacker News",
        iconPath: "/static/source-icons/hackernews.svg",
        active: false,
        stale: true,
      },
      {
        key: "github",
        label: "GitHub Trending",
        iconPath: "/static/source-icons/github.svg",
        active: false,
      },
    ]);
    expect(html).toContain("filter-button is-stale");
    expect(html).toContain("filter-stale-dot");
    expect(html).toContain("Hacker News - update overdue");
    expect(html).not.toContain("GitHub Trending - update overdue");
    expect(html).toContain('class="config-link" href="/status"');
  });

  it("links the desktop app from the footer and shows a dismissible banner", () => {
    const html = renderPage();
    expect(html).toContain(
      'href="https://github.com/boringcode-dev/boring-signal-desktop"',
    );
    expect(html).toContain("data-desktop-banner");
    expect(html).toContain('class="shell desktop-banner-inner"');
    expect(html).toContain('class="desktop-banner-icon"');
    expect(html).toContain('src="/favicon.svg?v=9"');
    expect(html).toContain("data-desktop-banner-close");
    expect(html.indexOf("data-desktop-banner")).toBeLessThan(
      html.indexOf('class="header-top"'),
    );
    expect(html).not.toContain('class="footer-link" href="/status"');
  });

  it("renders the layout choices and keeps filter labels in the markup", () => {
    const html = renderPage([], undefined, [
      { key: "all", label: "For You", active: true },
      {
        key: "github",
        label: "GitHub Trending",
        iconPath: "/static/source-icons/github.svg",
        active: false,
      },
    ]);
    expect(html).toContain(
      'name="ui-layout" value="top" data-layout-option checked',
    );
    expect(html).toContain(
      'name="ui-layout" value="sidebar" data-layout-option',
    );
    expect(html).toContain('<span class="filter-label">For You</span>');
    expect(html).toContain(
      '<span class="filter-label">GitHub Trending</span>',
    );
    expect(html).toContain('class="sidebar-footer"');
    expect(html).not.toContain("is a boringcode project");
  });

  it("labels the header actions for the sidebar actions menu", () => {
    const html = renderPage([], "/notifications");
    expect(html).toContain('id="header-actions"');
    expect(html).toContain('class="header-actions-inner"');
    expect(html).toContain('<span class="action-label">Offline</span>');
    expect(html).toContain('<span class="action-label">Notifications</span>');
    expect(html).toContain('<span class="action-label">Refresh</span>');
    expect(html).toContain('<span class="action-label">Settings</span>');
    expect(html).toContain('aria-label="Install PWA"');
    expect(html).toContain("<span>Install PWA</span>");
  });

  it("keeps source error banners inside the feed column", () => {
    const html = renderPage([], undefined, [], false, [
      { source: "hackernews", label: "Hacker News", error: "upstream timeout" },
    ]);
    const mainAt = html.indexOf('<main class="shell page-body"');
    const feedColumnAt = html.indexOf('<div class="feed-column">');
    const errorAt = html.indexOf('class="error-stack"');
    expect(mainAt).toBeGreaterThan(-1);
    expect(feedColumnAt).toBeGreaterThan(mainAt);
    expect(errorAt).toBeGreaterThan(feedColumnAt);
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

  it("hides the footer actions when the feed has no more pages", () => {
    const card: CardView = {
      source: "github",
      index: 1,
      title: "acme/repo",
      url: "https://github.com/acme/repo",
      briefDateKind: "",
      host: "github.com",
      alsoOn: [],
      duplicates: [],
    };
    expect(renderPage([card])).toContain(
      'class="footer-actions is-hidden" data-footer-actions',
    );
    expect(renderPage([card], undefined, [], true)).toContain(
      '<div class="footer-actions" data-footer-actions>',
    );
  });

  it("renders offline badges and download actions hidden by default", () => {
    const card: CardView = {
      source: "github",
      index: 1,
      title: "acme/repo",
      url: "https://github.com/acme/repo",
      briefDateKind: "",
      host: "github.com",
      alsoOn: [],
      duplicates: [],
    };
    const html = renderPage([card]);
    expect(html).toContain(
      '<button class="item-action item-offline-badge is-hidden" type="button" data-offline-badge aria-label="Available offline"',
    );
    expect(html).toContain(
      '<button class="icon-button preview-offline-badge is-hidden" type="button" data-preview-offline-badge aria-label="Available offline"',
    );
    expect(html).toContain('id="offline-available-tooltip"');
    expect(html).toContain('role="tooltip"');
    expect(html).toContain("data-card-menu-download");
    expect(html).toContain("data-preview-menu-download");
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
    expect(html).not.toContain("item-momentum");
  });

  it("renders the GitHub Δ24h/Δ7d momentum badge when deltas exist", () => {
    const card: CardView = {
      source: "github",
      index: 1,
      title: "acme/repo",
      url: "https://github.com/acme/repo",
      briefDateKind: "",
      host: "github.com",
      alsoOn: [],
      duplicates: [],
      momentum: { d24: 67, d7d: 312 },
    };
    const html = renderPage([card]);
    expect(html).toContain('class="item-momentum"');
    expect(html).toContain("Δ +67/24h · +312/7d");
    expect(html).toContain("Star momentum: +67 in 24h, +312 in 7d");
  });

  it("keeps momentum out of the homepage and offers it in Settings off by default", () => {
    const html = renderPage();
    expect(html).not.toContain("data-sort-toggle");
    expect(html).not.toContain('data-sort="');
    expect(html).toContain("data-momentum-sort-toggle");
    expect(html).toContain("Feed sorting");
    const toggle = html.match(
      /<input[^>]*data-momentum-sort-toggle[^>]*>/,
    )?.[0];
    expect(toggle).toBeDefined();
    expect(toggle).not.toContain("checked");
  });

  it("uses the signal brand in browser and installed-app metadata", () => {
    const html = renderPage();
    expect(html).toContain(
      "<title>signal. - engineering and research signals</title>",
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
      '<meta property="og:title" content="signal. - engineering and research signals" />',
    );
    expect(html).toContain(
      '<meta name="twitter:title" content="signal. - engineering and research signals" />',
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

function briefingEntry(
  overrides: Partial<BriefingEntryData> = {},
): BriefingEntryData {
  return {
    id: 2,
    createdAt: "2026-12-01T11:45:00.000Z",
    headline: "A headline",
    bullets: [
      {
        text: "A bullet",
        items: [
          {
            source: "hackernews",
            title: "A story",
            url: "https://example.com/story",
          },
        ],
      },
    ],
    ...overrides,
  };
}

function renderNotifications(
  entries: BriefingEntryData[],
  overrides: Partial<NotificationsPageData> = {},
): string {
  return renderNotificationsPage({
    entries,
    offset: 0,
    pageSize: 30,
    hasOlder: false,
    typeFilter: "briefing",
    sidebarSources: [
      {
        key: "github",
        label: "GitHub Trending",
        iconPath: "/static/source-icons/github.svg",
      },
    ],
    categoryRegistry: [],
    currentYear: 2026,
    canonicalUrl: "https://example.com/notifications",
    appVersion: "test",
    inlineCss: ":root{--bg:#000}",
    themeInitScript: "document.documentElement.dataset.theme='dark';",
    notificationsScriptUrl: "/static/notifications.js",
    appScriptUrl: "/static/app.js",
    nonce: "test-nonce",
    ...overrides,
  });
}

describe("renderNotificationsPage", () => {
  it("renders the shared sidebar feed navigation", () => {
    const html = renderNotifications([briefingEntry({ id: 1 })]);
    expect(html).toContain('class="controls-row sidebar-only"');
    expect(html).toContain('href="/?source=github"');
    expect(html).toContain('id="signal-search"');
    expect(html).toContain('data-refresh-button');
    expect(html).toContain('data-source-config-dialog');
    expect(html).toContain('src="/static/app.js"');
    expect(html).toContain('data-sidebar-search-toggle');
    expect(html).toContain('data-search-form');
    expect(html).toContain('data-search-toggle');
    expect(html).toContain('data-sidebar-nav');
    expect(html).toContain('data-sidebar-source="github"');
    expect(html).toContain(
      'data-source-registry="[{&quot;key&quot;:&quot;github&quot;',
    );
  });

  it("lists briefings newest first with the newest one open", () => {
    const html = renderNotifications([
      briefingEntry({ id: 2, headline: "Newest" }),
      briefingEntry({
        id: 1,
        headline: "Older",
        createdAt: "2026-11-30T10:00:00.000Z",
      }),
    ]);
    expect(html.indexOf("Newest")).toBeLessThan(html.indexOf("Older"));
    expect(html).toMatch(/id="briefing-2"[^>]* open>/);
    expect(html).toContain('id="briefing-1"');
    expect(html).not.toMatch(/id="briefing-1"[^>]* open>/);
    expect(html).toContain("Dec 1, 2026 · 11:45 UTC");
    expect(html).toContain('class="briefing-chevron"');
  });

  it("does not auto-open an entry on later pages", () => {
    const html = renderNotifications([briefingEntry({ id: 9 })], { offset: 30 });
    expect(html).toMatch(/id="briefing-9"[^>]*>/);
    expect(html).not.toMatch(/id="briefing-9"[^>]* open>/);
  });

  it("keeps bullet text when no citation still resolves", () => {
    const html = renderNotifications([
      briefingEntry({ bullets: [{ text: "Aging bullet", items: [] }] }),
    ]);
    expect(html).toContain("Aging bullet");
    expect(html).not.toContain('class="digest-bullet-sources"');
  });

  it("escapes stored digest text", () => {
    const html = renderNotifications([
      briefingEntry({
        headline: '<script>alert("x")</script>',
        bullets: [{ text: "<img onerror=1>", items: [] }],
      }),
    ]);
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img onerror=1&gt;");
  });

  it("renders the View more control that appends instead of navigating", () => {
    const withMore = renderNotifications(
      [briefingEntry({ id: 2 }), briefingEntry({ id: 1 })],
      { hasOlder: true },
    );
    expect(withMore).toContain("data-notifications-view-more");
    expect(withMore).toContain('data-offset="2"');
    expect(withMore).toContain('data-type="briefing"');
    expect(withMore).toContain("View more");
    expect(withMore).toContain("notifications-body has-more");
    expect(withMore).toContain(
      '<script src="/static/notifications.js" defer></script>',
    );
    expect(withMore).not.toContain('href="/notifications?offset=');

    const noMore = renderNotifications([briefingEntry()]);
    expect(noMore).toContain("data-notifications-footer");
    expect(noMore).toContain("footer-actions is-hidden");
    expect(noMore).not.toContain("notifications-body has-more");
  });

  it("labels the page with the back icon and an iconized filter chip", () => {
    const html = renderNotifications([briefingEntry()]);
    expect(html).not.toContain("notifications-title-icon");
    expect(html).toContain("Back to feed");
    expect(html).toContain("data-notifications-list");
    expect(html).toContain('data-notification-filters');
    expect(html).toContain("Daily briefings");
    expect(html).toContain('class="notification-filter-icon"');
    expect(html).toContain("notification-filter-chip is-active");
    expect(html).toContain('href="/notifications?type=briefing"');
  });

  it("keeps the notifications brand non-clickable like the feed header", () => {
    const html = renderNotifications([briefingEntry()]);
    expect(html).toContain('<h1 class="brand">');
    expect(html).not.toContain("brand-link");
  });

  it("marks entries with their notification type and timestamp", () => {
    const html = renderNotifications([briefingEntry({ id: 3 })]);
    expect(html).toContain('data-notification-type="briefing"');
    expect(html).toContain(
      'data-created-at="2026-12-01T11:45:00.000Z"',
    );
  });

  it("shows an empty state when no notifications exist", () => {
    const html = renderNotifications([]);
    expect(html).toContain("No notifications yet");
    expect(html).not.toContain('class="notifications-list"');
  });
});

describe("source registry embedding", () => {
  const registry = [
    {
      key: "hackernews",
      label: "Hacker News",
      iconPath: "/static/source-icons/hackernews.svg",
    },
    {
      key: "feed:7",
      label: "Example <Blog>",
      iconPath: "/static/source-icons/rss.svg",
    },
  ];

  function renderWithRegistry(): string {
    return renderIndexPage({
      cards: [],
      errors: [],
      sourceFilters: [],
      sourceRegistry: registry,
      categoryRegistry: [],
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
      inlineCss: ":root{}",
      themeInitScript: "",
      appScriptUrl: "/static/app.js",
      nonce: "test-nonce",
    });
  }

  it("embeds the registry on the body with escaped values", () => {
    const html = renderWithRegistry();
    expect(html).toContain('data-source-registry="[{&quot;key&quot;:&quot;hackernews&quot;');
    expect(html).toContain("Example &lt;Blog&gt;");
    expect(html).not.toContain("Example <Blog>");
  });

  it("renders every registry entry as a Settings source toggle", () => {
    const html = renderWithRegistry();
    expect(html).toContain('value="hackernews" data-source-option');
    expect(html).toContain('value="feed:7" data-source-option');
    expect(html).toContain(
      'src="/static/source-icons/hackernews.svg"',
    );
  });
});

describe("feed categories", () => {
  const categories = [
    { id: 1, name: "Technology", sourceKeys: ["hackernews", "github"] },
    {
      id: 2,
      name: "Software Engineering",
      sourceKeys: ["github"],
    },
    { id: 4, name: "Security", sourceKeys: [] },
  ];
  const sources = [
    {
      key: "hackernews",
      label: "Hacker News",
      iconPath: "/static/source-icons/hackernews.svg",
    },
    {
      key: "github",
      label: "GitHub Trending",
      iconPath: "/static/source-icons/github.svg",
    },
    {
      key: "feed:7",
      label: "Example <Blog>",
      iconPath: "/static/source-icons/rss.svg",
    },
  ];

  function renderWithCategories(
    categoryRegistry = categories,
  ): string {
    return renderIndexPage({
      cards: [],
      errors: [],
      sourceFilters: [],
      sourceRegistry: sources,
      categoryRegistry,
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
      inlineCss: ":root{}",
      themeInitScript: "",
      appScriptUrl: "/static/app.js",
      nonce: "test-nonce",
    });
  }

  it("embeds the category registry on the body", () => {
    const html = renderWithCategories();
    expect(html).toContain(
      'data-category-registry="[{&quot;id&quot;:1,&quot;name&quot;:&quot;Technology&quot;,&quot;sourceKeys&quot;:[&quot;hackernews&quot;,&quot;github&quot;]',
    );
  });

  it("renders a multi-select category selectbox", () => {
    const html = renderWithCategories();
    expect(html).toContain("data-interest-select");
    expect(html).toContain("data-interest-field");
    expect(html).toContain("data-interest-toggle");
    expect(html).toContain("data-interest-menu");
    expect(html).not.toContain("data-interest-clear");
    expect(html).toContain('class="interest-menu is-hidden"');
    expect(html).toContain('data-interest-option="1" aria-pressed="false"');
    expect(html).toContain(">Technology</button>");
    expect(html).toContain(">Software Engineering</button>");
    expect(html).toContain(">Security</button>");
    expect(html).toContain("Select categories");
    expect(html).not.toContain("data-interest-chips");
  });

  it("keeps source rows one line without category subtext", () => {
    const html = renderWithCategories();
    expect(html).toContain('data-source-key="hackernews"');
    expect(html).toContain('data-source-key="feed:7"');
    expect(html).not.toContain("data-source-categories");
    expect(html).not.toContain("Technology · Software Engineering");
  });

  it("escapes category names in chips and rows", () => {
    const html = renderWithCategories([
      {
        id: 9,
        name: '<script>alert("x")</script>',
        sourceKeys: ["github"],
      },
    ]);
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).toContain("&lt;script&gt;");
  });

  it("renders the shared sidebar as a flat feed list", () => {
    const html = renderNotificationsPage({
      entries: [],
      offset: 0,
      pageSize: 30,
      hasOlder: false,
      typeFilter: "briefing",
      sidebarSources: sources,
      categoryRegistry: categories,
      currentYear: 2026,
      canonicalUrl: "https://example.com/notifications",
      appVersion: "test",
      inlineCss: ":root{}",
      themeInitScript: "",
      notificationsScriptUrl: "/static/notifications.js",
      appScriptUrl: "/static/app.js",
      nonce: "test-nonce",
    });

    expect(html).not.toContain("data-filter-group");
    expect(html).not.toContain("filter-group-heading");
    expect(html).toContain('data-sidebar-source="hackernews"');
    expect(html).toContain('data-sidebar-source="github"');
    expect(html).toContain('data-sidebar-source="feed:7"');
  });
});
