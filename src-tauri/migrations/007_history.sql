-- Detached snapshots are independent of a working path. Entity IDs are signed (group < 0).
CREATE TABLE IF NOT EXISTS library_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1),
    uid TEXT NOT NULL CHECK (length(uid)=32)
);
INSERT OR IGNORE INTO library_identity VALUES (1,lower(hex(randomblob(16))));

CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity INTEGER NOT NULL CHECK(entity<>0),
    project_id INTEGER NOT NULL,
    project TEXT NOT NULL,
    name TEXT NOT NULL,
    tags TEXT NOT NULL,
    workflow TEXT NOT NULL,
    stage TEXT NOT NULL,
    revision INTEGER NOT NULL,
    number INTEGER NOT NULL CHECK(number>0),
    note TEXT NOT NULL,
    created INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','revise','approved')),
    shared INTEGER NOT NULL DEFAULT 0 CHECK(shared IN (0,1)),
    CHECK(shared=0 OR status='approved'),
    UNIQUE(entity,number)
);
CREATE INDEX IF NOT EXISTS shared_versions ON versions(shared,created);
CREATE TABLE IF NOT EXISTS version_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    model_id INTEGER,
    role TEXT NOT NULL,
    relative TEXT NOT NULL,
    original TEXT NOT NULL,
    format TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    digest TEXT NOT NULL CHECK (length(digest)=64),
    preview INTEGER NOT NULL CHECK(preview IN (0,1)),
    UNIQUE(version_id,relative),
    UNIQUE(version_id,model_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS version_preview ON version_files(version_id) WHERE preview=1;
CREATE TABLE IF NOT EXISTS review_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('revise','approved','note')),
    note TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reviewed_version ON review_events(version_id);
CREATE TABLE IF NOT EXISTS asset_origins (
    entity INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    version_id INTEGER NOT NULL REFERENCES versions(id),
    directory TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS origin_version ON asset_origins(version_id);
CREATE TRIGGER IF NOT EXISTS forget_file_origin AFTER DELETE ON models BEGIN
   DELETE FROM asset_origins WHERE entity=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS forget_group_origin AFTER DELETE ON asset_groups BEGIN
   DELETE FROM asset_origins WHERE entity=-OLD.id;
END;
CREATE TABLE IF NOT EXISTS delivery_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity INTEGER NOT NULL,
    version_id INTEGER REFERENCES versions(id),
    revision INTEGER NOT NULL,
    target TEXT NOT NULL,
    entry TEXT NOT NULL,
    folder TEXT NOT NULL UNIQUE,
    count INTEGER NOT NULL,
    digest TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS delivery_for_asset ON delivery_log(entity);
CREATE TABLE IF NOT EXISTS workspace_preferences (
    key TEXT PRIMARY KEY, value TEXT NOT NULL
);

-- Empty subdirectories live independently from model records.
CREATE TABLE IF NOT EXISTS folder_nodes (
   folder_id INTEGER PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
   paths TEXT NOT NULL DEFAULT '[]'
);
