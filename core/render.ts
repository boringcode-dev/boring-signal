// Port of web/templates/index.html (Go html/template) to a template-literal
// function. html/template auto-escapes every {{.Field}} interpolation into
// its HTML/attribute context - escapeHtml() below reproduces that for every
// interpolated value. All other markup (head, header SVGs, settings dialog)
// has zero template directives in the original and is copied verbatim.

import type {
  CardView,
  DigestBulletView,
  DuplicateView,
  ErrorView,
} from "./domain.ts";

// Download tray plus a check: the article is saved and archived for offline.
const offlineBadgeIcon = `<svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/><path d="M8.3 11.4l2.6 2.6 4.8-5.1" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/></svg>`;

export interface SourceFilterView {
  key: string;
  label: string;
  iconPath?: string;
  active: boolean;
  /** True when the source's last success is past its freshness SLO; renders
   * a stale dot and extends the accessible label. */
  stale?: boolean;
}

/** One registry entry embedded in the home page for the client, which
 * rebuilds the filter bar and Settings source toggles from it. */
export interface SourceRegistryEntry {
  key: string;
  label: string;
  iconPath?: string;
}

/** One category embedded alongside the source registry; the client renders
 * interest chips, per-source category names, and sidebar filter groups from
 * it. `sourceKeys` is already filtered to the enabled source registry. */
export interface CategoryRegistryEntry {
  id: number;
  name: string;
  sourceKeys: string[];
}

export interface PageData {
  cards: CardView[];
  errors: ErrorView[];
  sourceFilters: SourceFilterView[];
  sourceRegistry: SourceRegistryEntry[];
  /** Categories for the interest chips, source-row labels, and sidebar
   * filter groups; empty when the category read failed. */
  categoryRegistry: CategoryRegistryEntry[];
  currentSource: string;
  searchQuery: string;
  searchOpen: boolean;
  emptyMessage: string;
  pageSize: number;
  hasNext: boolean;
  currentYear: number;
  canonicalUrl: string;
  socialImageUrl: string;
  appVersion: string;
  /** Injected by the platform layer so first paint doesn't wait on an
   * external stylesheet request. Kept as parameters so core/render.ts stays
   * independent of the asset pipeline. */
  inlineCss: string;
  themeInitScript: string;
  /** Content-hashed /static/app-<hash>.js resolved by the platform layer from
   * the asset manifest; the no-build fallback is the plain /static/app.js. */
  appScriptUrl: string;
  /** Per-response CSP nonce. The platform layer puts the same value in the
   * Content-Security-Policy header; app.js reads it from the root element's
   * data-csp-nonce attribute for the Mermaid style elements it injects. */
  nonce: string;
  /** Present when the notifications feature is enabled; renders the header
   * bell and its dropdown. */
  notificationsHref?: string;
  /** Present when the AI summarizer is enabled; renders the preview panel's
   * Summarize button and its output section. */
  summarizeEnabled?: boolean;
}

export function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Feed discovery links for the server-rendered pages. Absolute when the
 * page's canonical URL is absolute (production always is); relative
 * otherwise. */
export function renderAlternateFeedLinks(canonicalUrl: string): string {
  let origin = "";
  try {
    origin = new URL(canonicalUrl).origin;
  } catch {
    origin = "";
  }
  return `<link rel="alternate" type="application/rss+xml" title="signal. - RSS" href="${escapeHtml(`${origin}/feed.xml`)}" />
    <link rel="alternate" type="application/atom+xml" title="signal. - Atom" href="${escapeHtml(`${origin}/feed.atom`)}" />
    <link rel="alternate" type="application/feed+json" title="signal. - JSON Feed" href="${escapeHtml(`${origin}/feed.json`)}" />`;
}

/** Bell glyph for the notifications affordances: the header button and the
 * notifications page title. */
function notificationsIcon(className: string): string {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true">
              <path d="M12 3.5a5.5 5.5 0 0 0-5.5 5.5v3.1l-1.5 3a1 1 0 0 0 .9 1.5h12.2a1 1 0 0 0 .9-1.5l-1.5-3V9A5.5 5.5 0 0 0 12 3.5Z"/>
              <path d="M9.8 18.6a2.3 2.3 0 0 0 4.4 0"/>
            </svg>`;
}

export function sourceIconPath(source: string): string {
  switch (source) {
    case "hackernews":
      return "/static/source-icons/hackernews.svg";
    case "github":
      return "/static/source-icons/github.svg";
    case "huggingface":
      return "/static/source-icons/huggingface.svg";
    default:
      return "";
  }
}

export function sourceLabel(source: string): string {
  switch (source) {
    case "hackernews":
      return "Hacker News";
    case "github":
      return "GitHub";
    case "huggingface":
      return "Hugging Face";
    default:
      return source;
  }
}

function clusterToggleTitle(card: CardView): string {
  const sources = card.alsoOn.map(sourceLabel).join(", ");
  const count = card.duplicates.length;
  const noun = count === 1 ? "duplicate" : "duplicates";
  return sources !== ""
    ? `Also on ${sources}. Show ${count} ${noun}`
    : `Show ${count} ${noun}`;
}

function renderClusterChip(source: string): string {
  return `<span class="item-cluster-chip" title="Also on ${escapeHtml(sourceLabel(source))}"><img class="source-icon-image source-icon-image--chip source-icon-image--${escapeHtml(source)}" src="${escapeHtml(sourceIconPath(source))}" alt="" aria-hidden="true" /></span>`;
}

function renderDuplicate(duplicate: DuplicateView): string {
  return `<li class="item-duplicate" data-source="${escapeHtml(duplicate.source)}">
              <img class="source-icon-image source-icon-image--duplicate source-icon-image--${escapeHtml(duplicate.source)}" src="${escapeHtml(sourceIconPath(duplicate.source))}" alt="" aria-hidden="true" />
              <a class="item-duplicate-title" href="${escapeHtml(duplicate.url)}" target="_blank" rel="noreferrer">${escapeHtml(duplicate.title)}</a>
              <span class="item-duplicate-host">${escapeHtml(duplicate.host)}</span>
            </li>`;
}

function renderFilterButton(filter: SourceFilterView): string {
  const activeClass = filter.active ? " is-active" : "";
  const staleClass = filter.stale ? " is-stale" : "";
  const staleBadge = filter.stale
    ? `<span class="filter-stale-dot" aria-hidden="true"></span>`
    : "";
  // The dot alone is not announced; the label carries the same information
  // for screen readers and the hover tooltip.
  const label = filter.stale
    ? `${filter.label} - update overdue`
    : filter.label;
  if (filter.key === "all") {
    return `<button class="filter-button${activeClass}${staleClass}" type="button" data-filter="${escapeHtml(filter.key)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><span class="filter-label">${escapeHtml(filter.label)}</span>${staleBadge}</button>`;
  }
  return `<button class="filter-button${activeClass}${staleClass} filter-button--icon" type="button" data-filter="${escapeHtml(filter.key)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
              <span class="filter-icon-wrap"><img class="source-icon-image source-icon-image--filter source-icon-image--${escapeHtml(filter.key)}" src="${escapeHtml(filter.iconPath ?? "")}" alt="" aria-hidden="true" />${staleBadge}</span><span class="filter-label">${escapeHtml(filter.label)}</span>
            </button>`;
}

export type SidebarSourceLink = Pick<SourceRegistryEntry, "key" | "label"> & {
  iconPath: string;
};

function searchIcon(className: string): string {
  return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/><path d="M16 16l4 4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/></svg>`;
}

