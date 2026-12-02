-- Lexical BM25 index for hybrid search (issue #44). External-content FTS5:
-- the index stores only postings, `items` stays the single source of truth.
--
-- Trigger order matters. The AFTER UPDATE trigger must issue the FTS5
-- 'delete' command with the OLD values before inserting the new row; an
-- in-place update of an external-content row corrupts the index
-- (SQLITE_CORRUPT_VTAB). Never reorder or merge those two statements.
--
-- D1 caveat: a database export containing virtual tables is SQLite-CLI-only
-- and cannot be re-imported into D1. Restore from an export by re-running
-- the migrations and letting this backfill rebuild the index, or by
-- rebuilding with `INSERT INTO items_fts(items_fts) VALUES ('rebuild')`
-- after importing the base tables (see docs/RUNBOOK.md).

CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  title,
  summary,
  author,
  url,
  content='items',
  content_rowid='id',
  tokenize='unicode61'
);

CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title, summary, author, url)
  VALUES (new.id, new.title, new.summary, new.author, new.url);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, summary, author, url)
  VALUES ('delete', old.id, old.title, old.summary, old.author, old.url);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_au AFTER UPDATE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, summary, author, url)
  VALUES ('delete', old.id, old.title, old.summary, old.author, old.url);
  INSERT INTO items_fts(rowid, title, summary, author, url)
  VALUES (new.id, new.title, new.summary, new.author, new.url);
END;

-- Build the index from rows that already existed when this migration ran.
-- 'rebuild' clears and reindexes from the content table, so the statement is
-- safe even if this migration is re-applied (for example after a renumber
-- during review) and never duplicates postings.
INSERT INTO items_fts(items_fts) VALUES ('rebuild');
