-- Site icons for user feeds. The Worker fetches the feed site's
-- conventional /favicon.ico once, stores the bytes here, and serves them at
-- /feed-icons/<feed id> with long browser cache headers. Persisting the
-- bytes (not just an edge cache entry) means a cold colo or an evicted edge
-- copy reads D1 instead of re-fetching the upstream site. Rows are removed
-- together with their feed.
CREATE TABLE IF NOT EXISTS feed_icons (
  feed_id INTEGER PRIMARY KEY,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  fetched_at TEXT NOT NULL
);
