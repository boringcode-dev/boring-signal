// Icon URLs for the source registry, shared by the home filter bar, the
// Settings dialog registry, and the /status dashboard. Built-ins use their
// bundled glyphs; user feeds carry their site's favicon through
// Source.iconUrl(), with the bundled RSS glyph as the client-side fallback.

import type { Source } from "../../../core/sources/index.ts";

export const FEED_FALLBACK_ICON = "/static/source-icons/rss.svg";

export function sourceIconPath(source: Source): string | undefined {
  const custom = source.iconUrl?.();
  if (custom) return custom;
  switch (source.key()) {
    case "hackernews":
      return "/static/source-icons/hackernews.svg";
    case "github":
      return "/static/source-icons/github.svg";
    case "huggingface":
      return "/static/source-icons/huggingface.svg";
    default:
      return source.key().startsWith("feed:") ? FEED_FALLBACK_ICON : undefined;
  }
}
