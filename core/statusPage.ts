// Server-rendered /status page: per-source health against the freshness SLO
// defined in core/health.ts. Kept out of core/render.ts so the feed renderer
// stays untouched by the status page's markup, and mirroring the
// notifications page's server-rendered, no-client-JS conventions.

import type { SourceHealth } from "./health.ts";
import { HEALTH_MS_PER_HOUR, HEALTH_MS_PER_MINUTE } from "./health.ts";
import {
  escapeHtml,
  renderAppDialogs,
  renderHeaderActions,
  renderSidebarControls,
  renderSidebarFooter,
  type CategoryRegistryEntry,
  type SidebarSourceLink,
} from "./render.ts";

export interface StatusPageData {
  health: SourceHealth[];
  checkedAtIso: string;
  alertFailureThreshold: number;
  sidebarSources: SidebarSourceLink[];
  categoryRegistry: CategoryRegistryEntry[];
  currentYear: number;
  canonicalUrl: string;
  appVersion: string;
  inlineCss: string;
  themeInitScript: string;
  /** Content-hashed /static/app.js; wires the shared header actions. */
  appScriptUrl: string;
  /** Present when the digest feature is enabled; drives the bell. */
  notificationsHref?: string;
}

const STATE_LABELS: Record<SourceHealth["state"], string> = {
  ok: "OK",
  degraded: "Degraded",
  stalled: "Stalled",
};

function sourceIconPath(source: string): string {
  switch (source) {
    case "hackernews":
      return "/static/source-icons/hackernews.svg";
    case "github":
      return "/static/source-icons/github.svg";
    case "huggingface":
      return "/static/source-icons/huggingface.svg";
    default:
      // Callers normally pass a feed's favicon through iconPath; this is the
      // fallback for a health source rendered without one.
      return source.startsWith("feed:")
        ? "/static/source-icons/rss.svg"
        : "";
  }
}

/** Compact human duration: "just now", "12m", "3h 20m", "2d 4h". */
export function formatHealthDuration(ms: number): string {
  const safeMs = Math.max(0, ms);
  const minutes = Math.floor(safeMs / HEALTH_MS_PER_MINUTE);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 48) {
    return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
}

function formatSlo(maxStalenessMs: number): string {
  const hours = maxStalenessMs / HEALTH_MS_PER_HOUR;
  return Number.isInteger(hours)
    ? `${hours}h`
    : formatHealthDuration(maxStalenessMs);
}

