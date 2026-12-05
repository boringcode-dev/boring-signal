-- The home page edge cache keys on feed configuration, but a feed write from
-- boring-signal-admin does not change APP_VERSION or anything else in the key.
-- This counter changes only when a feeds column rendered into the source
-- registry changes; refresh bookkeeping (last_fetched_at, last_error, etag,
-- last_modified) leaves it alone.
INSERT INTO item_counters (name, value)
VALUES ('feeds_version', 0)
ON CONFLICT(name) DO NOTHING;

CREATE TRIGGER IF NOT EXISTS feeds_version_after_insert
AFTER INSERT ON feeds
BEGIN
    UPDATE item_counters SET value = value + 1 WHERE name = 'feeds_version';
END;

CREATE TRIGGER IF NOT EXISTS feeds_version_after_delete
AFTER DELETE ON feeds
BEGIN
    UPDATE item_counters SET value = value + 1 WHERE name = 'feeds_version';
END;

CREATE TRIGGER IF NOT EXISTS feeds_version_after_config_update
AFTER UPDATE OF sort_order, enabled, url, title, site_url ON feeds
WHEN OLD.sort_order IS NOT NEW.sort_order
    OR OLD.enabled IS NOT NEW.enabled
    OR OLD.url IS NOT NEW.url
    OR OLD.title IS NOT NEW.title
    OR OLD.site_url IS NOT NEW.site_url
BEGIN
    UPDATE item_counters SET value = value + 1 WHERE name = 'feeds_version';
END;