function closeIcon(className: string): string {
  return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/><path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/></svg>`;
}

/** The sidebar's Search row; app.js swaps it for the field and close toggle. */
function renderSearchTrigger(): string {
  return `<button class="filter-button sidebar-search-trigger" type="button" data-sidebar-search-toggle aria-label="Search feed" title="Search feed" aria-expanded="false">
            ${searchIcon("filter-icon")}
            <span class="filter-label">Search</span>
          </button>`;
}

function renderSearchToggle(active: boolean): string {
  const label = active ? "Close search" : "Search feed";
  return `<button class="icon-button search-toggle${active ? " is-active" : ""}" type="button" data-search-toggle aria-label="${label}" aria-expanded="${String(active)}" title="${label}">
              ${searchIcon("theme-icon search-icon-search")}
              ${closeIcon("theme-icon search-icon-close")}
            </button>`;
}

function renderSidebarSourceLink(source: SidebarSourceLink): string {
  return `<a class="filter-button filter-button--icon" href="/?source=${escapeHtml(encodeURIComponent(source.key))}" data-sidebar-source="${escapeHtml(source.key)}" aria-label="${escapeHtml(source.label)}" title="${escapeHtml(source.label)}"><span class="filter-icon-wrap"><img class="source-icon-image source-icon-image--filter source-icon-image--${escapeHtml(source.key)}" src="${escapeHtml(source.iconPath)}" alt="" aria-hidden="true" /></span><span class="filter-label">${escapeHtml(source.label)}</span></a>`;
}

/** The feed-navigation half of the sidebar for the server-rendered pages
 * (notifications, status). Hidden outside the sidebar layout; links open the
 * feed with the chosen source and the search submits to it. */
export function renderSidebarControls(sources: SidebarSourceLink[]): string {
  const sourceLinks = sources
    .map(renderSidebarSourceLink)
    .join("\n            ");
  return `<div class="controls-row sidebar-only">
        <div class="filter-cluster">
          <nav class="segmented" data-sidebar-nav aria-label="Source filters">
            <a class="filter-button filter-button--for-you" href="/" aria-label="For You" title="For You">
              <svg class="filter-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.937A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L13.5 8.5a2 2 0 0 0 1.437 1.437l6.135 1.582a.5.5 0 0 1 0 .962L14.937 14.063A2 2 0 0 0 13.5 15.5l-1.582 6.135a.5.5 0 0 1-.963 0z" fill="currentColor"/></svg>
              <span class="filter-label">For You</span>
            </a>
            ${sourceLinks}
          </nav>
        </div>
        <div class="search-cluster">
          ${renderSearchTrigger()}
          <form class="search-form" data-search-form role="search" method="get" action="/">
            <label class="sr-only" for="signal-search">Search feed</label>
            <input id="signal-search" class="search-input" type="search" name="q" value="" placeholder="Search title, summary, author, host" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" data-search-input />
          </form>
          ${renderSearchToggle(false)}
        </div>
      </div>`;
}

export function renderSidebarFooter(year: number): string {
  return `<div class="sidebar-footer">
        <p><span class="footer-copyright">© ${year}</span> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal" target="_blank" rel="noreferrer">GitHub</a> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal-desktop" target="_blank" rel="noreferrer">Desktop app</a></p>
      </div>`;
}

/** Dismissible introduction to the desktop app above the feed header. The
 * pre-paint theme script hides it inside the desktop shell and after a
 * dismissal, so it never flashes there. */
function renderDesktopBanner(): string {
  return `<div class="desktop-banner" data-desktop-banner role="region" aria-label="signal. desktop app">
        <div class="shell desktop-banner-inner">
          <p class="desktop-banner-copy"><img class="desktop-banner-icon" src="/favicon.svg?v=9" alt="" aria-hidden="true" /><span class="desktop-banner-title">signal<span class="desktop-banner-dot">.</span></span> now in your menu bar.</p>
          <a class="pill-button desktop-banner-link" href="https://github.com/boringcode-dev/boring-signal-desktop" target="_blank" rel="noreferrer">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3.5v10.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <path d="M7.8 10.7l4.2 4.2 4.2-4.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
            </svg>
            <span>Get the app</span>
          </a>
          <button class="icon-button desktop-banner-close" type="button" data-desktop-banner-close aria-label="Dismiss desktop app banner" title="Dismiss">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
          </button>
        </div>
      </div>`;
}

function renderErrorBanner(error: ErrorView): string {
  return `<div class="error-banner">${escapeHtml(error.label)}: ${escapeHtml(error.error)}</div>`;
}

interface ThemeChoice {
  value: string;
  label: string;
  description: string;
}

const themeChoices: ThemeChoice[] = [
  { value: "system", label: "Auto", description: "Follows device" },
  { value: "dark", label: "Ink", description: "Dark" },
  { value: "light", label: "Paper", description: "Light" },
  { value: "sepia", label: "Sepia", description: "Warm" },
  { value: "terminal", label: "Terminal", description: "High contrast" },
  { value: "glacier", label: "Glacier", description: "Cool light" },
  { value: "ember", label: "Ember", description: "Warm dark" },
];

function renderThemeOption(choice: ThemeChoice, checked: boolean): string {
  const swatchClass = `theme-swatch theme-swatch--${choice.value}`;
  return `<label class="theme-option">
              <input type="radio" name="ui-theme" value="${escapeHtml(choice.value)}" data-theme-option${checked ? " checked" : ""} />
              <span class="theme-option-body">
                <span class="${swatchClass}" aria-hidden="true">
                  <span class="theme-swatch-line theme-swatch-line--title"></span>
                  <span class="theme-swatch-line theme-swatch-line--meta"></span>
                  <span class="theme-swatch-dot"></span>
                </span>
                <span class="theme-option-label">
                  <span class="theme-option-title">${escapeHtml(choice.label)}</span>
                  <span class="theme-option-copy">${escapeHtml(choice.description)}</span>
                </span>
                <span class="theme-option-check" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2"/>
                  </svg>
                </span>
              </span>
            </label>`;
}

function renderMomentumBadge(card: CardView): string {
  const momentum = card.momentum;
  if (!momentum) return "";
  const visible: string[] = [];
  const titleParts: string[] = [];
  if (momentum.d24 != null) {
    visible.push(`${formatSigned(momentum.d24)}/24h`);
    titleParts.push(`${formatSigned(momentum.d24)} in 24h`);
  }
  if (momentum.d7d != null) {
    visible.push(`${formatSigned(momentum.d7d)}/7d`);
    titleParts.push(`${formatSigned(momentum.d7d)} in 7d`);
  }
  if (visible.length === 0) return "";
  const title = `Star momentum: ${titleParts.join(", ")}`;
  return `<span class="item-momentum" title="${escapeHtml(title)}">Δ ${escapeHtml(visible.join(" · "))}</span>`;
}

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

interface ShortcutChoice {
  action: "next" | "prev" | "open" | "save";
  key: string;
  label: string;
}

// Single-key shortcuts rendered in the help dialog and the settings remap
// grid. app.js mirrors this default set and persists user overrides.
const shortcutChoices: ShortcutChoice[] = [
  { action: "next", key: "j", label: "Next article" },
  { action: "prev", key: "k", label: "Previous article" },
  { action: "open", key: "o", label: "Open focused article" },
  { action: "save", key: "s", label: "Save focused article" },
];

function renderShortcutRow(choice: ShortcutChoice): string {
  return `<div class="shortcut-row"><dt><kbd data-shortcut-key="${escapeHtml(choice.action)}">${escapeHtml(choice.key)}</kbd></dt><dd>${escapeHtml(choice.label)}</dd></div>`;
}

function renderShortcutRemap(choice: ShortcutChoice): string {
  return `<label class="shortcut-remap"><span>${escapeHtml(choice.label)}</span><input class="shortcut-input" type="text" data-shortcut-input="${escapeHtml(choice.action)}" maxlength="1" value="${escapeHtml(choice.key)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="${escapeHtml(choice.label)} shortcut key" /></label>`;
}

