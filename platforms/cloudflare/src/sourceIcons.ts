// Icon URLs for the source registry, shared by the home filter bar, the
// Settings dialog registry, and the /status dashboard. Built-ins use their
// bundled glyphs; user feeds use the Worker's cached icon route, which
// fetches the site's favicon once, stores it in D1, and serves it with a
// long browser cache (see feedIcons.ts).

import type { SidebarSourceLink } from "../../../core/render.ts";
import type { Source } from "../../../core/sources/index.ts";
import { FEED_FALLBACK_ICON, feedIconPath } from "./feedIcons.ts";

export function sourceIconPath(source: Source): string | undefined {
  const key = source.key();
  if (key.startsWith("feed:")) {
    const id = Number(key.slice("feed:".length));
    return Number.isInteger(id) && id > 0
      ? feedIconPath(id)
      : FEED_FALLBACK_ICON;
  }
  switch (key) {
    case "hackernews":
      return "/static/source-icons/hackernews.svg";
    case "github":
      return "/static/source-icons/github.svg";
    case "huggingface":
      return "/static/source-icons/huggingface.svg";
    default:
      return undefined;
  }
}

/** The source links shared by every SSR page's sidebar and by the client's
 * embedded source registry; every entry carries a guaranteed icon. */
export function toSidebarSources(sources: Source[]): SidebarSourceLink[] {
  return sources.map((source) => ({
    key: source.key(),
    label: source.label(),
    iconPath: sourceIconPath(source) ?? FEED_FALLBACK_ICON,
  }));
}
