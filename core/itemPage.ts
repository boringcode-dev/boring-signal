// Server-rendered item permalink page. Every stored (source, externalId)
// pair gets a stable, crawlable URL at /item/:source/:externalId carrying a
// canonical link, Open Graph tags, and schema.org JSON-LD — no client
// JavaScript is needed to read it.

import type { FeedItem } from "./domain.ts";
import {
  escapeHtml,
  renderAlternateFeedLinks,
  renderAppDialogs,
  renderHeaderActions,
  renderSidebarControls,
  renderSidebarFooter,
  sourceIconPath,
  sourceLabel,
  type CategoryRegistryEntry,
  type SidebarSourceLink,
} from "./render.ts";
import { buildCards } from "./service.ts";
import { sanitizeXmlText } from "./feed.ts";

export interface ItemPageData {
  item: FeedItem;
  /** Absolute canonical permalink for this item. */
  canonicalUrl: string;
  /** Absolute site origin, e.g. https://signal.example. */
  siteUrl: string;
  socialImageUrl: string;
  appVersion: string;
  inlineCss: string;
  themeInitScript: string;
  currentYear: number;
  sidebarSources: SidebarSourceLink[];
  categoryRegistry: CategoryRegistryEntry[];
  /** Content-hashed /static/app.js; wires the shared header actions. */
  appScriptUrl: string;
  /** Present when the digest feature is enabled; drives the bell. */
  notificationsHref?: string;
}

function isHttpUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function hostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

function metadataInt(
  metadata: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = metadata[key];
  return typeof value === "number" ? value : undefined;
}

function formatDate(iso: string | undefined): string | undefined {
  if (!iso || iso.trim() === "") return undefined;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return undefined;
  const date = new Date(ms);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

/**
 * schema.org description of one stored item. Hacker News items are
 * discussions (`DiscussionForumPosting`); GitHub and Hugging Face items are
 * articles. Only stored row data is used — nothing is fetched.
 */
export function buildItemJsonLd(
  item: FeedItem,
  canonicalUrl: string,
  siteUrl: string,
): Record<string, unknown> {
  const title = sanitizeXmlText(item.title);
  const description = item.summary
    ? sanitizeXmlText(item.summary.trim())
    : undefined;
  const publishedAt = item.publishedAt ?? item.fetchedAt;
  const author = item.author ? sanitizeXmlText(item.author.trim()) : "";
  const site = siteUrl.replace(/\/+$/, "");
  const json: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type":
      item.source === "hackernews" ? "DiscussionForumPosting" : "Article",
    headline: title,
    name: title,
    url: canonicalUrl,
    mainEntityOfPage: { "@type": "WebPage", "@id": canonicalUrl },
    identifier: `${item.source}:${item.externalId}`,
    isPartOf: { "@type": "WebSite", name: "signal.", url: `${site}/` },
    publisher: { "@type": "Organization", name: "signal.", url: `${site}/` },
  };
  if (description) json.description = description;
  if (publishedAt) {
    const normalized = new Date(publishedAt);
    if (!Number.isNaN(normalized.getTime())) {
      json.datePublished = normalized.toISOString();
    }
  }
  if (author !== "") json.author = { "@type": "Person", name: author };
  if (isHttpUrl(item.url)) json.sameAs = item.url;
  if (item.source === "hackernews" && isHttpUrl(item.commentsUrl)) {
    json.discussionUrl = item.commentsUrl;
  }

  const commentsCount = metadataInt(item.metadata, "comments_count");
  const stats: Record<string, unknown>[] = [];
  if (commentsCount != null) {
    stats.push({
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/CommentAction",
      userInteractionCount: commentsCount,
    });
  }
  if (item.score != null) {
    stats.push({
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/LikeAction",
      userInteractionCount: item.score,
    });
  }
  if (stats.length > 0) json.interactionStatistic = stats;
  return json;
}

/** JSON-LD is embedded in a script element, so escape `<` (and the other
 * markup-significant characters) to keep a `</script>` in upstream text from
 * closing the element. */
