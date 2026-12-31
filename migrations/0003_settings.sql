CREATE TABLE login_access (
  email TEXT PRIMARY KEY NOT NULL,
  allowed INTEGER NOT NULL CHECK (allowed IN (0, 1))
);

CREATE TABLE workspace_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  background_color TEXT NOT NULL,
  show_photo INTEGER NOT NULL CHECK (show_photo IN (0, 1))
);

INSERT INTO workspace_settings VALUES (1, '#315b51', 1);
