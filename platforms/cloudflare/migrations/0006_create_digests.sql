-- One row per generated daily briefing. window_end is the sync_state
-- success stamp whose items the briefing covers, so a digest is reused (not
-- regenerated) until sources refresh again. body_json holds the validated
-- headline/bullets/itemKey citations produced by the model.
CREATE TABLE IF NOT EXISTS digests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    source_scope TEXT NOT NULL,
    body_json TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- Latest-window lookup: SELECT ... WHERE source_scope = ? ORDER BY
-- window_end DESC, id DESC LIMIT 1.
CREATE INDEX IF NOT EXISTS idx_digests_scope_window
    ON digests(source_scope, window_end DESC, id DESC);
