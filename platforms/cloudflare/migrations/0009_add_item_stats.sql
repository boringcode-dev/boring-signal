-- Numeric observations recorded once per successful refresh (GitHub total
-- stars, Hacker News score). core/momentum.ts derives 24h/7d deltas from
-- these rows; saveSnapshot prunes observations older than its 8-day window.
CREATE TABLE IF NOT EXISTS item_stats (
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    value INTEGER NOT NULL,
    PRIMARY KEY (source, external_id, observed_at)
);

CREATE INDEX IF NOT EXISTS idx_item_stats_source_observed
    ON item_stats(source, observed_at);
