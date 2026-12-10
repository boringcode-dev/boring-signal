// Pure sitemap.xml serializer for the crawlable HTML surface: the home page
// plus every stored item permalink. Item rows are pruned weekly, so the
// caller passes only rows that are still stored - a stale <loc> would 404.
//
// Like the feed serializers, output is plain string building with untrusted
// ids escaped, so a render stays well inside the Workers Free CPU budget.

import { escapeXml, itemPermalink } from "./feed.ts";

export interface SitemapEntry {
  source: string;
  externalId: string;
  /** ISO 8601 timestamp for the item's last content change. */
  lastmod?: string;
}

export function renderSitemap(
  origin: string,
  entries: SitemapEntry[],
): string {
  const base = origin.replace(/\/+$/, "");
  const urls = [`  <url>\n    <loc>${escapeXml(`${base}/`)}</loc>\n  </url>`];
  for (const entry of entries) {
    const loc = escapeXml(itemPermalink(base, entry.source, entry.externalId));
    const lastmod = entry.lastmod
      ? `\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`
      : "";
    urls.push(`  <url>\n    <loc>${loc}</loc>${lastmod}\n  </url>`);
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}