function renderCard(card: CardView): string {
  const briefAttrs = [
    card.briefPrefix
      ? ` data-brief-prefix="${escapeHtml(card.briefPrefix)}"`
      : "",
    card.briefSuffix
      ? ` data-brief-suffix="${escapeHtml(card.briefSuffix)}"`
      : "",
    card.briefDateIso
      ? ` data-brief-date-iso="${escapeHtml(card.briefDateIso)}" data-brief-date-kind="${escapeHtml(card.briefDateKind)}"`
      : "",
  ].join("");
  const briefBlock = card.brief
    ? `
          <p class="item-brief"${briefAttrs}>
            <span class="item-brief-text">${escapeHtml(card.brief)}</span>
          </p>`
    : "";
  const moreAction = `<button class="item-action item-action--more" type="button" data-card-more aria-label="More article actions" title="More article actions" aria-haspopup="dialog" aria-expanded="false" aria-controls="card-actions-dialog"><svg class="item-action-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg></button>`;
  const duplicates = card.duplicates;
  const clusterToggle =
    duplicates.length > 0
      ? `<button class="item-cluster-toggle" type="button" data-duplicates-toggle aria-expanded="false" aria-controls="cluster-duplicates-${card.index}" aria-label="${escapeHtml(clusterToggleTitle(card))}" title="${escapeHtml(clusterToggleTitle(card))}"><span class="item-cluster-prefix">${card.alsoOn.length > 0 ? "Also on" : "Duplicates"}</span>${card.alsoOn.map(renderClusterChip).join("")}<span class="item-cluster-count" data-duplicates-toggle-label>+${duplicates.length}</span></button>`
      : "";
  const clusterPanel =
    duplicates.length > 0
      ? `
          <ul class="item-duplicates is-hidden" id="cluster-duplicates-${card.index}" data-cluster-duplicates>
            ${duplicates.map(renderDuplicate).join("\n            ")}
          </ul>`
      : "";
  const momentumBadge = renderMomentumBadge(card);
  return `
        <article class="item-card" data-source="${escapeHtml(card.source)}" data-comments-url="${escapeHtml(card.commentsUrl ?? "")}">
          <h2 class="item-title">
            <span class="item-index">${card.index}.</span>
            <a href="${escapeHtml(card.url)}" target="_blank" rel="noreferrer">${escapeHtml(card.title)}</a>
          </h2>${briefBlock}
          <p class="item-host"><img class="source-icon-image source-icon-image--host source-icon-image--${escapeHtml(card.source)}" src="${escapeHtml(sourceIconPath(card.source))}" alt="" aria-hidden="true" /><span class="item-host-text">${escapeHtml(card.host)}</span>${momentumBadge}${clusterToggle}<span class="item-actions"><button class="item-action item-offline-badge is-hidden" type="button" data-offline-badge aria-label="Available offline" aria-describedby="offline-available-tooltip" title="Available offline">${offlineBadgeIcon}</button><button class="item-bookmark" type="button" data-bookmark-toggle aria-label="Save for later" title="Save for later" aria-pressed="false"><svg class="bookmark-icon bookmark-icon--outline" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5Z" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8"/></svg><svg class="bookmark-icon bookmark-icon--filled" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5Z" fill="currentColor"/></svg></button>${moreAction}</span></p>${clusterPanel}
        </article>`;
}

/** Header action buttons shared by every page, so the sidebar carries the
 * same controls wherever it is rendered. */
export function renderHeaderActions({
  notificationsHref,
}: {
  notificationsHref?: string;
} = {}): string {
  // The header bell is server-rendered; its unread dot and dropdown items are
  // filled in by app.js from GET /api/notifications.
  const notificationsBlock = notificationsHref
    ? `<div class="notifications-control" data-notifications>
            <button class="icon-button notifications-button" type="button" data-notifications-button aria-label="Notifications" title="Notifications" aria-expanded="false" aria-controls="notifications-menu">
              <span class="notifications-icon-wrap">
                ${notificationsIcon("theme-icon")}
                <span class="notification-dot is-hidden" data-notification-dot aria-hidden="true"></span>
              </span>
              <span class="action-label">Notifications</span>
            </button>
            <div class="notifications-menu is-hidden" id="notifications-menu" data-notifications-menu aria-label="Notifications">
              <p class="notifications-menu-status" data-notifications-status>Loading notifications…</p>
              <ul class="notifications-menu-list" data-notifications-menu-list></ul>
              <a class="notifications-menu-more is-hidden" href="${escapeHtml(notificationsHref)}" data-notifications-more>View more</a>
            </div>
          </div>`
    : "";

  return `        <div class="header-actions" id="header-actions">
          <div class="header-actions-inner">
          <span class="connection-indicator is-hidden" data-connection-indicator role="img" aria-label="Internet disconnected" title="Internet disconnected">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M2.5 8.8a14.5 14.5 0 0 1 19 0" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <path d="M5.5 12.4a10.1 10.1 0 0 1 13 0" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <path d="M8.9 16a5.2 5.2 0 0 1 6.2 0" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <circle cx="12" cy="19" r="1.3" fill="currentColor"/>
              <path d="M4 4l16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.9"/>
            </svg>
            <span class="action-label">Offline</span>
          </span>
          <button class="pill-button update-button is-hidden" type="button" data-update-button aria-label="A new version is available - tap to refresh" title="A new version is available - tap to refresh">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2.5c2.6 2 4 5.3 4 9.3 0 2.4-.5 4.4-1.3 6l-2.7 3-2.7-3c-.8-1.6-1.3-3.6-1.3-6 0-4 1.4-7.3 4-9.3Z" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <circle cx="12" cy="10.5" r="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
              <path d="M8.7 14.5l-2.6 1.3.4-3.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M15.3 14.5l2.6 1.3-.4-3.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
            <span>New version</span>
          </button>
          <button class="pill-button install-button is-hidden" type="button" data-install-button aria-label="Install PWA" title="Install PWA">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3.5v10.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <path d="M7.8 10.7l4.2 4.2 4.2-4.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
            </svg>
            <span>Install PWA</span>
          </button>
          ${notificationsBlock}
          <button class="icon-button refresh-button" type="button" data-refresh-button aria-label="Refresh feed" title="Refresh feed">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M20 4v5h-5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
            <span class="action-label">Refresh</span>
          </button>
          <button class="icon-button config-toggle" type="button" data-source-config-open aria-label="Open settings" title="Open settings">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <path d="M16 7h4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <circle cx="13" cy="7" r="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/>
              <path d="M4 12h3" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <path d="M11 12h9" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <circle cx="9" cy="12" r="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/>
              <path d="M4 17h10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <path d="M18 17h2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              <circle cx="16" cy="17" r="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/>
            </svg>
            <span class="action-label">Settings</span>
          </button>
          </div>
        </div>`;
}

function renderSourceOption(entry: SourceRegistryEntry): string {
  return `<label class="config-option" data-source-row data-source-key="${escapeHtml(entry.key)}">
              <input type="checkbox" value="${escapeHtml(entry.key)}" data-source-option checked />
              <img class="source-icon-image source-icon-image--dialog source-icon-image--${escapeHtml(entry.key)}" src="${escapeHtml(entry.iconPath ?? "")}" alt="" aria-hidden="true" />
              <span class="config-option-body">
                <span class="config-option-title">${escapeHtml(entry.label)}</span>
              </span>
            </label>`;
}

/** The settings, install, and shortcuts dialogs. Every page renders them so
 * the header action buttons behave the same wherever they appear. */
