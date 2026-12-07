import { describe, expect, it } from "vitest";
import type { SyncState } from "../domain.ts";
import { buildSourceHealthReport } from "../health.ts";
import { formatHealthDuration, renderStatusPage } from "../statusPage.ts";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function at(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function render(
  states: Record<string, SyncState>,
  alertFailureThreshold = 3,
): string {
  const health = buildSourceHealthReport(
    [
      { key: "hackernews", label: "Hacker News" },
      { key: "github", label: "GitHub Trending" },
      { key: "huggingface", label: "Hugging Face Trending Papers" },
    ],
    states,
    NOW,
  );
  return renderStatusPage({
    health,
    checkedAtIso: new Date(NOW).toISOString(),
    alertFailureThreshold,
    sidebarSources: [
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
    ],
    categoryRegistry: [],
    currentYear: 2026,
    canonicalUrl: "https://example.com/status",
    appVersion: "test",
    inlineCss: ":root{--bg:#000}",
    themeInitScript: "document.documentElement.dataset.theme='dark';",
    appScriptUrl: "/static/app.js",
  });
}

describe("renderStatusPage", () => {
  it("renders the shared sidebar feed navigation", () => {
    const html = render({});
    expect(html).toContain('class="controls-row sidebar-only"');
    expect(html).toContain('href="/?source=github"');
    expect(html).toContain('id="signal-search"');
    expect(html).toContain('data-sidebar-source="github"');
    expect(html).toContain('data-refresh-button');
    expect(html).toContain('data-source-config-dialog');
    expect(html).toContain('src="/static/app.js"');
    expect(html).toContain(
      'data-source-registry="[{&quot;key&quot;:&quot;hackernews&quot;',
    );
  });

  it("renders per-source state, last success, and freshness detail", () => {
    const html = render({
      hackernews: {
        source: "hackernews",
        lastAttemptAt: at(5 * MINUTE),
        lastSuccessAt: at(35 * MINUTE),
        lastError:
          "unexpected status 503: upstream returned an HTML error page",
        lastErrorKind: "http_error",
        consecutiveFailures: 1,
        itemCount: 20,
      },
      github: {
        source: "github",
        lastAttemptAt: at(10 * MINUTE),
        lastSuccessAt: at(3 * HOUR),
        lastError: "fetch failed",
        lastErrorKind: "unreachable",
        consecutiveFailures: 3,
        itemCount: 20,
      },
      huggingface: {
        source: "huggingface",
        lastAttemptAt: at(20 * HOUR),
        lastSuccessAt: at(20 * HOUR),
        itemCount: 50,
      },
    });

    expect(html).toContain("Source status");
    expect(html).toContain("1 degraded, 1 stalled");
    expect(html).toContain('class="status-chip status-chip--degraded">Degraded');
    expect(html).toContain('class="status-chip status-chip--stalled">Stalled');
    expect(html).toContain('class="status-chip status-chip--ok">OK');
    expect(html).toContain("35m ago");
    expect(html).toContain("Within the 2h SLO.");
    expect(html).toContain("Stale — 1h past the 2h SLO.");
    expect(html).toContain("Within the 26h SLO.");
    expect(html).toContain("5m ago — failed");
    expect(html).toContain("status-error-kind");
    expect(html).toContain("http_error");
    expect(html).toContain("3 consecutive failed refreshes — alert threshold reached");
    expect(html).toContain("alert after 3 consecutive failed refreshes");
  });

  it("marks a source that never succeeded as stalled", () => {
    const html = render({
      hackernews: { source: "hackernews", itemCount: 0 },
    });
    expect(html).toContain("Never");
    expect(html).toContain("No successful refresh yet — 2h SLO.");
    expect(html).toContain('data-state="stalled"');
  });

  it("escapes stored upstream error text", () => {
    const html = render({
      hackernews: {
        source: "hackernews",
        lastAttemptAt: at(5 * MINUTE),
        lastSuccessAt: at(30 * MINUTE),
        lastError: 'unexpected status 500: <script>alert("x")</script>',
        lastErrorKind: "http_error",
        consecutiveFailures: 1,
        itemCount: 20,
      },
    });
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert");
  });

  it("loads the history-aware back script and links back to the feed", () => {
    const html = render({});
    expect(html).toContain('<script src="/static/status.js?v=2" defer></script>');
    expect(html).toContain('class="pill-button status-back" href="/"');
    expect(html).toContain('name="robots" content="noindex"');
  });
});

describe("formatHealthDuration", () => {
  it("formats sub-minute, minute, hour, and day spans", () => {
    expect(formatHealthDuration(0)).toBe("just now");
    expect(formatHealthDuration(30_000)).toBe("just now");
    expect(formatHealthDuration(12 * MINUTE)).toBe("12m");
    expect(formatHealthDuration(3 * HOUR + 20 * MINUTE)).toBe("3h 20m");
    expect(formatHealthDuration(2 * HOUR)).toBe("2h");
    expect(formatHealthDuration(50 * HOUR)).toBe("2d 2h");
  });
});
