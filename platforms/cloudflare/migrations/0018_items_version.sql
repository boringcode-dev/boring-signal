-- Personalized caches key on source freshness, but prune, feed removal, and
-- embedding backfills mutate items without advancing sync_state. This
-- counter changes on every item write so those cache keys invalidate too.
INSERT INTO item_counters (name, value)
VALUES ('items_version', 0)
ON CONFLICT(name) DO NOTHING;

CREATE TRIGGER IF NOT EXISTS items_version_after_insert
AFTER INSERT ON items
BEGIN
    UPDATE item_counters SET value = value + 1 WHERE name = 'items_version';
END;

CREATE TRIGGER IF NOT EXISTS items_version_after_update
AFTER UPDATE ON items
BEGIN
    UPDATE item_counters SET value = value + 1 WHERE name = 'items_version';
END;

CREATE TRIGGER IF NOT EXISTS items_version_after_delete
AFTER DELETE ON items
BEGIN
    UPDATE item_counters SET value = value + 1 WHERE name = 'items_version';
END;
