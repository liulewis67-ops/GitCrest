CREATE TABLE IF NOT EXISTS project_pipeline_rules (
    project_key TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    definition_json TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (project_key, rule_id)
);

CREATE INDEX IF NOT EXISTS project_pipeline_rules_order_idx
    ON project_pipeline_rules(project_key, position);
