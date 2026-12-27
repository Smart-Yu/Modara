-- Manual choices belong to a specific object in one workflow. User tags are independent.
CREATE TABLE IF NOT EXISTS classifications (
  workflow TEXT NOT NULL CHECK(workflow IN ('general','game','architecture','character')),
  model_id INTEGER REFERENCES models(id) ON DELETE CASCADE,
  group_id INTEGER REFERENCES asset_groups(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(length(kind) BETWEEN 1 AND 40),
  CHECK ((model_id IS NULL) <> (group_id IS NULL)),
  UNIQUE(model_id,workflow),
  UNIQUE(group_id,workflow)
);
