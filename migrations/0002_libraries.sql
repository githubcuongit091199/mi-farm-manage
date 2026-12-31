ALTER TABLE entries ADD COLUMN is_library INTEGER NOT NULL DEFAULT 0
  CHECK (is_library = 0 OR (is_library = 1 AND kind = 'folder' AND parent_id IS NULL));

DROP INDEX folders_unique_name;
CREATE UNIQUE INDEX folders_unique_name ON entries(coalesce(parent_id, ''), lower(name))
  WHERE kind = 'folder' AND is_library = 0;
CREATE UNIQUE INDEX libraries_unique_name ON entries(lower(name)) WHERE is_library = 1;
