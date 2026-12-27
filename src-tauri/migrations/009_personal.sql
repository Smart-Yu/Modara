-- Keep version numbers and stable IDs. Collection membership is held by library_items.
-- The earlier compound constraint on versions requires a table rebuild.
ALTER TABLE models DROP COLUMN owner;
ALTER TABLE models DROP COLUMN stage;
ALTER TABLE models DROP COLUMN revision;
ALTER TABLE asset_groups DROP COLUMN owner;
ALTER TABLE asset_groups DROP COLUMN stage;
ALTER TABLE asset_groups DROP COLUMN revision;
ALTER TABLE delivery_log DROP COLUMN revision;

CREATE TABLE personal_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity INTEGER NOT NULL CHECK(entity<>0),
    project_id INTEGER NOT NULL,
    project TEXT NOT NULL,
    name TEXT NOT NULL,
    tags TEXT NOT NULL,
    workflow TEXT NOT NULL,
    number INTEGER NOT NULL CHECK(number>0),
    note TEXT NOT NULL,
    created INTEGER NOT NULL,
    UNIQUE(entity,number)
);
INSERT INTO personal_versions(id,entity,project_id,project,name,tags,workflow,number,note,created)
SELECT id,entity,project_id,project,name,tags,workflow,number,note,created FROM versions;
DROP TABLE review_events;
DROP TABLE versions;
ALTER TABLE personal_versions RENAME TO versions;
