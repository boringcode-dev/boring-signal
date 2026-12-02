// The source registry: the three built-in adapters plus one RssSource per
// enabled user feed (issue #39).

import type { FeedItem, FeedRecord } from "../domain.ts";
import { gitHubTrendingSource } from "./github.ts";
import { hackerNewsSource } from "./hackernews.ts";
import { huggingFacePapersSource } from "./huggingface.ts";
import { RssSource } from "./rss.ts";

export interface SourceFetchResult {
  items: FeedItem[];
  /** Upstream reported the stored snapshot is current (HTTP 304); refresh
   * must record a success without touching stored items. */
  notModified?: boolean;
  /** The document parsed but contains no entries. Distinct from a malformed
   * document (which throws) so a brand-new feed is a success, not a parse
   * failure. */
  empty?: boolean;
}

export interface Source {
  key(): string;
  label(): string;
  homepageUrl(): string;
  fetch(): Promise<FeedItem[]>;
  /**
   * Optional richer fetch used by refreshOne when present. RssSource
   * reports conditional-GET 304s through it; built-in adapters only
   * implement fetch().
   */
  fetchResult?(): Promise<SourceFetchResult>;
  /**
   * Optional presentation hint: an absolute URL for the source's icon.
   * User feeds point this at the site's favicon so filters and dialogs show
   * the publication rather than a generic feed glyph; built-ins use their
   * bundled icons and omit it.
   */
  iconUrl?(): string | undefined;
}

/**
 * Builds the source registry. Callers in the platform layer pass rows from
 * FeedRepository.listFeeds(); the argument is optional so health, digests,
 * and tests can still ask for the built-in set alone. Disabled feeds stay
 * stored but are not fetched.
 */
export function build(feeds: FeedRecord[] = []): Source[] {
  return [
    hackerNewsSource,
    gitHubTrendingSource,
    huggingFacePapersSource,
    ...feeds.filter((feed) => feed.enabled).map((feed) => new RssSource(feed)),
  ];
}