export function renderAppDialogs({
  sources,
  categories,
  appVersion,
}: {
  sources: SourceRegistryEntry[];
  categories: CategoryRegistryEntry[];
  appVersion: string;
}): string {
  return `    <dialog class="config-dialog" data-source-config-dialog>
      <form class="config-dialog-form config-dialog-form--settings" method="dialog">
        <div class="config-dialog-header">
          <h2>Settings</h2>
          <button class="icon-button config-close" type="button" data-source-config-close aria-label="Close settings" title="Close settings">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
          </button>
        </div>
        <p class="config-dialog-copy">Adjust appearance, reading, personalization, sources, and sync.</p>
        <div class="config-tabs" role="tablist" aria-label="Settings sections">
          <button class="config-tab" id="config-tab-appearance" type="button" role="tab" aria-selected="true" aria-controls="config-panel-appearance" data-config-tab="appearance">Appearance</button>
          <button class="config-tab" id="config-tab-reading" type="button" role="tab" aria-selected="false" aria-controls="config-panel-reading" data-config-tab="reading" tabindex="-1">Reading</button>
          <button class="config-tab" id="config-tab-sources" type="button" role="tab" aria-selected="false" aria-controls="config-panel-sources" data-config-tab="sources" tabindex="-1">Sources</button>
          <button class="config-tab" id="config-tab-keyboard" type="button" role="tab" aria-selected="false" aria-controls="config-panel-keyboard" data-config-tab="keyboard" tabindex="-1">Keyboard</button>
          <button class="config-tab" id="config-tab-sync" type="button" role="tab" aria-selected="false" aria-controls="config-panel-sync" data-config-tab="sync" tabindex="-1">Sync</button>
        </div>
        <div class="config-tab-panels">
        <div class="config-tab-panel" id="config-panel-appearance" role="tabpanel" aria-labelledby="config-tab-appearance" data-config-panel="appearance">
        <section class="config-section" aria-labelledby="config-theme-title">
          <div class="config-section-header">
            <h3 id="config-theme-title" class="config-section-title">Theme</h3>
            <p class="config-section-copy">Auto follows your device's light or dark setting.</p>
          </div>
          <div class="config-options config-options--theme-grid">
            ${themeChoices.map((choice, index) => renderThemeOption(choice, index === 1)).join("\n            ")}
          </div>
        </section>
        <section class="config-section" aria-labelledby="config-density-title">
          <div class="config-section-header">
            <h3 id="config-density-title" class="config-section-title">UI density</h3>
          </div>
          <div class="config-options config-options--two-column">
            <label class="config-option config-option--choice">
              <input type="radio" name="ui-density" value="current" data-density-option checked />
              <span class="config-option-body config-option-body--choice">
                <span class="config-option-icon" aria-hidden="true">
                  <svg class="choice-icon" viewBox="0 0 24 24">
                    <path d="M5 7h14M5 12h14M5 17h14" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                    <path d="M7 5.2v3.6M17 5.2v3.6M7 10.2v3.6M17 10.2v3.6M7 15.2v3.6M17 15.2v3.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" opacity="0.7"/>
                  </svg>
                </span>
                <span class="config-option-title">Comfortable</span>
              </span>
            </label>
            <label class="config-option config-option--choice">
              <input type="radio" name="ui-density" value="compact" data-density-option />
              <span class="config-option-body config-option-body--choice">
                <span class="config-option-icon" aria-hidden="true">
                  <svg class="choice-icon" viewBox="0 0 24 24">
                    <path d="M5 8h14M5 12h14M5 16h14" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2"/>
                    <path d="M7 7v1.8M17 7v1.8M7 11v1.8M17 11v1.8M7 15v1.8M17 15v1.8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.2" opacity="0.55"/>
                  </svg>
                </span>
                <span class="config-option-title">Compact</span>
              </span>
            </label>
          </div>
        </section>
        <section class="config-section" aria-labelledby="config-layout-title">
          <div class="config-section-header">
            <h3 id="config-layout-title" class="config-section-title">Layout</h3>
          </div>
          <div class="config-options config-options--two-column">
            <label class="config-option config-option--choice">
              <input type="radio" name="ui-layout" value="top" data-layout-option checked />
              <span class="config-option-body config-option-body--choice">
                <span class="config-option-icon" aria-hidden="true">
                  <svg class="choice-icon" viewBox="0 0 24 24">
                    <rect x="4" y="4.5" width="16" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/>
                    <path d="M4 9.2h16" fill="none" stroke="currentColor" stroke-width="1.6"/>
                    <path d="M7 6.8h3.5M7 12h10M7 16h7" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" opacity="0.75"/>
                  </svg>
                </span>
                <span class="config-option-title">Top bar</span>
              </span>
            </label>
            <label class="config-option config-option--choice">
              <input type="radio" name="ui-layout" value="sidebar" data-layout-option />
              <span class="config-option-body config-option-body--choice">
                <span class="config-option-icon" aria-hidden="true">
                  <svg class="choice-icon" viewBox="0 0 24 24">
                    <rect x="4" y="4.5" width="16" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/>
                    <path d="M9.2 4.5v15" fill="none" stroke="currentColor" stroke-width="1.6"/>
                    <path d="M6.6 8h1M6.6 11.2h1M6.6 14.4h1M11.5 8h6M11.5 12h8M11.5 16h5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" opacity="0.75"/>
                  </svg>
                </span>
                <span class="config-option-title">Left sidebar</span>
              </span>
            </label>
          </div>
        </section>
        </div>
        <div class="config-tab-panel" id="config-panel-reading" role="tabpanel" aria-labelledby="config-tab-reading" data-config-panel="reading" hidden>
        <section class="config-section" data-bookmarks-section aria-labelledby="config-bookmarks-title">
          <div class="config-section-header">
            <h3 id="config-bookmarks-title" class="config-section-title">Bookmarks</h3>
            <p class="config-section-copy">Save articles for later and show the Saved filter.</p>
          </div>
          <div class="config-options">
            <label class="config-option">
              <input type="checkbox" data-bookmarks-toggle />
              <span class="config-option-icon" aria-hidden="true">
                <svg class="choice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8">
                  <path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5Z"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Enable bookmarks</span>
              </span>
            </label>
          </div>
        </section>
        <section class="config-section" data-article-preview-section aria-labelledby="config-reading-title">
          <div class="config-section-header">
            <h3 id="config-reading-title" class="config-section-title">Article preview</h3>
            <p class="config-section-copy">Read articles in an article view without leaving the feed.</p>
          </div>
          <div class="config-options">
            <label class="config-option">
              <input type="checkbox" data-article-preview-toggle />
              <span class="config-option-icon" aria-hidden="true">
                <svg class="choice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8">
                  <path d="M4 5.5h7.5a1.5 1.5 0 0 1 1.5 1.5v12a2 2 0 0 0-2-2H4Z"/>
                  <path d="M20 5.5h-7.5A1.5 1.5 0 0 0 11 7v12a2 2 0 0 1 2-2h7Z"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Preview articles in an article view</span>
              </span>
            </label>
            <label class="config-option" data-mermaid-option>
              <input type="checkbox" data-mermaid-toggle />
              <span class="config-option-icon" aria-hidden="true">
                <svg class="choice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8">
                  <rect x="4" y="3.5" width="6" height="4.5" rx="1.2"/>
                  <rect x="14" y="15.5" width="6" height="4.5" rx="1.2"/>
                  <rect x="4" y="15.5" width="6" height="4.5" rx="1.2"/>
                  <path d="M10 5.75h2.5a1.5 1.5 0 0 1 1.5 1.5v8.25M10 17.75h4"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Render Mermaid diagrams</span>
                <span class="config-option-copy">Renders diagram fences in previews. The renderer loads on first use.</span>
              </span>
            </label>
          </div>
        </section>
        <section class="config-section" aria-labelledby="config-momentum-title">
          <div class="config-section-header">
            <h3 id="config-momentum-title" class="config-section-title">Feed sorting</h3>
            <p class="config-section-copy">Rank GitHub and Hacker News by recent star and point velocity instead of publication date, and show the Δ24h/Δ7d badge on GitHub cards. Off by default.</p>
          </div>
          <div class="config-options">
            <label class="config-option">
              <input type="checkbox" data-momentum-sort-toggle />
              <span class="config-option-icon" aria-hidden="true">
                <svg class="choice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8">
                  <path d="M4 17.5l5-5 3.5 3.5L20 8"/>
                  <path d="M15 8h5v5"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Sort by momentum</span>
                <span class="config-option-copy">Uses the velocity signal already records for GitHub stars and Hacker News points.</span>
              </span>
            </label>
          </div>
        </section>
        <section class="config-section" aria-labelledby="config-personalization-title">
          <div class="config-section-header">
            <h3 id="config-personalization-title" class="config-section-title">AI personalization</h3>
            <p class="config-section-copy">Rerank your feed by your interests using AI. Stored only in this browser.</p>
          </div>
          <div class="config-options">
            <label class="config-option">
              <input type="checkbox" data-ai-personalization-toggle />
              <span class="config-option-icon" aria-hidden="true">
                <svg class="choice-icon" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.937A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L13.5 8.5a2 2 0 0 0 1.437 1.437l6.135 1.582a.5.5 0 0 1 0 .962L14.937 14.063A2 2 0 0 0 13.5 15.5l-1.582 6.135a.5.5 0 0 1-.963 0z"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Enable personalized ranking</span>
              </span>
            </label>
          </div>
          <textarea class="interests-input" data-interests-input rows="3" maxlength="300" placeholder="fullstack development, software engineering, computer science, AI, machine learning, LLMs"></textarea>
        </section>
        </div>
        <div class="config-tab-panel" id="config-panel-sources" role="tabpanel" aria-labelledby="config-tab-sources" data-config-panel="sources" hidden>
        <section class="config-section" aria-labelledby="config-sources-title">
          <div class="config-section-header">
            <h3 id="config-sources-title" class="config-section-title">Sources</h3>
            <p class="config-section-copy">Show or hide sources in the filter bar and the combined feed view. Pick interests to narrow this list; they do not select feeds.</p>
          </div>
          <div class="source-filter" data-source-filter>
            <div class="interest-select${categories.length === 0 ? " is-hidden" : ""}" data-interest-select>
              <div class="interest-select-field" data-interest-field>
                <span class="interest-select-values" data-interest-values></span>
                <span class="interest-select-placeholder" data-interest-placeholder>Select categories</span>
                <button class="interest-select-toggle" type="button" data-interest-toggle aria-label="Choose categories" title="Choose categories" aria-expanded="false" aria-controls="config-interest-menu" aria-haspopup="true">
                  <svg class="interest-select-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5l6 6 6-6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/></svg>
                </button>
              </div>
              <div class="interest-menu is-hidden" id="config-interest-menu" data-interest-menu role="group" aria-label="Categories">
                ${categories
                  .map(
                    (category) => `<button class="interest-option" type="button" data-interest-option="${category.id}" aria-pressed="false">${escapeHtml(category.name)}</button>`,
                  )
                  .join("\n                ")}
              </div>
            </div>
          </div>
          <p class="config-section-copy source-filter-empty is-hidden" data-source-filter-empty>No feeds to show.</p>
          <div class="config-options" data-source-options>
            ${sources
              .map((entry) => renderSourceOption(entry))
              .join("\n            ")}
          </div>
          <p class="config-section-copy config-source-status">Source refresh health and freshness live on the <a class="config-link" href="/status">status page</a>.</p>
        </section>
        </div>
        <div class="config-tab-panel" id="config-panel-keyboard" role="tabpanel" aria-labelledby="config-tab-keyboard" data-config-panel="keyboard" hidden>
        <section class="config-section" aria-labelledby="config-keyboard-title">
          <div class="config-section-header">
            <h3 id="config-keyboard-title" class="config-section-title">Keyboard shortcuts</h3>
            <p class="config-section-copy">Single-key shortcuts are on by default. Turn them off here, or change the key for moving, opening, and saving articles.</p>
          </div>
          <div class="config-options">
            <label class="config-option">
              <input type="checkbox" data-keyboard-shortcuts-toggle checked />
              <span class="config-option-icon" aria-hidden="true">
                <svg class="choice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8">
                  <rect x="3" y="6" width="18" height="12" rx="2"/>
                  <path d="M7 10h1M11 10h1M15 10h1M7 14h1M11 14h6"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Enable single-key shortcuts</span>
                <span class="config-option-copy">/ focuses search and ? shows the shortcut list. Turning this off disables every single-key shortcut.</span>
              </span>
            </label>
          </div>
        </section>
        <section class="config-section" aria-labelledby="config-keymap-title">
          <div class="config-section-header">
            <h3 id="config-keymap-title" class="config-section-title">Shortcut keys</h3>
            <p class="config-section-copy">Use one character per action. Changes apply immediately; slash and question mark stay fixed.</p>
          </div>
          <div class="shortcut-remap-grid">
            ${shortcutChoices.map(renderShortcutRemap).join("\n            ")}
          </div>
          <div class="config-dialog-actions">
            <button class="dialog-button" type="button" data-shortcuts-open>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="6" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/>
                <path d="M7 10h1M11 10h1M15 10h1M7 14h1M11 14h6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>View shortcut help</span>
            </button>
          </div>
        </section>
        </div>
        <div class="config-tab-panel" id="config-panel-sync" role="tabpanel" aria-labelledby="config-tab-sync" data-config-panel="sync" hidden>
        <section class="config-section" aria-labelledby="config-sync-title">
          <div class="config-section-header">
            <h3 id="config-sync-title" class="config-section-title">Sync across devices</h3>
            <p class="config-section-copy">Keep bookmarks, visited links, interests, and settings aligned between this device and your others. There is no account - the key is the only credential. Anyone who has it can read and change the synced copy; if you lose it, the synced copy is unreachable.</p>
          </div>
          <input class="interests-input" type="text" data-sync-key-input aria-label="Sync key" placeholder="Paste a key from another device" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
          <div class="config-dialog-actions" data-sync-actions-off>
            <button class="dialog-button" type="button" data-sync-apply disabled>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12h12.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                <path d="M13 7.5l4.5 4.5-4.5 4.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
              <span>Start syncing</span>
            </button>
            <button class="dialog-button" type="button" data-sync-paste>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="8.5" y="4.5" width="7" height="3.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.8"/>
                <path d="M8.5 6H7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-1.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>Paste key</span>
            </button>
            <button class="dialog-button dialog-button-primary" type="button" data-sync-generate>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
                <path d="M12 8.2v7.6M8.2 12h7.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>New key</span>
            </button>
          </div>
          <div class="config-dialog-actions is-hidden" data-sync-actions-on>
            <button class="dialog-button" type="button" data-sync-copy>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="8.5" y="8.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/>
                <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>Copy key</span>
            </button>
            <button class="dialog-button" type="button" data-sync-stop>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
                <path d="M9 9l6 6M15 9l-6 6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>Stop syncing</span>
            </button>
          </div>
          <div class="config-dialog-actions is-hidden" data-sync-actions-confirm>
            <button class="dialog-button" type="button" data-sync-stop-cancel>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
              <span>Keep syncing</span>
            </button>
            <button class="dialog-button dialog-button--danger" type="button" data-sync-stop-confirm>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
                <path d="M9 9l6 6M15 9l-6 6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>Stop syncing</span>
            </button>
          </div>
          <p class="config-section-copy config-sync-status" data-sync-status role="status" aria-live="polite">
            <svg class="config-sync-status-icon is-hidden" data-sync-status-icon viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
              <path d="M12 7.5V12l3 1.8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
            <span data-sync-status-text>Sync is off. This device works fully offline without a key.</span>
          </p>
        </section>
        <section class="config-section" aria-labelledby="config-export-title">
          <div class="config-section-header">
            <h3 id="config-export-title" class="config-section-title">Export and import</h3>
            <p class="config-section-copy">Download a JSON backup of bookmarks, visited links, interests, and preferences, or import one on another device.</p>
          </div>
          <div class="config-dialog-actions">
            <button class="dialog-button" type="button" data-export-button>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3.5v10.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                <path d="M7.8 10.7l4.2 4.2 4.2-4.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                <path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>Export JSON</span>
            </button>
            <button class="dialog-button" type="button" data-import-button>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 13.6V3" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                <path d="M7.8 7.2L12 3l4.2 4.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                <path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              <span>Import JSON</span>
            </button>
          </div>
          <input class="sr-only" type="file" accept="application/json,.json" data-import-input aria-hidden="true" tabindex="-1" />
        </section>
        </div>
        </div>
        <div class="config-dialog-footer-row">
          <p class="config-dialog-meta">Build ${escapeHtml(appVersion)}</p>
          <div class="config-dialog-actions">
            <button class="dialog-button" type="button" data-source-config-cancel>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
              <span>Cancel</span>
            </button>
            <button class="dialog-button dialog-button-primary" type="button" data-source-config-save>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
              <span>Save</span>
            </button>
          </div>
        </div>
      </form>
    </dialog>

    <dialog class="config-dialog install-dialog" data-install-dialog>
      <form class="config-dialog-form" method="dialog">
        <div class="config-dialog-header">
          <h2>Install signal.</h2>
          <button class="icon-button config-close" type="button" data-install-dialog-close aria-label="Close install prompt" title="Close install prompt">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
          </button>
        </div>
        <img class="install-dialog-screenshot" data-install-screenshot-mobile src="/manifest-assets/screenshot-mobile.png?v=7" alt="signal running as an installed app on mobile" width="430" height="932" loading="lazy" />
        <img class="install-dialog-screenshot install-dialog-screenshot-tablet is-hidden" data-install-screenshot-tablet src="/manifest-assets/screenshot-tablet.png?v=6" alt="signal running as an installed app on iPad" width="820" height="1180" loading="lazy" />
        <img class="install-dialog-screenshot install-dialog-screenshot-desktop is-hidden" data-install-screenshot-desktop src="/manifest-assets/screenshot-wide.png?v=6" alt="signal running as an installed app on desktop" width="1440" height="1120" loading="lazy" />
        <p class="config-dialog-copy">Add signal to your home screen for a faster, full-screen experience with offline access to your last feed.</p>
        <ol class="install-steps is-hidden" data-install-steps>
          <li>
            Tap the Share icon
            <span class="install-steps-icon" aria-hidden="true">
              <svg class="theme-icon" viewBox="0 0 24 24">
                <path d="M12 14V4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                <path d="M8.5 7.5L12 4l3.5 3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                <path d="M6 10v8.5a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
            </span>
            in Safari's toolbar.
          </li>
          <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
        </ol>
        <div class="config-dialog-footer-row" data-install-dialog-footer>
          <div class="config-dialog-actions">
            <button class="dialog-button" type="button" data-install-dialog-hide>Don't show again</button>
            <button class="dialog-button dialog-button-primary" type="button" data-install-dialog-confirm>
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3.5v10.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                <path d="M7.8 10.7l4.2 4.2 4.2-4.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                <path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
              </svg>
              Install app
            </button>
          </div>
        </div>
      </form>
    </dialog>

    <dialog class="config-dialog shortcuts-dialog" id="shortcuts-dialog" data-shortcuts-dialog aria-labelledby="shortcuts-dialog-title">
      <div class="config-dialog-form">
        <div class="config-dialog-header">
          <h2 id="shortcuts-dialog-title">Keyboard shortcuts</h2>
          <button class="icon-button config-close" type="button" data-shortcuts-close aria-label="Close keyboard shortcuts" title="Close keyboard shortcuts">
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
          </button>
        </div>
        <p class="config-dialog-copy">Press these keys anywhere in the feed. They pause while you type in a field or while a dialog is open.</p>
        <p class="config-section-copy is-hidden" data-shortcuts-disabled-note>Single-key shortcuts are turned off. Enable them in Settings → Keyboard.</p>
        <dl class="shortcuts-list" data-shortcuts-list>
          <div class="shortcut-row"><dt><kbd data-shortcut-key="search">/</kbd></dt><dd>Focus search</dd></div>
          ${shortcutChoices.map(renderShortcutRow).join("\n          ")}
          <div class="shortcut-row"><dt><kbd>Home</kbd><kbd>End</kbd></dt><dd>First or last article</dd></div>
          <div class="shortcut-row"><dt><kbd>?</kbd></dt><dd>Show this shortcut list</dd></div>
          <div class="shortcut-row"><dt><kbd>Esc</kbd></dt><dd>Close the preview or a dialog</dd></div>
        </dl>
        <div class="config-dialog-footer-row">
          <p class="config-dialog-meta">Shortcuts can be disabled or remapped.</p>
          <div class="config-dialog-actions">
            <button class="dialog-button" type="button" data-shortcuts-open-settings>Keyboard settings</button>
            <button class="dialog-button dialog-button-primary" type="button" data-shortcuts-close>Done</button>
          </div>
        </div>
      </div>
    </dialog>`;
}

