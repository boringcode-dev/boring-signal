-- Momentum ranks by star/point velocity, previously read per row with a
-- JSON1 expression. A generated column exposes the same value to an index;
-- the write path already stores the velocity fields in metadata, so no
-- application change is needed to keep it current.
ALTER TABLE items ADD COLUMN velocity REAL
    GENERATED ALWAYS AS (
      coalesce(CASE
        WHEN source = 'github'
          THEN json_extract(metadata_json, '$.star_velocity')
        WHEN source = 'hackernews'
          THEN json_extract(metadata_json, '$.points_velocity')
      END, 0)
    ) VIRTUAL;

CREATE INDEX IF NOT EXISTS idx_items_velocity_order
    ON items(velocity DESC, feed_sort_at DESC, first_seen_at DESC,
        source_rank ASC, source ASC, external_id ASC);
