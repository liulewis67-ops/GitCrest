use crate::domain::{
    error::RepositoryError,
    pipeline::{
        PipelineAppSettings, PipelineRepositorySettings, PipelineRule, PipelineRun, PipelineStep,
        RunStatus,
    },
};

pub(crate) trait PipelineStorePort: Send + Sync {
    fn list_global_pipeline_rules(&self) -> Result<Vec<PipelineRule>, RepositoryError>;

    fn replace_global_pipeline_rules(&self, rules: &[PipelineRule]) -> Result<(), RepositoryError>;

    /// Project rules override global rules with the same id, including disabled rules.
    fn effective_pipeline_rules(
        &self,
        repo_id: &str,
    ) -> Result<Vec<PipelineRule>, RepositoryError> {
        let project = self.list_pipeline_rules(repo_id)?;
        let mut rules = self.list_global_pipeline_rules()?;
        rules.retain(|rule| !project.iter().any(|local| local.rule_id == rule.rule_id));
        rules.extend(project);
        Ok(rules)
    }

    fn list_pipeline_rules(&self, repo_id: &str) -> Result<Vec<PipelineRule>, RepositoryError>;

    /// Replaces the whole ordered rule list in one transaction.
    fn replace_pipeline_rules(
        &self,
        repo_id: &str,
        rules: &[PipelineRule],
    ) -> Result<(), RepositoryError>;

    fn list_project_pipeline_rules(
        &self,
        project_key: &str,
    ) -> Result<Vec<PipelineRule>, RepositoryError>;

    /// Replaces the ordered project-scoped rule list in one transaction and clears any legacy
    /// per-worktree rows belonging to the same Git project.
    fn replace_project_pipeline_rules(
        &self,
        project_key: &str,
        rules: &[PipelineRule],
        clear_legacy_repo_ids: &[String],
    ) -> Result<(), RepositoryError>;

    /// Distinct repository ids that still have legacy per-repo rows in `pipeline_rules`.
    fn list_legacy_pipeline_rule_repo_ids(&self) -> Result<Vec<String>, RepositoryError>;

    /// Whether project-level rules for `project_key` have been explicitly saved (even if empty).
    fn has_project_pipeline_state(&self, project_key: &str) -> Result<bool, RepositoryError>;

    /// Returns the last persisted Git project key associated with `repo_id`, if any.
    fn repository_project_key(&self, repo_id: &str) -> Result<Option<String>, RepositoryError>;

    /// Persists the Git project key resolved for `repo_id` so offline worktrees keep resolving
    /// their shared project hooks.
    fn set_repository_project_key(
        &self,
        repo_id: &str,
        project_key: &str,
    ) -> Result<(), RepositoryError>;

    fn pipeline_app_settings(&self) -> Result<PipelineAppSettings, RepositoryError>;

    fn set_pipeline_app_settings(
        &self,
        settings: PipelineAppSettings,
    ) -> Result<(), RepositoryError>;

    fn pipeline_repository_settings(
        &self,
        repo_id: &str,
    ) -> Result<PipelineRepositorySettings, RepositoryError>;

    fn set_pipeline_repository_settings(
        &self,
        repo_id: &str,
        settings: PipelineRepositorySettings,
    ) -> Result<(), RepositoryError>;

    /// Inserts the run together with its steps.
    fn insert_pipeline_run(&self, run: &PipelineRun) -> Result<(), RepositoryError>;

    fn update_pipeline_run(
        &self,
        run_id: &str,
        status: RunStatus,
        shelf_id: Option<&str>,
    ) -> Result<(), RepositoryError>;

    /// Persists every mutable field of the step, keyed by run and position.
    fn update_pipeline_step(&self, step: &PipelineStep) -> Result<(), RepositoryError>;

    fn pipeline_run(&self, run_id: &str) -> Result<Option<PipelineRun>, RepositoryError>;

    /// Newest first.
    fn list_pipeline_runs(
        &self,
        repo_id: &str,
        limit: u32,
    ) -> Result<Vec<PipelineRun>, RepositoryError>;

    /// Runs that are not terminal, across all repositories, oldest first.
    fn list_active_pipeline_runs(&self) -> Result<Vec<PipelineRun>, RepositoryError>;
}
