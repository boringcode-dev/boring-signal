-- Feed categories are free-text interest groups over sources. The admin app
-- owns every write; this migration creates and seeds the tables the public
-- app reads. `source` uses the same key space as items.source: a built-in
-- key or `feed:<id>`.
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS category_sources (
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  PRIMARY KEY (category_id, source)
);

CREATE INDEX IF NOT EXISTS idx_category_sources_source ON category_sources(source);

INSERT INTO categories (name, sort_order) VALUES
  ('Technology', 0),
  ('Software Engineering', 1),
  ('AI & Machine Learning', 2),
  ('Startups & Industry', 3),
  ('Cloud & Infrastructure', 4),
  ('Data & Databases', 5),
  ('Distributed Systems', 6),
  ('Developer Tools & Open Source', 7),
  ('Frontend & Design', 8),
  ('Systems & Performance', 9),
  ('Engineering Leadership & Careers', 10),
  ('Fintech & Payments', 11);

INSERT INTO category_sources (category_id, source)
SELECT id, 'hackernews' FROM categories WHERE name = 'Technology';
INSERT INTO category_sources (category_id, source)
SELECT id, 'github' FROM categories WHERE name = 'Software Engineering';
INSERT INTO category_sources (category_id, source)
SELECT id, 'huggingface' FROM categories WHERE name = 'AI & Machine Learning';
INSERT INTO category_sources (category_id, source)
SELECT id, 'github' FROM categories WHERE name = 'Developer Tools & Open Source';