function jsonLdScript(json: unknown): string {
  return JSON.stringify(json)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

export function renderItemPage(data: ItemPageData): string {
  const { item } = data;
  const card = buildCards([item], 0)[0];
  const title = sanitizeXmlText(item.title) || item.externalId;
  const permalink = data.canonicalUrl;
  const articleUrl = isHttpUrl(item.url) ? item.url : permalink;
  const commentsUrl = isHttpUrl(item.commentsUrl) ? item.commentsUrl : undefined;
  const summary = item.summary ? sanitizeXmlText(item.summary.trim()) : "";
  const brief = card?.brief ? sanitizeXmlText(card.brief) : undefined;
  const date = formatDate(item.publishedAt ?? item.fetchedAt);
  const label = sourceLabel(item.source);
  const description = truncate(summary || brief || title, 300);
  const jsonLd = jsonLdScript(
    buildItemJsonLd(item, permalink, data.siteUrl),
  );
  const summaryBlock = summary
    ? `
          <p class="item-page-summary">${escapeHtml(summary)}</p>`
    : "";
  const briefBlock = brief
    ? `
          <p class="item-brief"><span class="item-brief-text">${escapeHtml(brief)}</span></p>`
    : "";
  return `<!doctype html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${escapeHtml(title)} — signal.</title>
    <meta name="application-name" content="signal." />
    <meta name="description" content="${escapeHtml(description)}" />
    <link rel="canonical" href="${escapeHtml(permalink)}" />
    ${renderAlternateFeedLinks(permalink)}
    <meta property="og:type" content="article" />
    <meta property="og:site_name" content="signal." />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:url" content="${escapeHtml(permalink)}" />
    <meta property="og:image" content="${escapeHtml(data.socialImageUrl)}" />
    <meta property="og:image:alt" content="signal social preview" />
    ${date ? `<meta property="article:published_time" content="${escapeHtml(item.publishedAt ?? item.fetchedAt ?? "")}" />` : ""}
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <meta name="twitter:image" content="${escapeHtml(data.socialImageUrl)}" />
    <meta name="color-scheme" content="dark light" />
    <meta name="theme-color" content="#0e141b" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0e141b" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f7f3ec" />
    <link rel="manifest" href="/site.webmanifest?v=20" />
    <link rel="icon" href="/favicon.svg?v=9" sizes="any" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=8" />
    <script type="application/ld+json">${jsonLd}</script>
    <script>${data.themeInitScript}</script>
    <style>${data.inlineCss}</style>
    <script src="${escapeHtml(data.appScriptUrl)}" defer></script>
  </head>
  <body data-app-version="${escapeHtml(data.appVersion)}" data-source-registry="${escapeHtml(JSON.stringify(data.sidebarSources))}" data-category-registry="${escapeHtml(JSON.stringify(data.categoryRegistry))}">
    <header class="shell page-header item-page-header">
      <div class="toast" data-toast role="status" aria-live="polite" popover="manual"></div>
      <div class="header-top">
        <h1 class="brand"><img class="brand-mark" src="/favicon.svg?v=9" alt="" aria-hidden="true" /><span><a class="brand-link" href="/">signal</a></span></h1>
        <a class="pill-button notifications-back" href="/">
          <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M19.5 12H5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
            <path d="M11 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
          </svg>
          <span>Back to feed</span>
        </a>
        ${renderHeaderActions({ notificationsHref: data.notificationsHref })}
      </div>
      ${renderSidebarControls(data.sidebarSources)}
      ${renderSidebarFooter(data.currentYear)}
    </header>
    ${renderAppDialogs({ sources: data.sidebarSources, categories: data.categoryRegistry, appVersion: data.appVersion })}
    <main class="shell page-body item-page-body">
      <article class="item-card item-page-card" data-source="${escapeHtml(item.source)}">
        <p class="item-host item-page-source">
          <img class="source-icon-image source-icon-image--host source-icon-image--${escapeHtml(item.source)}" src="${escapeHtml(sourceIconPath(item.source))}" alt="" aria-hidden="true" />
          <span class="item-host-text">${escapeHtml(label)}</span>
          <span class="item-page-host">${escapeHtml(hostLabel(item.url))}</span>
        </p>
        <h1 class="item-title item-page-title"><a href="${escapeHtml(articleUrl)}" target="_blank" rel="noreferrer">${escapeHtml(title)}</a></h1>${briefBlock}${summaryBlock}
        <p class="item-page-actions">
          <a class="pill-button" href="${escapeHtml(articleUrl)}" target="_blank" rel="noreferrer">Read original</a>
          ${commentsUrl ? `<a class="pill-button" href="${escapeHtml(commentsUrl)}" target="_blank" rel="noreferrer">Comments</a>` : ""}
          ${date ? `<span class="item-page-date">${escapeHtml(date)}</span>` : ""}
        </p>
      </article>
      <footer class="site-footer">
        <p><span class="footer-copyright">© ${data.currentYear}</span> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal" target="_blank" rel="noreferrer">GitHub</a> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal-desktop" target="_blank" rel="noreferrer">Desktop app</a></p>
      </footer>
    </main>
  </body>
</html>
`;
}
