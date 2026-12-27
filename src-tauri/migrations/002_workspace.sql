-- Legacy projects.root / offline are migration inputs only. The folder list is now authoritative.
ALTER TABLE projects ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active','review','done'));
ALTER TABLE projects ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN opened_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE folders (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  offline INTEGER NOT NULL DEFAULT 0,
  UNIQUE(project_id, path)
);
CREATE INDEX folders_path ON folders(path);

-- The same model may be covered by a parent and a child folder. Never drop a link
-- solely because the disk disappeared or an individual file is missing.
CREATE TABLE folder_models (
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  model_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  PRIMARY KEY(folder_id,model_id)
) WITHOUT ROWID;
CREATE INDEX folder_models_model ON folder_models(model_id);
INSERT INTO folders(project_id,path,offline)
  SELECT id,root,offline FROM projects WHERE root <> '';
INSERT INTO folder_models(folder_id,model_id)
  SELECT f.id,m.id FROM models m JOIN folders f ON f.project_id=m.project_id;

-- Do not treat an unavailable disk as thousands of missing files.
CREATE VIEW offline_models AS
  SELECT fm.model_id FROM folders f JOIN folder_models fm ON fm.folder_id=f.id
  GROUP BY fm.model_id HAVING MIN(f.offline)=1;

-- Local game-art production state is per indexed model, even when two projects use one file.
ALTER TABLE models ADD COLUMN owner TEXT NOT NULL DEFAULT '' CHECK(length(owner) <= 80);
ALTER TABLE models ADD COLUMN stage TEXT NOT NULL DEFAULT 'todo'
  CHECK(stage IN ('todo','working','review','revise','approved','integrated'));
ALTER TABLE models ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 999999);
