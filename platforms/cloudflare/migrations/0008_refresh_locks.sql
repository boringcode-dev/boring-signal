-- Per-source refresh locks. Both the Queue consumer (the cron path) and the
-- synchronous /internal/refresh/:source route (the manual path) acquire this
-- lock before calling refreshOne, so two refresh paths can never interleave
-- their items/sync_state writes for the same source. A row whose
-- locked_until has passed is treated as free, so a crashed invocation cannot
-- block a source forever.
CREATE TABLE IF NOT EXISTS refresh_locks (
  source TEXT PRIMARY KEY,
  locked_until TEXT NOT NULL
);
