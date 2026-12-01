-- Cross-source story clusters (core/personalize/cluster.ts). cluster_id is
-- derived from the earliest-published member when a cluster is first formed
-- during a refresh and is never rewritten afterwards; NULL means the item has
-- no known duplicate. cluster_size is maintained on write and by the weekly
-- prune so it counts every stored member of the cluster.
ALTER TABLE items ADD COLUMN cluster_id TEXT;
ALTER TABLE items ADD COLUMN cluster_size INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_items_cluster_id
    ON items(cluster_id);
