CREATE TABLE IF NOT EXISTS project_pipeline_state (
    project_key TEXT PRIMARY KEY,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS repository_project_keys (
    repo_id TEXT PRIMARY KEY,
    project_key TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

INSERT OR IGNORE INTO project_pipeline_state (project_key, updated_at_ms)
SELECT project_key, MAX(updated_at_ms)
FROM project_pipeline_rules
GROUP BY project_key;
