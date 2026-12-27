ALTER TABLE projects ADD COLUMN workflow TEXT NOT NULL DEFAULT 'general'
  CHECK(workflow IN ('general','game','architecture','character'));
UPDATE projects SET workflow='game' WHERE demo=1;
