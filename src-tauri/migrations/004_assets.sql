-- One stable identity per manually assembled asset. Original per-file labels,
-- production state and history stay in models for a lossless split.
CREATE TABLE IF NOT EXISTS asset_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 260),
    generation INTEGER NOT NULL DEFAULT 1,
    tags TEXT NOT NULL DEFAULT '[]',
    favorite INTEGER NOT NULL DEFAULT 0,
    viewed INTEGER NOT NULL DEFAULT 0,
    owner TEXT NOT NULL DEFAULT '',
    stage TEXT NOT NULL DEFAULT 'todo' CHECK (stage IN ('todo','working','review','revise','approved','integrated')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 999999)
);
CREATE INDEX IF NOT EXISTS asset_project ON asset_groups(project_id);
CREATE TABLE IF NOT EXISTS asset_members (
    asset_id INTEGER NOT NULL REFERENCES asset_groups(id) ON DELETE CASCADE,
    model_id INTEGER NOT NULL REFERENCES models(id) DEFERRABLE INITIALLY DEFERRED,
    role TEXT NOT NULL CHECK (role IN ('source','high','low','texture','export','rig','animation','lod','material','reference','other')),
    position INTEGER NOT NULL,
    is_preview INTEGER NOT NULL CHECK (is_preview IN (0,1)),
    PRIMARY KEY(asset_id, model_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS member_file ON asset_members(model_id);
CREATE UNIQUE INDEX IF NOT EXISTS asset_preview ON asset_members(asset_id) WHERE is_preview=1;
CREATE UNIQUE INDEX IF NOT EXISTS primary_membership ON asset_members(model_id) WHERE role<>'texture';