export function renderIndexPage(data: PageData): string {
  const searchOpenClass = data.searchOpen ? " is-search-active" : "";
  const searchFormOpenClass = data.searchOpen ? " is-open" : "";
  const hiddenSourceValue =
    data.currentSource !== "all" ? escapeHtml(data.currentSource) : "";
  const errorsBlock =
    data.errors.length > 0
      ? `
    <section class="error-stack">
      ${data.errors.map(renderErrorBanner).join("\n      ")}
    </section>`
      : "";
  const cardsHiddenClass = data.cards.length === 0 ? " is-hidden" : "";
  const emptyHiddenClass = data.cards.length > 0 ? " is-hidden" : "";
  const footerHiddenClass =
    data.cards.length === 0 || !data.hasNext ? " is-hidden" : "";
  const viewMoreHidden =
    data.cards.length === 0 || !data.hasNext ? " hidden" : "";
  return `<!doctype html>
<html lang="en" data-theme="dark" data-csp-nonce="${escapeHtml(data.nonce)}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>signal. - engineering and research signals</title>
    <meta name="application-name" content="signal." />
    <meta name="description" content="Tiny feed reader for Hacker News, GitHub Trending, and Hugging Face Trending Papers." />
    <link rel="canonical" href="${escapeHtml(data.canonicalUrl)}" />
    ${renderAlternateFeedLinks(data.canonicalUrl)}
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="signal." />
    <meta property="og:title" content="signal. - engineering and research signals" />
    <meta property="og:description" content="Tiny feed reader for Hacker News, GitHub Trending, and Hugging Face Trending Papers." />
    <meta property="og:url" content="${escapeHtml(data.canonicalUrl)}" />
    <meta property="og:image" content="${escapeHtml(data.socialImageUrl)}" />
    <meta property="og:image:alt" content="signal social preview showing branded feed cards for engineering and research sources" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="signal. - engineering and research signals" />
    <meta name="twitter:description" content="Tiny feed reader for Hacker News, GitHub Trending, and Hugging Face Trending Papers." />
    <meta name="twitter:image" content="${escapeHtml(data.socialImageUrl)}" />
    <meta name="twitter:image:alt" content="signal social preview showing branded feed cards for engineering and research sources" />
    <meta name="color-scheme" content="dark light" />
    <meta name="theme-color" content="#0e141b" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0e141b" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f7f3ec" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="signal." />
    <link rel="manifest" href="/site.webmanifest?v=20" />
    <link rel="icon" href="/favicon.svg?v=9" sizes="any" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=8" />
    <script nonce="${escapeHtml(data.nonce)}">${data.themeInitScript}</script>
    <style nonce="${escapeHtml(data.nonce)}">${data.inlineCss}</style>
    <script src="${escapeHtml(data.appScriptUrl)}" defer></script>
  </head>
  <body class="has-desktop-banner" data-app-version="${escapeHtml(data.appVersion)}" data-source-registry="${escapeHtml(JSON.stringify(data.sourceRegistry))}" data-category-registry="${escapeHtml(JSON.stringify(data.categoryRegistry))}">
    <div class="boot-veil" data-boot-veil aria-hidden="true">
      <div class="boot-veil-brand">
        <img class="boot-veil-mark" src="/favicon.svg?v=9" alt="" aria-hidden="true" />
        <span class="boot-veil-wordmark">signal<span class="boot-veil-dot">.</span></span>
      </div>
      <span class="boot-veil-track" aria-hidden="true"><span class="boot-veil-bar"></span></span>
    </div>
    ${renderDesktopBanner()}
    <header class="shell page-header">
      <div class="toast" data-toast role="status" aria-live="polite" popover="manual"></div>
      <div class="header-top">
        <h1 class="brand"><img class="brand-mark" src="/favicon.svg?v=9" alt="" aria-hidden="true" /><span>signal</span></h1>
        ${renderHeaderActions({ notificationsHref: data.notificationsHref })}
      </div>
      <div class="controls-row${searchOpenClass}" data-controls-row>
        <div class="filter-cluster">
          <nav class="segmented" data-filter-nav aria-label="Source filters">
            ${data.sourceFilters.map(renderFilterButton).join("\n            ")}
          </nav>
        </div>
        <div class="search-cluster">
          ${renderSearchTrigger()}
          <form class="search-form${searchFormOpenClass}" data-search-form role="search" method="get" action="/">
            <label class="sr-only" for="signal-search">Search feed</label>
            <input type="hidden" name="source" value="${hiddenSourceValue}" data-search-source />
            <input id="signal-search" class="search-input" type="search" name="q" value="${escapeHtml(data.searchQuery)}" placeholder="Search title, summary, author, host" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" data-search-input />
          </form>
          ${renderSearchToggle(data.searchOpen)}
        </div>
      </div>
      ${renderSidebarFooter(data.currentYear)}
    </header>

    ${renderAppDialogs({ sources: data.sourceRegistry, categories: data.categoryRegistry, appVersion: data.appVersion })}
    <main class="shell page-body" data-page-body>
      <div class="feed-column">
      ${errorsBlock}
      <p class="personalized-indicator is-hidden" data-personalized-indicator>
        <svg class="personalized-indicator-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.937A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L13.5 8.5a2 2 0 0 0 1.437 1.437l6.135 1.582a.5.5 0 0 1 0 .962L14.937 14.063A2 2 0 0 0 13.5 15.5l-1.582 6.135a.5.5 0 0 1-.963 0z"/>
        </svg>
        Personalized by AI
      </p>
      <p class="sr-only" data-feed-status role="status" aria-live="polite"></p>
      <section class="cards-grid${cardsHiddenClass}" data-card-grid data-current-source="${escapeHtml(data.currentSource)}" data-page-size="${data.pageSize}" data-has-next="${data.hasNext ? "true" : "false"}" aria-busy="false">
        ${data.cards.map(renderCard).join("\n        ")}
      </section>

      <div class="empty-state${emptyHiddenClass}" data-empty-state>${escapeHtml(data.emptyMessage)}</div>

      <div class="footer-actions${footerHiddenClass}" data-footer-actions>
        <button class="view-more" type="button" data-view-more${viewMoreHidden}>
          <span data-view-more-label>View more</span>
          <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 9.5l6 6 6-6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
          </svg>
        </button>
      </div>
      <footer class="site-footer">
        <p><span class="footer-copyright">© ${data.currentYear}</span> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal" target="_blank" rel="noreferrer">GitHub</a> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal-desktop" target="_blank" rel="noreferrer">Desktop app</a></p>
      </footer>
      </div>
      <aside class="preview-panel is-hidden" data-preview-panel aria-label="Article preview">
        <div class="preview-panel-header">
          <div class="preview-panel-header-info">
            <p class="preview-panel-source">
              <img class="source-icon-image source-icon-image--host is-hidden" data-preview-source-icon src="" alt="" aria-hidden="true" />
              <span class="preview-panel-source-label" data-preview-source-label></span>
            </p>
            <p class="preview-panel-card-meta is-hidden" data-preview-meta></p>
          </div>
          <div class="preview-panel-actions">
            <button class="icon-button preview-offline-badge is-hidden" type="button" data-preview-offline-badge aria-label="Available offline" aria-describedby="offline-available-tooltip" title="Available offline">${offlineBadgeIcon}</button>
            <button class="icon-button preview-panel-bookmark" type="button" data-preview-bookmark aria-label="Save for later" title="Save for later" aria-pressed="false">
              <svg class="bookmark-icon bookmark-icon--outline" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5Z" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
              <svg class="bookmark-icon bookmark-icon--filled" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5Z" fill="currentColor"/>
              </svg>
            </button>
            ${data.summarizeEnabled ? `<button class="icon-button preview-panel-summarize" type="button" data-preview-summarize aria-label="Summarize article" title="Summarize article">
              <svg class="theme-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true">
                <path d="M11 3.8l1.5 4.1 4.1 1.5-4.1 1.5L11 15l-1.5-4.1L5.4 9.4l4.1-1.5L11 3.8Z"/>
                <path d="M17.8 13.8l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9.9-2.4Z"/>
              </svg>
            </button>` : ""}
            <button class="icon-button preview-panel-overflow" type="button" data-preview-overflow aria-label="More article actions" title="More article actions" aria-haspopup="dialog" aria-expanded="false" aria-controls="preview-actions-dialog">
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="5" cy="12" r="1.6" fill="currentColor"/>
                <circle cx="12" cy="12" r="1.6" fill="currentColor"/>
                <circle cx="19" cy="12" r="1.6" fill="currentColor"/>
              </svg>
            </button>
            <button class="icon-button preview-panel-close" type="button" data-preview-close aria-label="Close article preview" title="Close article preview">
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
            </button>
          </div>
          <dialog class="config-dialog preview-actions-dialog" id="preview-actions-dialog" data-preview-actions-dialog aria-label="Article actions">
            <div class="config-dialog-form">
              <div class="config-dialog-header preview-actions-header">
                <div class="preview-actions-heading">
                  <h2 class="preview-actions-title" data-preview-actions-title>Article actions</h2>
                  <p class="preview-actions-source">
                    <img class="source-icon-image source-icon-image--host is-hidden" data-preview-actions-source-icon src="" alt="" aria-hidden="true" />
                    <span data-preview-actions-source-label></span>
                  </p>
                </div>
                <button class="icon-button config-close" type="button" data-preview-actions-close aria-label="Close article actions" title="Close article actions">
                  <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                    <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                  </svg>
                </button>
              </div>
              <div class="config-options preview-actions-dialog-options">
                <button class="config-option preview-actions-dialog-option" type="button" data-preview-menu-share aria-label="Share article" title="Share article">
                  <span class="config-option-icon" aria-hidden="true">
                    <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 15V4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                      <path d="M8.5 7.5L12 4l3.5 3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                      <path d="M6 11v7.5a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V11" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                    </svg>
                  </span>
                  <span class="config-option-body">
                    <span class="config-option-title">Share</span>
                  </span>
                </button>
                <a class="config-option preview-actions-dialog-option is-hidden" data-preview-menu-comments href="#" target="_blank" rel="noreferrer noopener" aria-label="Comments" title="Comments">
                  <span class="config-option-icon" aria-hidden="true">
                    <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M5 5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7l-4.5 3v-3H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8"/>
                    </svg>
                  </span>
                  <span class="config-option-body">
                    <span class="config-option-title">Comments</span>
                  </span>
                </a>
                <a class="config-option preview-actions-dialog-option" data-preview-menu-open href="#" target="_blank" rel="noreferrer noopener" aria-label="Open original" title="Open original">
                  <span class="config-option-icon" aria-hidden="true">
                    <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M14 5h5v5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                      <path d="M19 5l-8 8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                      <path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                    </svg>
                  </span>
                  <span class="config-option-body">
                    <span class="config-option-title">Open original</span>
                  </span>
                </a>
                <button class="config-option preview-actions-dialog-option is-hidden" type="button" data-preview-menu-download aria-label="Download for offline" title="Download for offline">
                  <span class="config-option-icon" aria-hidden="true">
                    <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 3.5v10.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                      <path d="M7.8 10.7l4.2 4.2 4.2-4.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                      <path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                    </svg>
                  </span>
                  <span class="config-option-body">
                    <span class="config-option-title">Download for offline</span>
                  </span>
                </button>
              </div>
            </div>
          </dialog>
        </div>
        <div class="preview-panel-scroll" data-preview-scroll aria-live="polite">
          <h2 class="preview-panel-title" data-preview-title>Article preview</h2>
          <p class="preview-panel-byline is-hidden" data-preview-byline></p>
          <p class="preview-panel-reading-meta is-hidden" data-preview-reading-meta></p>
          <p class="preview-panel-status" data-preview-status>Select an article to preview it here.</p>
          ${data.summarizeEnabled ? `<section class="preview-summary is-hidden" data-preview-summary aria-label="AI summary">
            <p class="preview-summary-label">AI summary</p>
            <div class="preview-summary-content" data-preview-summary-content></div>
          </section>` : ""}
          <div class="preview-panel-content" data-preview-content></div>
          <section class="preview-related is-hidden" data-preview-related aria-labelledby="preview-related-title">
            <h3 class="preview-related-title" id="preview-related-title">Related reading</h3>
            <ul class="preview-related-list" data-preview-related-list></ul>
          </section>
        </div>
        <div class="preview-panel-footer">
          <button class="preview-panel-nav" type="button" data-preview-prev aria-label="Previous article" title="Previous article" disabled>
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M14.5 6.5 9 12l5.5 5.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
            <span>Previous</span>
          </button>
          <button class="preview-panel-nav" type="button" data-preview-next aria-label="Next article" title="Next article" disabled>
            <span>Next</span>
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9.5 6.5 15 12l-5.5 5.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
            </svg>
          </button>
        </div>
      </aside>
      <dialog class="config-dialog preview-actions-dialog card-actions-dialog" id="card-actions-dialog" data-card-actions-dialog aria-label="Article actions">
        <div class="config-dialog-form">
          <div class="config-dialog-header preview-actions-header">
            <div class="preview-actions-heading">
              <h2 class="preview-actions-title" data-card-actions-title>Article actions</h2>
              <p class="preview-actions-source">
                <img class="source-icon-image source-icon-image--host is-hidden" data-card-actions-source-icon src="" alt="" aria-hidden="true" />
                <span data-card-actions-source-label></span>
              </p>
            </div>
            <button class="icon-button config-close" type="button" data-card-actions-close aria-label="Close article actions" title="Close article actions">
              <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                <path d="M18 6L6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
              </svg>
            </button>
          </div>
          <div class="config-options preview-actions-dialog-options">
            <button class="config-option preview-actions-dialog-option" type="button" data-card-menu-share aria-label="Share article" title="Share article">
              <span class="config-option-icon" aria-hidden="true">
                <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 15V4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                  <path d="M8.5 7.5L12 4l3.5 3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                  <path d="M6 11v7.5a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V11" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Share</span>
              </span>
            </button>
            <a class="config-option preview-actions-dialog-option is-hidden" data-card-menu-comments href="#" target="_blank" rel="noreferrer noopener" aria-label="Comments" title="Comments">
              <span class="config-option-icon" aria-hidden="true">
                <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7l-4.5 3v-3H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Comments</span>
              </span>
            </a>
            <a class="config-option preview-actions-dialog-option" data-card-menu-open href="#" target="_blank" rel="noreferrer noopener" aria-label="Open original" title="Open original">
              <span class="config-option-icon" aria-hidden="true">
                <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M14 5h5v5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                  <path d="M19 5l-8 8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                  <path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Open original</span>
              </span>
            </a>
            <button class="config-option preview-actions-dialog-option is-hidden" type="button" data-card-menu-download aria-label="Download for offline" title="Download for offline">
              <span class="config-option-icon" aria-hidden="true">
                <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3.5v10.6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                  <path d="M7.8 10.7l4.2 4.2 4.2-4.2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
                  <path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
                </svg>
              </span>
              <span class="config-option-body">
                <span class="config-option-title">Download for offline</span>
              </span>
            </button>
          </div>
        </div>
      </dialog>
      <div class="action-tooltip is-hidden" id="offline-available-tooltip" data-action-tooltip role="tooltip">Available offline</div>
    </main>
  </body>
</html>
`;
}

