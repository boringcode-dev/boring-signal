-- Custom feed display order, owned and written by boring-signal-admin.
ALTER TABLE feeds ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
