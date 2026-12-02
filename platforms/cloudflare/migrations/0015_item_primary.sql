-- The All view shows one card per story cluster. Computing the survivor
-- with ROW_NUMBER() over the whole table made every unfiltered home/feed
-- cache miss scan all items. feed_sort_at is generated from the row so it
-- cannot drift; is_primary marks the cluster survivor (unclustered rows are
-- always primary), and the write paths re-elect affected clusters.
ALTER TABLE items ADD COLUMN feed_sort_at TEXT
    GENERATED ALWAYS AS (coalesce(published_at, first_seen_at)) VIRTUAL;
ALTER TABLE items ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 1;

UPDATE items SET is_primary = 0 WHERE cluster_id IS NOT NULL;
UPDATE items SET is_primary = 1 WHERE id IN (
    SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER (
            PARTITION BY cluster_id
            ORDER BY feed_sort_at DESC, first_seen_at DESC,
                source_rank ASC, source ASC, external_id ASC
        ) AS rn
        FROM items
        WHERE cluster_id IS NOT NULL
    )
    WHERE rn = 1
);

CREATE INDEX IF NOT EXISTS idx_items_primary_feed_order
    ON items(is_primary, feed_sort_at DESC, first_seen_at DESC,
        source_rank ASC, source ASC, external_id ASC);
