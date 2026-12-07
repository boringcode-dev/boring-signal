-- The seed no longer includes a Security category. Databases that applied
-- 0020 before this change still hold it, so remove the category and its
-- links explicitly (foreign-key cascade is not relied on here).
DELETE FROM category_sources
WHERE category_id IN (SELECT id FROM categories WHERE name = 'Security');

DELETE FROM categories WHERE name = 'Security';