export interface BriefingEntryData {
  id: number;
  createdAt: string;
  headline: string;
  bullets: DigestBulletView[];
}

export interface NotificationsPageData {
  entries: BriefingEntryData[];
  offset: number;
  pageSize: number;
  hasOlder: boolean;
  /** Active notification-type filter. Daily briefings are the only
   * notification type today. */
  typeFilter: string;
  /** Source links for the shared sidebar layout. */
  sidebarSources: SidebarSourceLink[];
  categoryRegistry: CategoryRegistryEntry[];
  currentYear: number;
  canonicalUrl: string;
  appVersion: string;
  inlineCss: string;
  themeInitScript: string;
  /** Content-hashed /static/notifications-<hash>.js from the asset manifest. */
  notificationsScriptUrl: string;
  /** Content-hashed /static/app.js; wires the shared header actions. */
  appScriptUrl: string;
  /** Same per-response CSP nonce as PageData. */
  nonce: string;
}

/**
 * Renders notification entries for the page and for the View more fragment.
 * Only the first page's newest entry starts open.
 */
export function renderNotificationEntries(
  entries: BriefingEntryData[],
  options: { openFirst?: boolean } = {},
): string {
  return entries
    .map((entry, index) =>
      renderBriefingEntry(entry, options.openFirst === true && index === 0),
    )
    .join("\n        ");
}

