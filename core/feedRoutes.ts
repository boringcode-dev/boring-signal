// Route parsing for the published feeds and item permalinks. Pure so the
// validation rules (source keys, encoded GitHub `owner/repo` ids) are unit
// tested without a Worker; the platform router supplies the raw pathname
// from `URL.pathname`, and these parsers decode their own segments before
// delegating the stored-row lookup.

import type { FeedFormat } from "./feed.ts";

export interface FeedRoute {
  format: FeedFormat;
  /** Empty for the combined feed; otherwise a source key. */
  source: string;
}

export interface ItemRoute {
  source: string;
  externalId: string;
}

/** Parses /feed.xml, /feed.atom, /feed.json, and their per-source variants,
 * e.g. /feed/hackernews.xml. The caller validates the source key against its
 * registry, so an unknown source is a 404 rather than a silent fallback to
 * the combined feed. */
export function parseFeedPath(pathname: string): FeedRoute | null {
  const combined = /^\/feed\.(xml|atom|json)$/.exec(pathname);
  if (combined) {
    const format = feedFormatForExtension(combined[1]);
    return format ? { format, source: "" } : null;
  }
  const scoped = /^\/feed\/([^/]+)\.(xml|atom|json)$/.exec(pathname);
  if (!scoped) return null;
  const format = feedFormatForExtension(scoped[2]);
  if (!format) return null;
  let source: string;
  try {
    source = decodeURIComponent(scoped[1] ?? "");
  } catch {
    return null;
  }
  // Colons allow user-feed keys ("feed:12") in /feed/feed:12.xml.
  if (!/^[a-z0-9_:-]+$/i.test(source)) return null;
  return { format, source };
}

function feedFormatForExtension(
  extension: string | undefined,
): FeedFormat | null {
  switch (extension) {
    case "xml":
      return "rss";
    case "atom":
      return "atom";
    case "json":
      return "json";
    default:
      return null;
  }
}

/** Parses /item/:source/:externalId. Everything after the source segment is
 * the external id, so GitHub's `owner/repo` ids work unencoded, and
 * percent-encoded ids decode back to their stored form. */
export function parseItemPath(pathname: string): ItemRoute | null {
  if (!pathname.startsWith("/item/")) return null;
  const rest = pathname.slice("/item/".length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) return null;
  let source: string;
  let externalId: string;
  try {
    source = decodeURIComponent(rest.slice(0, slash));
    externalId = decodeURIComponent(rest.slice(slash + 1));
  } catch {
    return null;
  }
  // Colons allow user-feed keys ("feed:12") in /item/feed:12/:id.
  if (!/^[a-z0-9_:-]+$/i.test(source)) return null;
  if (externalId.length === 0 || externalId.length > 200) return null;
  if (/[\u0000-\u001f\u007f]/.test(externalId)) return null;
  if (externalId === "." || externalId === "..") return null;
  return { source, externalId };
}
