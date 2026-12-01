CREATE TABLE IF NOT EXISTS global_pipeline_rules (
    rule_id TEXT PRIMARY KEY NOT NULL,
    position INTEGER NOT NULL,
    definition_json TEXT NOT NULL
);
