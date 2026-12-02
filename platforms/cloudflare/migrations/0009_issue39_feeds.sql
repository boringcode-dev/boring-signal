-- User-managed RSS/Atom feeds (issue #39). A row is configuration, not a
-- snapshot: core/sources/index.ts's registry turns each enabled row into an
-- RssSource whose source key is `feed:<id>`, and refresh writes the outcome
-- back here. `etag`/`last_modified` hold the upstream validators so the next
-- fetch can send If-None-Match/If-Modified-Since and accept a 304.
CREATE TABLE IF NOT EXISTS feeds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  site_url TEXT NOT NULL DEFAULT '',
  etag TEXT,
  last_modified TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fetched_at TEXT,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_feeds_enabled ON feeds (enabled, id);
