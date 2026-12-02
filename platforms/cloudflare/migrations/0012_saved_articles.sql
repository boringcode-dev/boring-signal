-- Full-text read-later archive (issue #48).
--
-- Deliberately independent of `items`: the weekly prune deletes feed rows,
-- but a bookmarked article's archived blocks must survive it. Rows are keyed
-- by the SHA-256 hash of the client's sync key (or its on-device archive
-- key) plus the article URL, so an archived body is only ever readable by
-- the key that wrote it and is never rendered on a public route.
-- `blocks_json` stores the validated preview payload (the same JSON shape
-- `/api/preview` returns); `size_bytes` is its UTF-8 byte length, used for
-- the per-key storage cap and oldest-first eviction.
CREATE TABLE IF NOT EXISTS saved_articles (
  key_hash TEXT NOT NULL,
  url TEXT NOT NULL,
  item_key TEXT NOT NULL,
  title TEXT NOT NULL,
  source TEXT NOT NULL,
  blocks_json TEXT NOT NULL,
  archived_at TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  PRIMARY KEY (key_hash, url)
);

CREATE INDEX IF NOT EXISTS idx_saved_articles_key_archived
  ON saved_articles(key_hash, archived_at DESC);
