CREATE TABLE entries (
  id TEXT PRIMARY KEY NOT NULL,
  parent_id TEXT REFERENCES entries(id),
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'file')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  search_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  size INTEGER,
  mime TEXT,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('pending', 'ready', 'deleting')),
  CHECK (
    (kind = 'folder' AND size IS NULL AND mime IS NULL AND status = 'ready') OR
    (kind = 'file' AND size IS NOT NULL AND size >= 0 AND mime IS NOT NULL)
  )
);

CREATE INDEX entries_folder_listing ON entries(parent_id, kind DESC, search_name, id) WHERE status = 'ready';
CREATE UNIQUE INDEX folders_unique_name ON entries(coalesce(parent_id, ''), lower(name)) WHERE kind = 'folder';

CREATE TRIGGER entries_validate_parent BEFORE INSERT ON entries
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM entries WHERE id = NEW.parent_id AND kind = 'folder'
)
BEGIN
  SELECT RAISE(ABORT, 'invalid_parent');
END;

CREATE TABLE storage_usage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes BETWEEN 0 AND 9000000000)
);

INSERT INTO storage_usage(id) VALUES (1);

CREATE TRIGGER entries_reserve_bytes BEFORE INSERT ON entries
WHEN NEW.kind = 'file'
BEGIN
  SELECT CASE WHEN (SELECT bytes FROM storage_usage WHERE id = 1) + NEW.size > 9000000000
    THEN RAISE(ABORT, 'storage_full') END;
  UPDATE storage_usage SET bytes = bytes + NEW.size WHERE id = 1;
END;

CREATE TRIGGER entries_release_bytes AFTER DELETE ON entries
WHEN OLD.kind = 'file'
BEGIN
  UPDATE storage_usage SET bytes = bytes - OLD.size WHERE id = 1;
END;

CREATE TABLE sessions (
  hash TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX sessions_expiry ON sessions(expires_at);
