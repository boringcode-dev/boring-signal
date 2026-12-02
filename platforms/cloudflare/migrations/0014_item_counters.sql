-- /healthz reports the stored item total. COUNT(*) scans every row, and D1
-- meters rows scanned as rows read; this counter row is maintained by
-- triggers so the health check reads exactly one row. The initial INSERT
-- backfills the count for databases that already have items.
CREATE TABLE IF NOT EXISTS item_counters (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);

INSERT INTO item_counters (name, value)
VALUES ('items_total', (SELECT COUNT(*) FROM items))
ON CONFLICT(name) DO NOTHING;

CREATE TRIGGER IF NOT EXISTS items_total_after_insert
AFTER INSERT ON items
BEGIN
    UPDATE item_counters SET value = value + 1 WHERE name = 'items_total';
END;

CREATE TRIGGER IF NOT EXISTS items_total_after_delete
AFTER DELETE ON items
BEGIN
    UPDATE item_counters SET value = value - 1 WHERE name = 'items_total';
END;
