-- Manual feed name, owned and written by boring-signal-admin. The refresh path
-- keeps tracking the feed document's own <title> in feeds.title; a non-empty
-- title_override wins wherever the feed is labelled, so an admin edit survives
-- the next successful fetch.
ALTER TABLE feeds ADD COLUMN title_override TEXT NOT NULL DEFAULT '';