export function formatUtcTimestamp(iso: string): string {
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

function overallSummary(health: SourceHealth[]): string {
  if (health.length === 0) return "No sources configured.";
  const degraded = health.filter((entry) => entry.state === "degraded").length;
  const stalled = health.filter((entry) => entry.state === "stalled").length;
  if (degraded === 0 && stalled === 0) return "All sources are fresh.";
  const attention = degraded + stalled;
  const parts: string[] = [];
  if (degraded > 0) parts.push(`${degraded} degraded`);
  if (stalled > 0) parts.push(`${stalled} stalled`);
  return `${attention} of ${health.length} source${health.length === 1 ? "" : "s"} ${attention === 1 ? "needs" : "need"} attention - ${parts.join(", ")}.`;
}

function renderSourceHealth(
  health: SourceHealth,
  alertFailureThreshold: number,
): string {
  const slo = formatSlo(health.maxStalenessMs);
  const successText =
    health.lastSuccessAt && health.ageMs !== null
      ? `${formatHealthDuration(health.ageMs)} ago · ${formatUtcTimestamp(health.lastSuccessAt)}`
      : "Never";
  const freshnessText =
    health.ageMs === null
      ? `No successful refresh yet - ${slo} SLO.`
      : health.stale
        ? `Stale - ${formatHealthDuration(health.staleByMs)} past the ${slo} SLO.`
        : `Within the ${slo} SLO.`;
  const attemptText =
    health.lastAttemptAt && health.attemptAgeMs !== null
      ? `${formatHealthDuration(health.attemptAgeMs)} ago - ${
          health.latestAttemptFailed ? "failed" : "succeeded"
        }`
      : "Never";
  const errorBlock =
    health.latestAttemptFailed && health.lastError
      ? `
        <p class="status-source-error">${health.lastErrorKind ? `<span class="status-error-kind">${escapeHtml(health.lastErrorKind)}</span>` : ""}<span class="status-error-message">${escapeHtml(health.lastError)}</span></p>`
      : "";
  const failuresText =
    health.consecutiveFailures > 0
      ? `<p class="status-source-failures">${health.consecutiveFailures} consecutive failed refresh${health.consecutiveFailures === 1 ? "" : "es"}${
          health.consecutiveFailures >= alertFailureThreshold
            ? " - alert threshold reached"
            : ""
        }</p>`
      : "";
  return `
        <article class="status-source" data-source="${escapeHtml(health.source)}" data-state="${escapeHtml(health.state)}">
          <div class="status-source-head">
            <p class="status-source-name"><img class="source-icon-image source-icon-image--host source-icon-image--${escapeHtml(health.source)}" src="${escapeHtml(health.iconPath ?? sourceIconPath(health.source))}" alt="" aria-hidden="true" /><span>${escapeHtml(health.label)}</span></p>
            <span class="status-chip status-chip--${escapeHtml(health.state)}">${escapeHtml(STATE_LABELS[health.state])}</span>
          </div>
          <dl class="status-source-meta">
            <div><dt>Last success</dt><dd>${escapeHtml(successText)}</dd></div>
            <div><dt>Freshness SLO</dt><dd>${escapeHtml(freshnessText)}</dd></div>
            <div><dt>Last attempt</dt><dd>${escapeHtml(attemptText)}</dd></div>
          </dl>${errorBlock}${failuresText}
        </article>`;
}

/**
 * The status page's only client behavior is history-aware back navigation
 * (status.js); health itself is a point-in-time server render, and the page
 * is small enough that a reload is the refresh mechanism. Every interpolated
 * value goes through escapeHtml.
 */
export function renderStatusPage(data: StatusPageData): string {
  const sourcesBlock =
    data.health.length > 0
      ? `<section class="status-list" aria-label="Source health">
        ${data.health.map((health) => renderSourceHealth(health, data.alertFailureThreshold)).join("\n        ")}
      </section>`
      : `<div class="empty-state">No sources configured.</div>`;
  return `<!doctype html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>signal. - source status</title>
    <meta name="application-name" content="signal." />
    <meta name="description" content="Per-source refresh health and freshness SLOs for signal." />
    <link rel="canonical" href="${escapeHtml(data.canonicalUrl)}" />
    <meta name="robots" content="noindex" />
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
    <script>${data.themeInitScript}</script>
    <style>${data.inlineCss}</style>
    <script src="${escapeHtml(data.appScriptUrl)}" defer></script>
    <script src="/static/status.js?v=2" defer></script>
  </head>
  <body data-app-version="${escapeHtml(data.appVersion)}" data-source-registry="${escapeHtml(JSON.stringify(data.sidebarSources))}" data-category-registry="${escapeHtml(JSON.stringify(data.categoryRegistry))}">
    <header class="shell page-header status-header">
      <div class="toast" data-toast role="status" aria-live="polite" popover="manual"></div>
      <div class="header-top">
        <h1 class="brand"><img class="brand-mark" src="/favicon.svg?v=9" alt="" aria-hidden="true" /><span>signal</span></h1>
        <a class="pill-button status-back" href="/">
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
    <main class="shell page-body status-body">
      <section class="status-panel" aria-labelledby="status-title">
        <div class="status-heading">
          <h2 class="status-title" id="status-title">Source status</h2>
          <p class="status-copy">${escapeHtml(overallSummary(data.health))} Freshness SLOs are measured from each source's last successful refresh; a source that is quiet but fresh stays OK.</p>
        </div>
        <p class="status-checked">Checked ${escapeHtml(formatUtcTimestamp(data.checkedAtIso))} · alert after ${data.alertFailureThreshold} consecutive failed refresh${data.alertFailureThreshold === 1 ? "" : "es"}</p>
        ${sourcesBlock}
      </section>
      <footer class="site-footer">
        <p><span class="footer-copyright">© ${data.currentYear}</span> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal" target="_blank" rel="noreferrer">GitHub</a> <span class="footer-sep">·</span> <a class="footer-link" href="https://github.com/boringcode-dev/boring-signal-desktop" target="_blank" rel="noreferrer">Desktop app</a></p>
      </footer>
    </main>
  </body>
</html>
`;
}
