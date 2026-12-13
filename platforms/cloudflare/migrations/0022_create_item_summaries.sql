CREATE TABLE item_summaries (
  url TEXT PRIMARY KEY,
  summary_markdown TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL
);