/**
 * Server-rendered notifications list. Entries are plain `<details>` elements,
 * so expansion needs no JavaScript, and the newest entry on the first page is
 * open by default. Further pages append in place through the page's View more
 * control (notifications.js → /notifications/list), so paging never
 * navigates. Today the list holds only daily briefings; the filter chip row
 * is the extension point for further notification types.
 */
export function renderNotificationsPage(data: NotificationsPageData): string {
  const entriesBlock =
    data.entries.length > 0
      ? `<section class="notifications-list" data-notifications-list aria-label="Notifications">
        ${renderNotificationEntries(data.entries, { openFirst: data.offset === 0 })}
      </section>`
      : `<div class="empty-state notifications-empty">No notifications yet. Briefings are generated twice a day.</div>`;
  const moreBlock = `<div class="footer-actions${data.hasOlder ? "" : " is-hidden"}" data-notifications-footer>
        <button class="view-more" type="button" data-notifications-view-more data-offset="${data.offset + data.entries.length}" data-type="${escapeHtml(data.typeFilter)}">
          <span data-view-more-label>View more</span>
          <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 9.5l6 6 6-6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
          </svg>
        </button>
      </div>`;
  return `<!doctype html>
<html lang="en" data-theme="dark" data-csp-nonce="${escapeHtml(data.nonce)}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>signal. - notifications</title>
    <meta name="application-name" content="signal." />
    <meta name="description" content="Daily briefings and updates from signal." />
    <link rel="canonical" href="${escapeHtml(data.canonicalUrl)}" />
    ${renderAlternateFeedLinks(data.canonicalUrl)}
    <meta name="color-scheme" content="dark light" />
    <meta name="theme-color" content="#0e141b" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0e141b" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f7f3ec" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="signal." />
    <link rel="manifest" href="/site.webmanifest?v=20" />
    <link rel="icon" href="/favicon.svg?v=9" sizes="any" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=8" />
    <script nonce="${escapeHtml(data.nonce)}">${data.themeInitScript}</script>
    <style nonce="${escapeHtml(data.nonce)}">${data.inlineCss}</style>
    <script src="${escapeHtml(data.appScriptUrl)}" defer></script>
    <script src="${escapeHtml(data.notificationsScriptUrl)}" defer></script>
  </head>
  <body data-app-version="${escapeHtml(data.appVersion)}" data-source-registry="${escapeHtml(JSON.stringify(data.sidebarSources))}" data-category-registry="${escapeHtml(JSON.stringify(data.categoryRegistry))}">
    <header class="shell page-header notifications-header">
      <div class="toast" data-toast role="status" aria-live="polite" popover="manual"></div>
      <div class="header-top">
        <h1 class="brand"><img class="brand-mark" src="/favicon.svg?v=9" alt="" aria-hidden="true" /><span>signal</span></h1>
        <a class="pill-button notifications-back" href="/">
          <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M19.5 12H5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/>
            <path d="M11 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>
          </svg>
          <span>Back to feed</span>
        </a>
        ${renderHeaderActions({ notificationsHref: "/notifications" })}
      </div>
      ${renderSidebarControls(data.sidebarSources)}
      ${renderSidebarFooter(data.currentYear)}
    </header>
    ${renderAppDialogs({ sources: data.sidebarSources, categories: data.categoryRegistry, appVersion: data.appVersion })}
    <main class="shell page-body notifications-body${data.hasOlder ? " has-more" : ""}">
      <section class="notifications-panel" aria-labelledby="notifications-title">
        <div class="notifications-heading">
          <h2 class="notifications-title" id="notifications-title">Notifications</h2>
          <p class="notifications-copy">Daily briefings and updates, newest first.</p>
        </div>
        <nav class="notification-filters" data-notification-filters aria-label="Notification filters">
          <a class="notification-filter-chip${data.typeFilter === "briefing" ? " is-active" : ""}" href="/notifications?type=briefing"${data.typeFilter === "briefing" ? ' aria-current="true"' : ""} data-notification-filter="briefing">
            <svg class="notification-filter-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true">
              <rect x="4.5" y="5" width="15" height="14" rx="1.6"/>
              <path d="M8 8.8h8v3H8z" stroke-width="1.5"/>
              <path d="M8 14.8h8M8 17.2h5" stroke-width="1.5"/>
            </svg>
            <span>Daily briefings</span>
          </a>
        </nav>
        ${entriesBlock}
        ${moreBlock}
      </section>
      <footer class="site-footer">
        <p><span class="footer-copyright">© ${data.currentYear}</span> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal" target="_blank" rel="noreferrer">GitHub</a> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal-desktop" target="_blank" rel="noreferrer">Desktop app</a></p>
      </footer>
    </main>
  </body>
</html>
`;
}

