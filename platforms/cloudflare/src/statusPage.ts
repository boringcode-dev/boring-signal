// Server-rendered /status handler. The derivation is pure (core/health.ts);
// this adapter only supplies D1 state, config, and the inlined shell assets.

import { buildSourceHealthReport } from "../../../core/health.ts";
import { renderStatusPage } from "../../../core/statusPage.ts";
import type { Source } from "../../../core/sources/index.ts";
import { digestEnabled, loadConfig } from "./config.ts";
import { buildCategoryRegistry } from "./registry.ts";
import { sourceIconPath, toSidebarSources } from "./sourceIcons.ts";
import type { Env } from "./env.d.ts";
import type { CategoryRecord, D1Repository } from "./repository.ts";

export interface StatusPageOptions {
  url: URL;
  env: Env;
  repo: D1Repository;
  sources: Source[];
  categories: CategoryRecord[];
  loadAsset: (path: string) => Promise<string>;
  /** Content-hashed /static/app.js; wires the shared header actions. */
  appScriptUrl: string;
}

export async function handleStatusPage(
  options: StatusPageOptions,
): Promise<Response> {
  const { url, env, repo, sources, categories, loadAsset, appScriptUrl } =
    options;
  const config = loadConfig(env);
  const nowMs = Date.now();
  const states = await repo.listSourceStates();
  const health = buildSourceHealthReport(
    sources.map((source) => ({
      key: source.key(),
      label: source.label(),
      iconPath: sourceIconPath(source),
    })),
    states,
    nowMs,
    { maxStalenessMs: config.sourceMaxStalenessMs },
  );
  const [inlineCss, themeInitScript] = await Promise.all([
    loadAsset("/static/style.css"),
    loadAsset("/static/theme-init.js"),
  ]);
  const html = renderStatusPage({
    health,
    checkedAtIso: new Date(nowMs).toISOString(),
    alertFailureThreshold: config.healthFailureAlertThreshold,
    sidebarSources: toSidebarSources(sources),
    categoryRegistry: buildCategoryRegistry(categories, sources),
    currentYear: new Date(nowMs).getUTCFullYear(),
    canonicalUrl: `${url.origin}${url.pathname}`,
    appVersion: env.APP_VERSION?.trim() || "dev",
    inlineCss,
    themeInitScript,
    appScriptUrl,
    notificationsHref: digestEnabled(env) ? "/notifications" : undefined,
  });
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Always revalidate: health must never be served from a browser cache.
      "Cache-Control": "private, no-store",
    },
  });
}
