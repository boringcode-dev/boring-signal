-- Anonymous multi-device sync (issue #46): one JSON state blob per sync key.
-- The client sends its key in the X-Sync-Key header and only its SHA-256
-- hash is stored here, so this table is useless without the key itself.
--
-- Deliberately NOT named sync_state: that table (0001_init.sql) holds
-- per-source refresh state. client_sync_state keeps the two concepts apart
-- without touching the existing schema.

CREATE TABLE IF NOT EXISTS client_sync_state (
    key_hash TEXT PRIMARY KEY,
    blob_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