function renderBriefingEntry(entry: BriefingEntryData, open: boolean): string {
  const bullets = entry.bullets
    .map((bullet) => {
      const links = bullet.items
        .filter((item) => isHttpUrl(item.url))
        .map(
          (item) =>
            `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.title)}</a>`,
        )
        .join('<span class="digest-bullet-sep" aria-hidden="true">·</span>');
      const sourcesBlock = links
        ? `
              <p class="digest-bullet-sources">${links}</p>`
        : "";
      return `
            <li class="digest-bullet">
              <p class="digest-bullet-text">${escapeHtml(bullet.text)}</p>${sourcesBlock}
            </li>`;
    })
    .join("");
  return `<details class="briefing-entry" id="briefing-${entry.id}" data-notification-type="briefing" data-created-at="${escapeHtml(entry.createdAt)}"${open ? " open" : ""}>
          <summary class="briefing-summary">
            <span class="briefing-chevron" aria-hidden="true"></span>
            <span class="briefing-summary-text">
              <span class="briefing-date">${escapeHtml(formatBriefingDate(entry.createdAt))}</span>
              <span class="briefing-headline">${escapeHtml(entry.headline)}</span>
            </span>
          </summary>
          <div class="briefing-content">
            <ul class="digest-bullets">${bullets}
            </ul>
          </div>
        </details>`;
}

function formatBriefingDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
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
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()} · ${hh}:${mm} UTC`;
}

function isHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
