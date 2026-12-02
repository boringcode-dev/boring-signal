-- The hourly embedding backfill asks for rows whose embedding_json is NULL.
-- Without a partial index the planner scans idx_items_last_seen over every
-- item just to discover there are none; this index covers exactly the rows
-- the backfill can use.
CREATE INDEX IF NOT EXISTS idx_items_missing_embedding
    ON items(last_seen_at DESC)
    WHERE embedding_json IS NULL;
