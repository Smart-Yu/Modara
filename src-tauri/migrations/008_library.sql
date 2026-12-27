-- A collection is a personal bookmark to saved files. There is no team workflow prerequisite.
CREATE TABLE IF NOT EXISTS library_items (
    version_id INTEGER PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE,
    added INTEGER NOT NULL
);
INSERT OR IGNORE INTO library_items(version_id,added)
SELECT id,created FROM versions WHERE shared=1;
