use axum::{extract::Path, extract::Query, extract::State, Extension, Json};
use serde::Serialize;

use super::{EngineError, ScopedCoreHandle, WindowCapability};
use crate::{
    api::error::ApiError,
    api::workflow::WorkflowActionDto,
    domain::{
        account::HostingProvider,
        ai::AiApiFormat,
        operation::OperationCommand,
        operation_action::{OperationActionKind, OperationActionRequest},
        pipeline::{
            validate_rules, AfterConflictResolved, Confirmation, ConflictPolicy, ExecutionMode,
            HookCommand, MergeMode, PipelineRule, PipelineTarget, PipelineTrigger,
        },
        remote::PushTags,
        request_access::RequestAccess,
        task::{TaskSnapshot, TaskStatus},
        workflow::{MergeKind, WorkflowAction, WorkflowHeadIdentity, WorkflowOperation},
    },
    features::{
        accounts::{DeviceFlowSnapshot, DeviceFlowStatus},
        branches::{
            self,
            dto::{BranchNameQuery, RenameBranchRequest},
        },
        identity,
        pipelines::{
            service::{PipelineRunDto, PipelineServiceError, RunAction, StartRun},
            sharing,
        },
        remotes::{
            self,
            dto::{
                BranchUpstreamRequest, DefaultRemoteRequest, PullRequest, PushRequest,
                RemoteBranchDeleteQuery, RemoteBranchDeleteRequest, RemoteNameRequest,
                RemoteRequest, RequiredNullableRemoteName,
            },
            pull::PullStrategy,
            push,
        },
        settings::{self, AiProviderInput, AiProviderTestRequest, AiSettingsRequest},
        shelves::{self, dto::ShelfApplyRequest},
        signing,
        stash::{
            self,
            dto::{StashApplyRequest, StashCreateRequest, StashDropRequest, StashImportRequest},
        },
        tags::{
            self,
            dto::{DeleteRemoteTagBody, PushTagBody, RemoteTagPreview, RemoteTagQuery},
        },
        workflows::{
            self,
            dto::{
                RebaseActionDto, RebaseRequest, RebaseRollbackRequest, RebaseTodoItemDto,
                ResetRestoreRequest, WorkflowConflictChooseRequest,
                WorkflowConflictMutationRequest, WorkflowConflictSaveRequest,
                WorkflowConflictSideDto, WorkflowConflictSuggestionRequest,
                WorkflowHeadIdentityDto, WorkflowRecoveryActionDto, WorkflowRecoveryRequest,
                WorkflowRequest,
            },
            rebase, reset as workflow_reset,
        },
    },
};

// ---------------------------------------------------------------------------
// Public Phase 4 Summary Types (decoupled from internal HTTP/axum DTOs)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFlowSummary {
    pub flow_id: String,
    pub provider: String,
    pub host: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: Option<String>,
    pub expires_at_ms: i64,
    pub status: String,
    pub account_id: Option<String>,
    pub account_login: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderTestSummary {
    pub model: String,
    pub response: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchSwitchPreflightSummary {
    pub repo_id: String,
    pub current: Option<String>,
    pub target: String,
    pub local_branch: String,
    pub creates_local_branch: bool,
    pub detached: bool,
    pub is_clean: bool,
    pub dirty_files: Vec<String>,
    pub potentially_overwritten_paths: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBranchDeletePreviewSummary {
    pub repo_id: String,
    pub remote_name: String,
    pub remote_branch: String,
    pub target_ref: String,
    pub expected_remote_oid: String,
    pub commits_only_on_remote: u32,
    pub affected_paths: Vec<String>,
    pub omitted_path_count: u32,
    pub preview_revision: String,
    pub can_delete: bool,
}

fn device_flow_to_summary(flow: DeviceFlowSnapshot) -> DeviceFlowSummary {
    let status = flow.status.as_str().to_owned();
    let (account_id, account_login, error_message) = match flow.status {
        DeviceFlowStatus::Completed(acc) => (Some(acc.account_id), Some(acc.login), None),
        DeviceFlowStatus::Failed(err) => {
            (None, None, Some(ApiError::from_account_error(err).message))
        }
        DeviceFlowStatus::Pending | DeviceFlowStatus::Denied | DeviceFlowStatus::Expired => {
            (None, None, None)
        }
    };
    DeviceFlowSummary {
        flow_id: flow.flow_id,
        provider: flow.provider.as_str().to_owned(),
        host: flow.host,
        user_code: flow.user_code,
        verification_uri: flow.verification_uri,
        verification_uri_complete: flow.verification_uri_complete,
        expires_at_ms: flow.expires_at_ms,
        status,
        account_id,
        account_login,
        error_message,
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowParentSummary {
    pub mainline: u32,
    pub oid: String,
    pub subject: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPreflightSummary {
    pub repo_id: String,
    pub action: String,
    pub head_oid: Option<String>,
    pub head_identity_kind: String,
    pub head_identity_ref: String,
    pub current_branch: Option<String>,
    pub target_oid: String,
    pub target_subject: String,
    pub target_parents: Vec<WorkflowParentSummary>,
    pub requires_mainline: bool,
    pub operation_in_progress: Option<String>,
    pub is_clean: bool,
    pub dirty_paths: Vec<String>,
    pub omitted_dirty_path_count: u32,
    pub conflicted_paths: Vec<String>,
    pub can_start: bool,
    pub merge_kind: Option<String>,
    pub incoming_commit_count: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowAdoptionSummary {
    pub adopted: bool,
    pub task: Option<TaskSnapshot>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRecoverySummary {
    pub repo_id: String,
    pub task_id: String,
    pub operation: String,
    pub head_oid: Option<String>,
    pub dirty_paths: Vec<String>,
    pub conflicted_paths: Vec<String>,
    pub omitted_conflicted_path_count: u32,
    pub can_continue: bool,
    pub can_skip: bool,
    pub can_abort: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSuggestionResult {
    pub provider: String,
    pub model: String,
    pub response: String,
    pub used_fallback: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseCommitSummary {
    pub oid: String,
    pub subject: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePreviewSummary {
    pub repo_id: String,
    pub head_oid: Option<String>,
    pub onto_oid: String,
    pub current_branch: Option<String>,
    pub commits: Vec<RebaseCommitSummary>,
    pub omitted_commit_count: u32,
    pub published_commit_oids: Vec<String>,
    pub dirty_paths: Vec<String>,
    pub operation_in_progress: Option<String>,
    pub preview_revision: String,
    pub can_start: bool,
}

#[derive(Clone, Debug)]
pub struct RebaseTodoEntry {
    pub oid: String,
    pub action: String,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetPreviewSummary {
    pub repo_id: String,
    pub expected_head_oid: String,
    pub target_oid: String,
    pub current_branch: String,
    pub mode: String,
    pub commits_removed: u32,
    pub commits_added: u32,
    pub affected_paths: Vec<String>,
    pub omitted_path_count: u32,
    pub dirty_paths: Vec<String>,
    pub operation_in_progress: Option<String>,
    pub preview_revision: String,
    pub can_start: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DurableOperationSummary {
    pub operation_id: String,
    pub repo_id: String,
    pub command_label: String,
    pub phase: String,
    pub status: String,
    pub wait_reason: Option<String>,
    pub failure_code: Option<String>,
    pub retained_backup_count: u32,
    pub version: i64,
    pub allowed_actions: Vec<String>,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullPreflightSummary {
    pub repo_id: String,
    pub local_branch: String,
    pub remote_name: String,
    pub remote_branch: String,
    pub local_oid: String,
    pub tracking_oid: String,
    pub ahead: u32,
    pub behind: u32,
    pub is_clean: bool,
    pub merge_requires_preservation: bool,
    pub dirty_paths: Vec<String>,
    pub omitted_dirty_path_count: u32,
    pub has_conflicts: bool,
    pub operation_in_progress: bool,
    pub can_pull_merge: bool,
    pub can_pull_rebase: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushCommitSummary {
    pub oid: String,
    pub subject: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushPreflightSummary {
    pub repo_id: String,
    pub local_branch: String,
    pub remote_name: String,
    pub remote_branch: String,
    pub local_oid: String,
    pub expected_remote_oid: String,
    pub set_upstream: bool,
    pub ahead: u32,
    pub behind: u32,
    pub commits_to_push: Vec<PushCommitSummary>,
    pub overwritten_commit_count: u32,
    pub changed_paths: Vec<String>,
    pub changed_path_count: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub fetch_urls: Vec<String>,
    pub push_urls: Vec<String>,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteListSummary {
    pub repo_id: String,
    pub default_remote: Option<String>,
    pub remotes: Vec<RemoteInfo>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfSummary {
    pub shelf_id: String,
    pub repo_id: String,
    pub name: String,
    pub description: String,
    pub paths: Vec<String>,
    pub scope: Option<String>,
    pub head_oid: Option<String>,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfApplyPreviewSummary {
    pub shelf_id: String,
    pub expected_head_oid: Option<String>,
    pub preview_revision: String,
    pub can_apply_cleanly: bool,
    pub can_apply_with_conflicts: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfDetailSummary {
    pub shelf_id: String,
    pub name: String,
    pub description: String,
    pub paths: Vec<String>,
    pub patch: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashPreviewSummary {
    pub oid: String,
    pub index: usize,
    pub head_oid: Option<String>,
    pub base_oid: Option<String>,
    pub paths: Vec<String>,
    pub omitted_path_count: usize,
    pub can_apply: bool,
    pub overlapping_dirty_paths: Vec<String>,
    pub operation_in_progress: bool,
    pub patch: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineImportSummary {
    pub imported: Vec<PipelineRuleSummary>,
    pub rules: Vec<PipelineRuleSummary>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashSummary {
    pub index: usize,
    pub oid: String,
    pub base_oid: Option<String>,
    pub branch: Option<String>,
    pub message: String,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashImportSummary {
    pub repo_id: String,
    pub shelf_id: String,
    pub name: String,
    pub path_count: usize,
    pub dropped: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineTargetSummary {
    pub branch: String,
    pub remote: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineCommandSummary {
    pub program: String,
    pub args: Vec<String>,
    pub timeout_seconds: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineRuleSummary {
    pub rule_id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger_kind: String,
    pub branch_pattern: String,
    pub targets: Vec<PipelineTargetSummary>,
    pub commands: Vec<PipelineCommandSummary>,
    pub merge_mode: String,
    pub commit_message_template: String,
    pub push_after_merge: bool,
    pub on_conflict: String,
    pub after_conflict_resolved: String,
    pub confirmation: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStepSummary {
    pub position: u32,
    pub target_branch: String,
    pub remote: String,
    pub state: String,
    pub merge_oid: Option<String>,
    pub repo_context: Option<String>,
    pub message: Option<String>,
    pub workspace_failed: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineRunSummary {
    pub run_id: String,
    pub repo_id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub source_branch: String,
    pub source_oid: String,
    pub execution_mode: String,
    pub status: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub steps: Vec<PipelineStepSummary>,
    pub recovery: Option<String>,
    pub shelf_pending: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentitySummary {
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningSummary {
    pub enabled: bool,
    pub format: String,
    pub signing_key: Option<String>,
    pub program: Option<String>,
    pub configured: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningTestSummary {
    pub ok: bool,
    pub format: String,
    pub message: String,
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummaryInfo {
    pub account_id: String,
    pub provider: String,
    pub host: String,
    pub login: String,
    pub display_name: Option<String>,
    pub auth_kind: String,
    pub state: String,
    pub selected: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatusSummary {
    pub host: String,
    pub username: Option<String>,
    pub is_configured: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderSummary {
    pub id: String,
    pub name: String,
    pub api_format: String,
    pub base_url: String,
    pub model: String,
    pub max_output_tokens: Option<u32>,
    pub has_api_key: bool,
    pub is_local: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettingsSummary {
    pub active_provider_id: Option<String>,
    pub providers: Vec<AiProviderSummary>,
    pub config_path: Option<String>,
}

#[derive(Clone, Debug)]
pub struct AiProviderInputData {
    pub id: String,
    pub name: String,
    pub api_format: String,
    pub base_url: String,
    pub model: String,
    pub max_output_tokens: Option<u32>,
    pub api_key: Option<String>,
}

// ---------------------------------------------------------------------------
// Conversion Helpers
// ---------------------------------------------------------------------------

fn workflow_op_str(op: WorkflowOperation) -> &'static str {
    match op {
        WorkflowOperation::Merge => "merge",
        WorkflowOperation::CherryPick => "cherryPick",
        WorkflowOperation::Revert => "revert",
        WorkflowOperation::Rebase => "rebase",
        WorkflowOperation::ShelfApply => "shelfApply",
        WorkflowOperation::ResolveConflicts => "resolveConflicts",
    }
}

fn parse_workflow_op(value: &str) -> Result<WorkflowOperation, EngineError> {
    match value {
        "merge" => Ok(WorkflowOperation::Merge),
        "cherryPick" => Ok(WorkflowOperation::CherryPick),
        "revert" => Ok(WorkflowOperation::Revert),
        "rebase" => Ok(WorkflowOperation::Rebase),
        "shelfApply" => Ok(WorkflowOperation::ShelfApply),
        "resolveConflicts" => Ok(WorkflowOperation::ResolveConflicts),
        other => Err(EngineError::Api {
            status: 400,
            message: format!("Unsupported workflow operation: {other}"),
        }),
    }
}

fn pipeline_rule_to_summary(rule: PipelineRule) -> PipelineRuleSummary {
    let (trigger_kind, branch_pattern) = match rule.trigger {
        PipelineTrigger::AfterPush { branch_pattern } => ("afterPush".to_owned(), branch_pattern),
        PipelineTrigger::AfterCommit { branch_pattern } => {
            ("afterCommit".to_owned(), branch_pattern)
        }
    };
    PipelineRuleSummary {
        rule_id: rule.rule_id,
        name: rule.name,
        enabled: rule.enabled,
        trigger_kind,
        branch_pattern,
        targets: rule
            .targets
            .into_iter()
            .map(|t| PipelineTargetSummary {
                branch: t.branch,
                remote: t.remote,
            })
            .collect(),
        commands: rule
            .commands
            .into_iter()
            .map(|c| PipelineCommandSummary {
                program: c.program,
                args: c.args,
                timeout_seconds: c.timeout_seconds,
            })
            .collect(),
        merge_mode: match rule.merge_mode {
            MergeMode::NoFastForward => "noFastForward".to_owned(),
            MergeMode::FastForwardIfPossible => "fastForwardIfPossible".to_owned(),
        },
        commit_message_template: rule.commit_message_template,
        push_after_merge: rule.push_after_merge,
        on_conflict: match rule.on_conflict {
            ConflictPolicy::OpenResolver => "openResolver".to_owned(),
            ConflictPolicy::SkipTarget => "skipTarget".to_owned(),
            ConflictPolicy::StopRun => "stopRun".to_owned(),
        },
        after_conflict_resolved: match rule.after_conflict_resolved {
            AfterConflictResolved::Continue => "continue".to_owned(),
            AfterConflictResolved::Ask => "ask".to_owned(),
        },
        confirmation: match rule.confirmation {
            Confirmation::Ask => "ask".to_owned(),
            Confirmation::Auto => "auto".to_owned(),
        },
    }
}

fn summary_to_pipeline_rule(s: PipelineRuleSummary) -> PipelineRule {
    let trigger = match s.trigger_kind.as_str() {
        "afterCommit" => PipelineTrigger::AfterCommit {
            branch_pattern: s.branch_pattern,
        },
        _ => PipelineTrigger::AfterPush {
            branch_pattern: s.branch_pattern,
        },
    };
    PipelineRule {
        rule_id: s.rule_id,
        name: s.name,
        enabled: s.enabled,
        trigger,
        targets: s
            .targets
            .into_iter()
            .map(|t| PipelineTarget {
                branch: t.branch,
                remote: t.remote,
            })
            .collect(),
        commands: s
            .commands
            .into_iter()
            .map(|c| HookCommand {
                program: c.program,
                args: c.args,
                timeout_seconds: c.timeout_seconds,
            })
            .collect(),
        merge_mode: match s.merge_mode.as_str() {
            "fastForwardIfPossible" => MergeMode::FastForwardIfPossible,
            _ => MergeMode::NoFastForward,
        },
        commit_message_template: s.commit_message_template,
        push_after_merge: s.push_after_merge,
        on_conflict: match s.on_conflict.as_str() {
            "skipTarget" => ConflictPolicy::SkipTarget,
            "stopRun" => ConflictPolicy::StopRun,
            _ => ConflictPolicy::OpenResolver,
        },
        after_conflict_resolved: match s.after_conflict_resolved.as_str() {
            "continue" => AfterConflictResolved::Continue,
            _ => AfterConflictResolved::Ask,
        },
        confirmation: match s.confirmation.as_str() {
            "auto" => Confirmation::Auto,
            _ => Confirmation::Ask,
        },
    }
}

fn pipeline_run_to_summary(run: PipelineRunDto) -> PipelineRunSummary {
    PipelineRunSummary {
        run_id: run.run_id,
        repo_id: run.repo_id,
        rule_id: run.rule_id,
        rule_name: run.rule_name,
        source_branch: run.source_branch,
        source_oid: run.source_oid,
        execution_mode: run.execution_mode.to_owned(),
        status: run.status.to_owned(),
        created_at_ms: run.created_at_ms,
        updated_at_ms: run.updated_at_ms,
        steps: run
            .steps
            .into_iter()
            .map(|s| PipelineStepSummary {
                position: s.position,
                target_branch: s.target_branch,
                remote: s.remote,
                state: s.state.to_owned(),
                merge_oid: s.merge_oid,
                repo_context: s.repo_context,
                message: s.message,
                workspace_failed: s.workspace_failed,
            })
            .collect(),
        recovery: run.recovery.map(ToOwned::to_owned),
        shelf_pending: run.shelf_pending,
    }
}

fn api_format_str(format: AiApiFormat) -> &'static str {
    match format {
        AiApiFormat::OpenAiChatCompletions => "openAiChatCompletions",
        AiApiFormat::OpenAiResponses => "openAiResponses",
        AiApiFormat::AnthropicMessages => "anthropicMessages",
    }
}

fn parse_api_format(value: &str) -> AiApiFormat {
    match value {
        "anthropicMessages" | "anthropic" => AiApiFormat::AnthropicMessages,
        "openAiResponses" => AiApiFormat::OpenAiResponses,
        _ => AiApiFormat::OpenAiChatCompletions,
    }
}

fn map_pipeline_err(err: PipelineServiceError) -> EngineError {
    match err {
        PipelineServiceError::Storage => EngineError::Api {
            status: 503,
            message: "Pipeline storage unavailable.".to_owned(),
        },
        PipelineServiceError::RunNotFound => EngineError::Api {
            status: 404,
            message: "The pipeline run was not found.".to_owned(),
        },
        PipelineServiceError::RuleNotFound => EngineError::Api {
            status: 404,
            message: "The pipeline rule was not found.".to_owned(),
        },
        PipelineServiceError::Conflict(msg) => EngineError::Api {
            status: 409,
            message: msg,
        },
        PipelineServiceError::Invalid(msg) => EngineError::Api {
            status: 400,
            message: msg,
        },
    }
}

fn to_camel_json_str<T: Serialize>(value: &T) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(ToOwned::to_owned))
        .unwrap_or_else(|| format!("{:?}", serde_json::to_string(value)))
}

// ---------------------------------------------------------------------------
// Phase 4 ScopedCoreHandle Methods
// ---------------------------------------------------------------------------

impl ScopedCoreHandle {
    // === Conflict Resolution & Workflow Recovery (ConflictSession-compatible) ===

    pub async fn adopt_workflow(
        &self,
        repo_id: &str,
    ) -> Result<WorkflowAdoptionSummary, EngineError> {
        self.require_main_write()?;
        let Json(dto) = workflows::handlers::adopt_repository_workflow(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
        )
        .await?;
        Ok(WorkflowAdoptionSummary {
            adopted: dto.adopted,
            task: dto.task,
        })
    }

    pub async fn read_workflow_recovery_preflight(
        &self,
        repo_id: &str,
        task_id: &str,
    ) -> Result<WorkflowRecoverySummary, EngineError> {
        self.require_conflict_session(repo_id, task_id)?;
        let task = self
            .engine
            .state
            .tasks
            .get(task_id)
            .await
            .ok_or_else(|| EngineError::Api {
                status: 404,
                message: "The workflow task is no longer available.".to_owned(),
            })?;
        if task.repo_id.as_deref() != Some(repo_id) || task.status != TaskStatus::WaitingForInput {
            return Err(EngineError::Api {
                status: 409,
                message: "No active conflict workflow is waiting on this task.".to_owned(),
            });
        }
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let preview = match workflows::recovery::read_task_recovery_preflight(
            &self.engine.state.git_commands,
            repo_id,
            task_id,
            &task.operation,
            &target.repository_path,
        )
        .await
        {
            Ok(preview) => preview,
            Err(error) => {
                if error.code == crate::api::error::ApiErrorCode::WorkflowNoActiveOperation {
                    let _ = workflows::recovery::reconcile_stale_waiting_task(
                        &self.engine.state,
                        &task,
                    )
                    .await;
                }
                return Err(error.into());
            }
        };
        if !workflows::recovery::task_matches_operation(&task.operation, preview.operation) {
            let _ = workflows::recovery::reconcile_stale_waiting_task(&self.engine.state, &task)
                .await;
            return Err(EngineError::Api {
                status: 409,
                message: "The repository operation no longer matches the waiting task. Refresh task state.".to_owned(),
            });
        }
        Ok(WorkflowRecoverySummary {
            repo_id: preview.repo_id,
            task_id: preview.task_id,
            operation: workflow_op_str(preview.operation).to_owned(),
            head_oid: preview.head_oid,
            dirty_paths: preview.dirty_paths,
            conflicted_paths: preview.conflicted_paths,
            omitted_conflicted_path_count: preview.omitted_conflicted_path_count,
            can_continue: preview.can_continue,
            can_skip: preview.can_skip,
            can_abort: preview.can_abort,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn save_conflict_file(
        &self,
        repo_id: &str,
        task_id: &str,
        path: &str,
        expected_operation: &str,
        expected_head_oid: &str,
        expected_result_revision: &str,
        content: String,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_conflict_session(repo_id, task_id)?;
        let req = WorkflowConflictSaveRequest {
            mutation: WorkflowConflictMutationRequest {
                task_id: task_id.to_owned(),
                path: path.to_owned(),
                expected_operation: parse_workflow_op(expected_operation)?,
                expected_head_oid: expected_head_oid.to_owned(),
                expected_result_revision: expected_result_revision.to_owned(),
            },
            content,
        };
        let (_, Json(task)) = workflows::handlers::save_workflow_conflict_file(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn choose_conflict_side(
        &self,
        repo_id: &str,
        task_id: &str,
        path: &str,
        expected_operation: &str,
        expected_head_oid: &str,
        expected_result_revision: &str,
        side: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_conflict_session(repo_id, task_id)?;
        let side_dto = match side {
            "ours" => WorkflowConflictSideDto::Ours,
            "theirs" => WorkflowConflictSideDto::Theirs,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported conflict side: {other}"),
                })
            }
        };
        let req = WorkflowConflictChooseRequest {
            mutation: WorkflowConflictMutationRequest {
                task_id: task_id.to_owned(),
                path: path.to_owned(),
                expected_operation: parse_workflow_op(expected_operation)?,
                expected_head_oid: expected_head_oid.to_owned(),
                expected_result_revision: expected_result_revision.to_owned(),
            },
            side: side_dto,
        };
        let (_, Json(task)) = workflows::handlers::choose_workflow_conflict_side(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn mark_conflict_resolved(
        &self,
        repo_id: &str,
        task_id: &str,
        path: &str,
        expected_operation: &str,
        expected_head_oid: &str,
        expected_result_revision: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_conflict_session(repo_id, task_id)?;
        let req = WorkflowConflictMutationRequest {
            task_id: task_id.to_owned(),
            path: path.to_owned(),
            expected_operation: parse_workflow_op(expected_operation)?,
            expected_head_oid: expected_head_oid.to_owned(),
            expected_result_revision: expected_result_revision.to_owned(),
        };
        let (_, Json(task)) = workflows::handlers::mark_workflow_conflict_resolved(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn request_conflict_suggestion(
        &self,
        repo_id: &str,
        task_id: &str,
        path: &str,
        expected_operation: &str,
        expected_head_oid: Option<String>,
        expected_result_revision: &str,
    ) -> Result<ConflictSuggestionResult, EngineError> {
        self.require_conflict_session(repo_id, task_id)?;
        let req = WorkflowConflictSuggestionRequest {
            task_id: task_id.to_owned(),
            path: path.to_owned(),
            expected_operation: parse_workflow_op(expected_operation)?,
            expected_head_oid,
            expected_result_revision: expected_result_revision.to_owned(),
        };
        match workflows::handlers::request_workflow_conflict_suggestion(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await
        {
            Ok(Json(reply)) => Ok(ConflictSuggestionResult {
                provider: reply.provider,
                model: reply.model,
                response: reply.response,
                used_fallback: false,
            }),
            Err(api_err) => {
                // If no AI provider is configured/reachable, surface the clean error so caller
                // can invoke local ConflictBuffer::smart_merge fallback without fabricating AI output.
                Err(api_err.into())
            }
        }
    }

    pub async fn recover_workflow(
        &self,
        repo_id: &str,
        task_id: &str,
        action: &str,
        expected_operation: &str,
        expected_head_oid: &str,
        expected_conflicted_paths: Vec<String>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_conflict_session(repo_id, task_id)?;
        let action_dto = match action {
            "continue" => WorkflowRecoveryActionDto::Continue,
            "skip" => WorkflowRecoveryActionDto::Skip,
            "abort" => WorkflowRecoveryActionDto::Abort,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported workflow recovery action: {other}"),
                })
            }
        };
        let access = match self.capability {
            WindowCapability::MainReadWrite => RequestAccess::ReadWrite,
            WindowCapability::ConflictSession { .. } => RequestAccess::ConflictOnly,
            WindowCapability::DiffReadOnly { .. } => RequestAccess::ReadOnly,
        };
        let req = WorkflowRecoveryRequest {
            task_id: task_id.to_owned(),
            action: action_dto,
            expected_operation: parse_workflow_op(expected_operation)?,
            expected_head_oid: expected_head_oid.to_owned(),
            expected_conflicted_paths,
        };
        let (_, Json(task)) = workflows::handlers::recover_repository_workflow(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Extension(access),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    /// Wait for a conflict-session-scoped action task (save, mark resolved, choose side,
    /// or workflow recovery) to settle out of `Queued`/`Running` state.
    pub async fn wait_conflict_action_task(
        &self,
        repo_id: &str,
        session_task_id: &str,
        action_task_id: &str,
        timeout_ms: u64,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_conflict_session(repo_id, session_task_id)?;
        let initial = self
            .engine
            .state
            .tasks
            .get(action_task_id)
            .await
            .ok_or_else(|| EngineError::Api {
                status: 404,
                message: "The conflict action task is no longer available.".to_owned(),
            })?;
        let allowed_op = action_task_id == session_task_id
            || matches!(
                initial.operation.as_str(),
                "workflowConflictSave"
                    | "workflowConflictResolved"
                    | "workflowContinue"
                    | "workflowSkip"
                    | "workflowAbort"
            );
        if initial.repo_id.as_deref() != Some(repo_id) || !allowed_op {
            return Err(EngineError::PermissionDenied(
                "Window capability does not grant access to this task",
            ));
        }
        let is_settled =
            |status: TaskStatus| !matches!(status, TaskStatus::Queued | TaskStatus::Running);
        if is_settled(initial.status) {
            return Ok(initial);
        }
        let mut rx = self.engine.state.events.subscribe();
        let deadline = tokio::time::Instant::now()
            + std::time::Duration::from_millis(timeout_ms.clamp(1_000, 120_000));
        loop {
            if let Some(current) = self.engine.state.tasks.get(action_task_id).await {
                if is_settled(current.status) {
                    return Ok(current);
                }
            } else {
                return Err(EngineError::Api {
                    status: 404,
                    message: "The conflict action task is no longer available.".to_owned(),
                });
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return self
                    .engine
                    .state
                    .tasks
                    .get(action_task_id)
                    .await
                    .ok_or_else(|| EngineError::Api {
                        status: 404,
                        message: "The conflict action task timed out.".to_owned(),
                    });
            }
            let step = (deadline - now).min(std::time::Duration::from_millis(150));
            let _ = tokio::time::timeout(step, rx.recv()).await;
        }
    }

    // === Workflow Preflight / Interactive Rebase / Reset Preflight / Durable Operations ===

    pub async fn preflight_workflow(
        &self,
        repo_id: &str,
        action: &str,
        target_oid: &str,
    ) -> Result<WorkflowPreflightSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let wf_action = match action {
            "merge" => WorkflowAction::Merge,
            "cherryPick" => WorkflowAction::CherryPick,
            "revert" => WorkflowAction::Revert,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported workflow action: {other}"),
                })
            }
        };
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let preview = workflows::service::read_preflight(
            &self.engine.state.git_commands,
            repo_id.to_owned(),
            &target.repository_path,
            wf_action,
            target_oid,
        )
        .await
        .map_err(ApiError::from_workflow_error)?;
        let (merge_kind, incoming_commit_count) = match preview.merge_relation {
            Some(rel) => (
                Some(
                    match rel.kind {
                        MergeKind::UpToDate => "upToDate",
                        MergeKind::FastForward => "fastForward",
                        MergeKind::MergeCommit => "mergeCommit",
                    }
                    .to_owned(),
                ),
                rel.incoming_commit_count,
            ),
            None => (None, 0),
        };
        let (head_identity_kind, head_identity_ref) = match preview.head_identity {
            WorkflowHeadIdentity::Branch { full_ref } => ("branch".to_owned(), full_ref),
            WorkflowHeadIdentity::Detached => ("detached".to_owned(), String::new()),
            WorkflowHeadIdentity::Unborn => ("unborn".to_owned(), String::new()),
        };
        Ok(WorkflowPreflightSummary {
            repo_id: preview.repo_id,
            action: action.to_owned(),
            head_oid: preview.head_oid,
            head_identity_kind,
            head_identity_ref,
            current_branch: preview.current_branch,
            target_oid: preview.target_oid,
            target_subject: preview.target_subject,
            target_parents: preview
                .target_parents
                .into_iter()
                .enumerate()
                .map(|(idx, p)| WorkflowParentSummary {
                    mainline: (idx + 1) as u32,
                    oid: p.oid,
                    subject: p.subject,
                })
                .collect(),
            requires_mainline: preview.requires_mainline,
            operation_in_progress: preview
                .operation_in_progress
                .map(|op| workflow_op_str(op).to_owned()),
            is_clean: preview.is_clean,
            dirty_paths: preview.dirty_paths,
            omitted_dirty_path_count: preview.omitted_dirty_path_count,
            conflicted_paths: preview.conflicted_paths,
            can_start: preview.can_start,
            merge_kind,
            incoming_commit_count,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_commit_workflow_with_options(
        &self,
        repo_id: &str,
        action: &str,
        target_oid: &str,
        expected_head_oid: &str,
        expected_head_identity_kind: &str,
        expected_head_identity_ref: &str,
        no_fast_forward: bool,
        mainline: Option<u32>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let action_dto = match action {
            "merge" => WorkflowActionDto::Merge,
            "cherryPick" => WorkflowActionDto::CherryPick,
            "revert" => WorkflowActionDto::Revert,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported workflow action: {other}"),
                })
            }
        };
        if expected_head_oid.trim().is_empty() {
            return Err(EngineError::Api {
                status: 409,
                message: "Reviewed expected_head_oid is required; refresh workflow preflight before starting.".to_owned(),
            });
        }
        let expected_head_identity = match expected_head_identity_kind.trim() {
            "branch" => {
                let full_ref = expected_head_identity_ref.trim();
                if full_ref.is_empty() {
                    return Err(EngineError::Api {
                        status: 400,
                        message:
                            "expected_head_identity_ref is required when head identity is branch."
                                .to_owned(),
                    });
                }
                Some(WorkflowHeadIdentityDto::Branch {
                    full_ref: full_ref.to_owned(),
                })
            }
            "detached" => Some(WorkflowHeadIdentityDto::Detached),
            "unborn" => Some(WorkflowHeadIdentityDto::Unborn),
            "" => None,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported expected_head_identity_kind: {other}"),
                })
            }
        };
        let req = WorkflowRequest {
            action: action_dto,
            target_oid: target_oid.to_owned(),
            expected_head_oid: expected_head_oid.to_owned(),
            expected_head_identity,
            no_fast_forward: no_fast_forward && action == "merge",
            mainline: if action == "merge" { None } else { mainline },
        };
        let (_, Json(task)) = workflows::handlers::start_repository_workflow(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn preflight_rebase(
        &self,
        repo_id: &str,
        onto_oid: &str,
    ) -> Result<RebasePreviewSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let preview = rebase::read_preview(
            &self.engine.state.git_commands,
            repo_id.to_owned(),
            &target.repository_path,
            onto_oid,
        )
        .await
        .map_err(ApiError::from_workflow_error)?;
        Ok(RebasePreviewSummary {
            repo_id: preview.repo_id,
            head_oid: preview.head_oid,
            onto_oid: preview.onto_oid,
            current_branch: preview.current_branch,
            commits: preview
                .commits
                .into_iter()
                .map(|c| RebaseCommitSummary {
                    oid: c.oid,
                    subject: c.subject,
                })
                .collect(),
            omitted_commit_count: preview.omitted_commit_count,
            published_commit_oids: preview.published_commit_oids,
            dirty_paths: preview.dirty_paths,
            operation_in_progress: preview
                .operation_in_progress
                .map(|op| workflow_op_str(op).to_owned()),
            preview_revision: preview.preview_revision,
            can_start: preview.can_start,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_interactive_rebase(
        &self,
        repo_id: &str,
        expected_head_oid: &str,
        expected_onto_oid: &str,
        preview_revision: &str,
        todo: Vec<RebaseTodoEntry>,
        confirm_drop: bool,
        confirm_published_rewrite: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let mut items = Vec::with_capacity(todo.len());
        for entry in todo {
            let action = match entry.action.as_str() {
                "pick" => RebaseActionDto::Pick,
                "reword" => RebaseActionDto::Reword,
                "edit" => RebaseActionDto::Edit,
                "squash" => RebaseActionDto::Squash,
                "fixup" => RebaseActionDto::Fixup,
                "drop" => RebaseActionDto::Drop,
                other => {
                    return Err(EngineError::Api {
                        status: 400,
                        message: format!("Unsupported rebase action: {other}"),
                    })
                }
            };
            items.push(RebaseTodoItemDto {
                oid: entry.oid,
                action,
                message: entry.message,
            });
        }
        let req = RebaseRequest {
            expected_head_oid: expected_head_oid.to_owned(),
            expected_onto_oid: expected_onto_oid.to_owned(),
            preview_revision: preview_revision.to_owned(),
            todo: items,
            confirm_drop,
            confirm_published_rewrite,
        };
        let (_, Json(task)) = workflows::handlers::start_repository_rebase(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn preflight_reset(
        &self,
        repo_id: &str,
        target_oid: &str,
        mode: &str,
    ) -> Result<ResetPreviewSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let reset_mode = match mode {
            "soft" => workflow_reset::ResetMode::Soft,
            "mixed" => workflow_reset::ResetMode::Mixed,
            "hard" => workflow_reset::ResetMode::Hard,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported reset mode: {other}"),
                })
            }
        };
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let preview = workflow_reset::read_preview(
            &self.engine.state.git_commands,
            repo_id.to_owned(),
            &target.repository_path,
            target_oid,
            reset_mode,
        )
        .await
        .map_err(ApiError::from_workflow_error)?;
        Ok(ResetPreviewSummary {
            repo_id: preview.repo_id,
            expected_head_oid: preview.expected_head_oid,
            target_oid: preview.target_oid,
            current_branch: preview.current_branch,
            mode: mode.to_owned(),
            commits_removed: preview.commits_removed,
            commits_added: preview.commits_added,
            affected_paths: preview.affected_paths,
            omitted_path_count: preview.omitted_path_count,
            dirty_paths: preview.dirty_paths,
            operation_in_progress: preview
                .operation_in_progress
                .map(|op| workflow_op_str(op).to_owned()),
            preview_revision: preview.preview_revision,
            can_start: preview.can_start,
        })
    }

    pub async fn list_active_operations(
        &self,
        repo_id: &str,
    ) -> Result<Vec<DurableOperationSummary>, EngineError> {
        self.require_repo_read(repo_id)?;
        let access = match self.capability {
            WindowCapability::MainReadWrite => RequestAccess::ReadWrite,
            WindowCapability::ConflictSession { .. } => RequestAccess::ConflictOnly,
            WindowCapability::DiffReadOnly { .. } => RequestAccess::ReadOnly,
        };
        let views = self
            .engine
            .state
            .operation_queries
            .list_active(access, repo_id)
            .await
            .map_err(|err| match err {
                crate::features::operations::query::OperationQueryError::Forbidden => {
                    EngineError::PermissionDenied(
                        "Window capability does not grant access to active operations",
                    )
                }
                other => EngineError::Api {
                    status: 500,
                    message: format!("Failed to list active operations: {other:?}"),
                },
            })?;
        Ok(views
            .into_iter()
            .map(|view| {
                let op = view.snapshot.operation;
                let command_label = match &op.request.command {
                    OperationCommand::CheckoutBranch { name, .. } => format!("Checkout {name}"),
                    OperationCommand::CheckoutDetached { target_oid } => {
                        let short: String = target_oid.chars().take(7).collect();
                        format!("Checkout {short}")
                    }
                    OperationCommand::Checkout { target, .. } => format!("Checkout {target}"),
                    OperationCommand::PullMerge { remote, branch, .. } => {
                        format!("Pull (merge) {remote}/{branch}")
                    }
                    OperationCommand::PullRebase { remote, branch, .. } => {
                        format!("Pull (rebase) {remote}/{branch}")
                    }
                };
                let retained_backup_count = op
                    .backups
                    .iter()
                    .filter(|b| {
                        b.disposition == crate::domain::operation::BackupDisposition::Retained
                    })
                    .count() as u32;
                DurableOperationSummary {
                    operation_id: op.operation_id,
                    repo_id: op.repo_id,
                    command_label,
                    phase: to_camel_json_str(&op.state.phase),
                    status: to_camel_json_str(&op.state.status),
                    wait_reason: op.state.wait_reason.as_ref().map(to_camel_json_str),
                    failure_code: op.state.failure_code.as_ref().map(to_camel_json_str),
                    retained_backup_count,
                    version: op.version,
                    allowed_actions: view.allowed_actions.iter().map(to_camel_json_str).collect(),
                    updated_at_ms: op.updated_at_ms,
                }
            })
            .collect())
    }

    pub async fn submit_operation_action(
        &self,
        repo_id: &str,
        operation_id: &str,
        expected_version: i64,
        action_kind: &str,
    ) -> Result<Option<TaskSnapshot>, EngineError> {
        self.require_main_write()?;
        let kind: OperationActionKind = serde_json::from_value(serde_json::Value::String(
            action_kind.to_owned(),
        ))
        .map_err(|_| EngineError::Api {
            status: 400,
            message: format!("Unknown operation action kind: {action_kind}"),
        })?;
        let req = OperationActionRequest {
            request_id: format!(
                "nsh-{}-{}",
                operation_id,
                crate::domain::time::unix_time_ms()
            ),
            expected_version,
            kind,
        };
        let submission = self
            .engine
            .state
            .operation_actions
            .submit(
                &self.engine.state.tasks,
                RequestAccess::ReadWrite,
                repo_id,
                operation_id,
                req,
            )
            .await
            .map_err(|err| EngineError::Api {
                status: 409,
                message: format!("Operation recovery action failed: {err:?}"),
            })?;
        Ok(submission.task)
    }

    // === Remotes, Pull/Push Preflight, & Clone ===

    pub async fn preflight_pull(&self, repo_id: &str) -> Result<PullPreflightSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let preflight =
            remotes::handlers::read_pull_preview(&self.engine.state, repo_id.to_owned()).await?;
        let can_pull_merge = preflight.can_pull(crate::domain::remote::RemotePullStrategy::Merge);
        let can_pull_rebase = preflight.can_pull(crate::domain::remote::RemotePullStrategy::Rebase);
        Ok(PullPreflightSummary {
            repo_id: preflight.repo_id,
            local_branch: preflight.local_branch,
            remote_name: preflight.remote_name,
            remote_branch: preflight.remote_branch,
            local_oid: preflight.local_oid,
            tracking_oid: preflight.tracking_oid,
            ahead: preflight.ahead,
            behind: preflight.behind,
            is_clean: preflight.is_clean,
            merge_requires_preservation: preflight.merge_requires_preservation,
            dirty_paths: preflight.dirty_paths,
            omitted_dirty_path_count: preflight.omitted_dirty_path_count,
            has_conflicts: preflight.has_conflicts,
            operation_in_progress: preflight.operation_in_progress,
            can_pull_merge,
            can_pull_rebase,
        })
    }

    pub async fn pull_with_strategy(
        &self,
        repo_id: &str,
        strategy: &str,
        expected_local_oid: &str,
        expected_tracking_oid: &str,
        preserve_changes: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let strat = match strategy {
            "rebase" => PullStrategy::Rebase,
            _ => PullStrategy::Merge,
        };
        if expected_local_oid.trim().is_empty() || expected_tracking_oid.trim().is_empty() {
            return Err(EngineError::Api {
                status: 409,
                message: "Reviewed pull preflight OIDs are required; refresh pull preview before starting.".to_owned(),
            });
        }
        let (_, Json(task)) = remotes::handlers::pull_repository(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(PullRequest {
                expected_local_oid: expected_local_oid.to_owned(),
                expected_tracking_oid: expected_tracking_oid.to_owned(),
                strategy: strat,
                preserve_changes,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn preflight_push(
        &self,
        repo_id: &str,
        remote_name: Option<&str>,
        remote_branch: Option<&str>,
    ) -> Result<PushPreflightSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let metadata = self
            .engine
            .state
            .repositories
            .refresh_metadata(repo_id)
            .await?;
        let target_ref = match (remote_name, remote_branch) {
            (Some(r), Some(b)) if !r.is_empty() && !b.is_empty() => Some((r, b)),
            _ => None,
        };
        let preflight = push::read_push_preflight_for_target(
            repo_id.to_owned(),
            &target.repository_path,
            metadata.branch.as_deref(),
            metadata.detached,
            target_ref,
            self.engine.state.branch_git.as_ref(),
            self.engine.state.remote_git.as_ref(),
        )
        .await
        .map_err(ApiError::from_push_error)?;
        Ok(PushPreflightSummary {
            repo_id: preflight.repo_id,
            local_branch: preflight.local_branch,
            remote_name: preflight.remote_name,
            remote_branch: preflight.remote_branch,
            local_oid: preflight.local_oid,
            expected_remote_oid: preflight.expected_remote_oid,
            set_upstream: preflight.set_upstream,
            ahead: preflight.ahead,
            behind: preflight.behind,
            commits_to_push: preflight
                .commits_to_push
                .into_iter()
                .map(|c| PushCommitSummary {
                    oid: c.oid,
                    subject: c.subject,
                })
                .collect(),
            overwritten_commit_count: preflight.overwritten_commit_count,
            changed_paths: preflight.changed_paths,
            changed_path_count: preflight.changed_path_count,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn push_with_options(
        &self,
        repo_id: &str,
        remote_name: &str,
        remote_branch: &str,
        expected_local_oid: &str,
        expected_remote_oid: &str,
        force_with_lease: bool,
        tags_mode: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        if expected_local_oid.trim().is_empty() {
            return Err(EngineError::Api {
                status: 409,
                message: "Reviewed push preflight expected_local_oid is required; refresh push preview before starting.".to_owned(),
            });
        }
        let tags = match tags_mode {
            "follow" | "followTags" => PushTags::FollowTags,
            "all" => PushTags::All,
            _ => PushTags::None,
        };
        let (_, Json(task)) = remotes::handlers::push_repository(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(PushRequest {
                expected_local_oid: expected_local_oid.to_owned(),
                expected_remote_oid: expected_remote_oid.to_owned(),
                force_with_lease,
                remote_name: remote_name.to_owned(),
                remote_branch: remote_branch.to_owned(),
                tags,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn list_remotes(&self, repo_id: &str) -> Result<RemoteListSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let Json(snap) = remotes::handlers::repository_remotes(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
        )
        .await?;
        Ok(RemoteListSummary {
            repo_id: snap.repo_id,
            default_remote: snap.default_remote,
            remotes: snap
                .remotes
                .into_iter()
                .map(|r| RemoteInfo {
                    name: r.name,
                    fetch_urls: r.fetch_urls,
                    push_urls: r.push_urls,
                    is_default: r.is_default,
                })
                .collect(),
        })
    }

    pub async fn add_remote(
        &self,
        repo_id: &str,
        name: &str,
        url: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, Json(task)) = remotes::handlers::add_repository_remote(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(RemoteRequest {
                name: name.to_owned(),
                url: Some(url.to_owned()),
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn set_remote_url(
        &self,
        repo_id: &str,
        name: &str,
        url: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, Json(task)) = remotes::handlers::set_repository_remote_url(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(RemoteRequest {
                name: name.to_owned(),
                url: Some(url.to_owned()),
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn delete_remote(
        &self,
        repo_id: &str,
        name: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, Json(task)) = remotes::handlers::delete_repository_remote(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(RemoteNameRequest {
                name: name.to_owned(),
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn set_default_remote(
        &self,
        repo_id: &str,
        name: Option<String>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, Json(task)) = remotes::handlers::set_default_remote(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(DefaultRemoteRequest {
                name: match name {
                    Some(v) if !v.is_empty() => RequiredNullableRemoteName::Value(v),
                    _ => RequiredNullableRemoteName::Null(()),
                },
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn clone_repository(
        &self,
        remote_url: String,
        parent_path: String,
        directory_name: String,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        self.engine
            .state
            .clones
            .queue(remote_url, parent_path, directory_name)
            .await
            .map_err(|err| EngineError::Api {
                status: 400,
                message: format!("Clone failed: {err:?}"),
            })
    }

    // === Shelves & Stashes ===

    pub async fn list_shelves(&self, repo_id: &str) -> Result<Vec<ShelfSummary>, EngineError> {
        self.require_repo_read(repo_id)?;
        let _ = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let store = self.engine.state.shelf_store.clone();
        let rid = repo_id.to_owned();
        let shelves = tokio::task::spawn_blocking(move || store.list_shelf_snapshots(&rid))
            .await
            .map_err(|_| EngineError::Api {
                status: 503,
                message: "Shelf storage unavailable.".to_owned(),
            })?
            .map_err(|_| EngineError::Api {
                status: 503,
                message: "Could not read shelves.".to_owned(),
            })?;
        Ok(shelves
            .into_iter()
            .map(|s| ShelfSummary {
                shelf_id: s.shelf_id,
                repo_id: s.repo_id,
                name: s.name,
                description: s.description,
                paths: s.paths,
                scope: s.scope.map(|sc| match sc {
                    crate::domain::diff::DiffScope::WorkingTree => "workingTree".to_owned(),
                    crate::domain::diff::DiffScope::Index => "index".to_owned(),
                    crate::domain::diff::DiffScope::Commit => "commit".to_owned(),
                }),
                head_oid: s.head_oid,
                created_at_ms: s.created_at_ms,
            })
            .collect())
    }

    pub async fn get_shelf_detail(
        &self,
        repo_id: &str,
        shelf_id: &str,
    ) -> Result<ShelfDetailSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let Json(detail) = shelves::handlers::get_repository_shelf(
            State(self.engine.state.clone()),
            Path((repo_id.to_owned(), shelf_id.to_owned())),
        )
        .await?;
        Ok(ShelfDetailSummary {
            shelf_id: detail.shelf.shelf_id,
            name: detail.shelf.name,
            description: detail.shelf.description,
            paths: detail.shelf.paths,
            patch: detail.patch,
        })
    }

    pub async fn preflight_apply_shelf(
        &self,
        repo_id: &str,
        shelf_id: &str,
    ) -> Result<ShelfApplyPreviewSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let Json(preview) = shelves::handlers::preflight_repository_shelf_apply(
            State(self.engine.state.clone()),
            Path((repo_id.to_owned(), shelf_id.to_owned())),
        )
        .await?;
        Ok(ShelfApplyPreviewSummary {
            shelf_id: shelf_id.to_owned(),
            expected_head_oid: preview.expected_head_oid,
            preview_revision: preview.preview_revision,
            can_apply_cleanly: preview.can_apply_cleanly,
            can_apply_with_conflicts: preview.can_apply_with_conflicts,
        })
    }

    pub async fn apply_shelf(
        &self,
        repo_id: &str,
        shelf_id: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let preview = self.preflight_apply_shelf(repo_id, shelf_id).await?;
        self.apply_shelf_reviewed(
            repo_id,
            shelf_id,
            preview.expected_head_oid,
            preview.preview_revision,
        )
        .await
    }

    pub async fn apply_shelf_reviewed(
        &self,
        repo_id: &str,
        shelf_id: &str,
        expected_head_oid: Option<String>,
        preview_revision: String,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, Json(task)) = shelves::handlers::apply_repository_shelf(
            State(self.engine.state.clone()),
            Path((repo_id.to_owned(), shelf_id.to_owned())),
            Ok(Json(ShelfApplyRequest {
                expected_head_oid,
                preview_revision,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn delete_shelf(&self, repo_id: &str, shelf_id: &str) -> Result<(), EngineError> {
        self.require_main_write()?;
        let _ = shelves::handlers::delete_repository_shelf(
            State(self.engine.state.clone()),
            Path((repo_id.to_owned(), shelf_id.to_owned())),
        )
        .await?;
        Ok(())
    }

    pub async fn list_stashes(&self, repo_id: &str) -> Result<Vec<StashSummary>, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let entries = stash::service::list(&target.repository_path)
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not list stashes: {e:?}"),
            })?;
        Ok(entries
            .into_iter()
            .map(|e| StashSummary {
                index: e.index,
                oid: e.oid,
                base_oid: e.base_oid,
                branch: e.branch,
                message: e.message,
                created_at_ms: e.created_at_ms,
            })
            .collect())
    }

    pub async fn create_stash(
        &self,
        repo_id: &str,
        message: Option<String>,
        include_untracked: bool,
        paths: Vec<String>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, Json(task)) = stash::ops_handlers::create_stash(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(StashCreateRequest {
                message,
                include_untracked,
                paths,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn preview_stash(
        &self,
        repo_id: &str,
        oid: &str,
    ) -> Result<StashPreviewSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let entry = stash::ops::entry_for(&target.repository_path, oid)
            .await
            .map_err(|e| EngineError::Api {
                status: 404,
                message: format!("Could not read stash entry: {e:?}"),
            })?;
        let mut paths = stash::ops::restore_paths(&target.repository_path, &entry)
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not inspect stash paths: {e:?}"),
            })?;
        let patch_bytes = stash::ops::import_patch(&target.repository_path, &entry)
            .await
            .unwrap_or_default();
        let metadata = self
            .engine
            .state
            .repositories
            .refresh_metadata(repo_id)
            .await?;
        let status = self.engine.state.status.snapshot(repo_id).await?;
        let overlapping_dirty_paths: Vec<String> = status
            .files
            .iter()
            .filter(|file| file.has_unignored_changes() && paths.contains(&file.path))
            .map(|file| file.path.clone())
            .collect();
        let operation_in_progress =
            metadata.state != "normal" || status.files.iter().any(|f| f.is_conflicted());
        let omitted_path_count = paths.len().saturating_sub(stash::ops::MAX_LISTED_PATHS);
        paths.truncate(stash::ops::MAX_LISTED_PATHS);
        let patch = String::from_utf8_lossy(&patch_bytes).into_owned();
        Ok(StashPreviewSummary {
            oid: entry.oid,
            index: entry.index,
            head_oid: metadata.head,
            base_oid: entry.base_oid,
            paths,
            omitted_path_count,
            can_apply: !operation_in_progress,
            overlapping_dirty_paths,
            operation_in_progress,
            patch,
        })
    }

    pub async fn apply_stash(
        &self,
        repo_id: &str,
        oid: &str,
        pop: bool,
        paths: Vec<String>,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let metadata = self
            .engine
            .state
            .repositories
            .refresh_metadata(repo_id)
            .await?;
        let (_, Json(task)) = stash::ops_handlers::apply_stash(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(StashApplyRequest {
                oid: oid.to_owned(),
                pop,
                expected_head_oid: metadata.head,
                paths,
            })),
        )
        .await?;
        Ok(task)
    }

    pub async fn drop_stash(&self, repo_id: &str, oid: &str) -> Result<(), EngineError> {
        self.require_main_write()?;
        let _ = stash::ops_handlers::drop_stash(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(StashDropRequest {
                oid: oid.to_owned(),
            })),
        )
        .await?;
        Ok(())
    }

    pub async fn import_stash_to_shelf(
        &self,
        repo_id: &str,
        oid: &str,
        name: Option<String>,
        drop_after: bool,
    ) -> Result<StashImportSummary, EngineError> {
        self.require_main_write()?;
        let Json(imported) = stash::ops_handlers::import_stash(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(StashImportRequest {
                oid: oid.to_owned(),
                name,
                drop_after,
            })),
        )
        .await?;
        Ok(StashImportSummary {
            repo_id: imported.repo_id,
            shelf_id: imported.shelf_id,
            name: imported.name,
            path_count: imported.path_count,
            dropped: imported.dropped,
        })
    }

    // === Pipelines / Automations & Task Controls ===

    pub async fn list_pipeline_rules(
        &self,
        repo_id: Option<&str>,
    ) -> Result<Vec<PipelineRuleSummary>, EngineError> {
        match repo_id {
            Some(rid) => {
                self.require_repo_read(rid)?;
                self.engine
                    .state
                    .repository_targets
                    .read_target(rid)
                    .await?;
                let rules = self.engine.state.pipelines.list_project_rules(rid).await?;
                Ok(rules.into_iter().map(pipeline_rule_to_summary).collect())
            }
            None => {
                self.require_main_write()?;
                let store = self.engine.state.pipeline_store.clone();
                let rules = tokio::task::spawn_blocking(move || store.list_global_pipeline_rules())
                    .await
                    .map_err(|_| EngineError::Api {
                        status: 503,
                        message: "Pipeline store unavailable.".to_owned(),
                    })??;
                Ok(rules.into_iter().map(pipeline_rule_to_summary).collect())
            }
        }
    }

    pub async fn save_pipeline_rules(
        &self,
        repo_id: Option<&str>,
        rules: Vec<PipelineRuleSummary>,
    ) -> Result<Vec<PipelineRuleSummary>, EngineError> {
        self.require_main_write()?;
        let mut domain_rules: Vec<PipelineRule> =
            rules.into_iter().map(summary_to_pipeline_rule).collect();
        validate_rules(&domain_rules).map_err(|err| EngineError::Api {
            status: 400,
            message: format!("Invalid pipeline rule: {err:?}"),
        })?;
        for rule in &mut domain_rules {
            rule.normalize();
        }
        let to_store = domain_rules.clone();
        match repo_id {
            Some(rid) => {
                self.engine
                    .state
                    .repository_targets
                    .read_target(rid)
                    .await?;
                self.engine
                    .state
                    .pipelines
                    .save_project_rules(rid, &to_store)
                    .await?;
            }
            None => {
                let store = self.engine.state.pipeline_store.clone();
                tokio::task::spawn_blocking(move || store.replace_global_pipeline_rules(&to_store))
                    .await
                    .map_err(|_| EngineError::Api {
                        status: 503,
                        message: "Pipeline store unavailable.".to_owned(),
                    })??;
            }
        }
        Ok(domain_rules
            .into_iter()
            .map(pipeline_rule_to_summary)
            .collect())
    }

    pub async fn list_pipeline_runs(
        &self,
        repo_id: &str,
        limit: usize,
    ) -> Result<Vec<PipelineRunSummary>, EngineError> {
        self.require_repo_read(repo_id)?;
        let runs = self
            .engine
            .state
            .pipelines
            .list_runs(repo_id, limit.clamp(1, 200) as u32)
            .map_err(map_pipeline_err)?;
        Ok(runs.into_iter().map(pipeline_run_to_summary).collect())
    }

    pub async fn start_pipeline_run(
        &self,
        repo_id: &str,
        rule_id: &str,
        source_branch: &str,
        source_oid: &str,
        execution_mode: Option<&str>,
    ) -> Result<PipelineRunSummary, EngineError> {
        self.require_main_write()?;
        let mode = match execution_mode {
            Some("switchInPlace") => Some(ExecutionMode::SwitchInPlace),
            Some("temporaryWorktree") => Some(ExecutionMode::TemporaryWorktree),
            _ => None,
        };
        let run = self
            .engine
            .state
            .pipelines
            .start_run(
                repo_id,
                StartRun::Manual {
                    rule_id: rule_id.to_owned(),
                    source_branch: source_branch.to_owned(),
                    source_oid: source_oid.to_owned(),
                    targets: None,
                    execution_mode: mode,
                },
            )
            .await
            .map_err(map_pipeline_err)?;
        Ok(pipeline_run_to_summary(run))
    }

    /// Confirm a pending `afterPush`/`afterCommit` pipeline run, optionally restricted to a
    /// user-selected subset of target branches.
    pub async fn confirm_pipeline_run(
        &self,
        repo_id: &str,
        run_id: &str,
        targets: Option<Vec<String>>,
    ) -> Result<PipelineRunSummary, EngineError> {
        self.require_main_write()?;
        let filtered_targets = targets.filter(|list| !list.is_empty());
        let run = self
            .engine
            .state
            .pipelines
            .start_run(
                repo_id,
                StartRun::Confirm {
                    run_id: run_id.to_owned(),
                    targets: filtered_targets,
                },
            )
            .await
            .map_err(map_pipeline_err)?;
        Ok(pipeline_run_to_summary(run))
    }

    /// Return the effective pipeline execution mode (`"temporaryWorktree"` | `"switchInPlace"`)
    /// for a repository.
    pub async fn get_pipeline_execution_mode(&self, repo_id: &str) -> Result<String, EngineError> {
        self.require_repo_read(repo_id)?;
        let store = self.engine.state.pipeline_store.clone();
        let rid = repo_id.to_owned();
        let mode = tokio::task::spawn_blocking(move || {
            let app = store.pipeline_app_settings()?;
            let repo = store.pipeline_repository_settings(&rid)?;
            Ok::<_, crate::domain::error::RepositoryError>(app.resolve(repo).execution_mode)
        })
        .await
        .map_err(|e| EngineError::Api {
            status: 500,
            message: format!("Could not read pipeline settings: {e}"),
        })?
        .map_err(|_| EngineError::Api {
            status: 503,
            message: "Pipeline settings storage is unavailable.".to_owned(),
        })?;
        Ok(match mode {
            ExecutionMode::TemporaryWorktree => "temporaryWorktree",
            ExecutionMode::SwitchInPlace => "switchInPlace",
        }
        .to_owned())
    }

    pub async fn export_pipeline_rules_json(&self, repo_id: &str) -> Result<String, EngineError> {
        self.require_repo_read(repo_id)?;
        let rules = self
            .engine
            .state
            .pipelines
            .list_project_rules(repo_id)
            .await?;
        Ok(sharing::render_document(&sharing::export_document(&rules)))
    }

    pub async fn write_pipeline_rules_file(&self, repo_id: &str) -> Result<String, EngineError> {
        self.require_main_write()?;
        let target = self
            .engine
            .state
            .repository_targets
            .read_target(repo_id)
            .await?;
        let rules = self
            .engine
            .state
            .pipelines
            .list_project_rules(repo_id)
            .await?;
        let text = sharing::render_document(&sharing::export_document(&rules));
        let folder = target.join(sharing::RULES_FILE_DIRECTORY);
        let dest = folder.join(sharing::RULES_FILE_NAME);
        tokio::task::spawn_blocking(move || -> std::io::Result<()> {
            use std::io::Write;
            if let Ok(meta) = std::fs::symlink_metadata(&folder) {
                if meta.file_type().is_symlink() || !meta.is_dir() {
                    return Err(std::io::Error::other(
                        "the .gitcrest entry is not a plain folder",
                    ));
                }
            } else {
                std::fs::create_dir(&folder)?;
            }
            let mut tmp = tempfile::NamedTempFile::new_in(&folder)?;
            tmp.write_all(text.as_bytes())?;
            tmp.as_file().sync_all()?;
            tmp.persist(&dest).map_err(|e| e.error)?;
            Ok(())
        })
        .await
        .map_err(|e| EngineError::Api {
            status: 500,
            message: format!("Export worker failed: {e}"),
        })?
        .map_err(|e| EngineError::Api {
            status: 409,
            message: format!("Could not write .gitcrest/pipelines.json: {e}"),
        })?;
        Ok(format!(
            "{}/{}",
            sharing::RULES_FILE_DIRECTORY,
            sharing::RULES_FILE_NAME
        ))
    }

    pub async fn import_pipeline_rules(
        &self,
        repo_id: &str,
        document_json: Option<String>,
        apply: bool,
    ) -> Result<PipelineImportSummary, EngineError> {
        if apply {
            self.require_main_write()?;
        } else {
            self.require_repo_read(repo_id)?;
        }
        let bytes = match document_json.filter(|s| !s.trim().is_empty()) {
            Some(text) => text.into_bytes(),
            None => {
                let target = self
                    .engine
                    .state
                    .repository_targets
                    .read_target(repo_id)
                    .await?;
                let dir = target.join(sharing::RULES_FILE_DIRECTORY);
                let dir_meta =
                    tokio::fs::symlink_metadata(&dir)
                        .await
                        .map_err(|_| EngineError::Api {
                            status: 404,
                            message: "This repository has no .gitcrest/pipelines.json.".to_owned(),
                        })?;
                if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
                    return Err(EngineError::Api {
                        status: 400,
                        message: ".gitcrest must be a regular directory inside the repository."
                            .to_owned(),
                    });
                }
                let path = dir.join(sharing::RULES_FILE_NAME);
                let meta =
                    tokio::fs::symlink_metadata(&path)
                        .await
                        .map_err(|_| EngineError::Api {
                            status: 404,
                            message: "This repository has no .gitcrest/pipelines.json.".to_owned(),
                        })?;
                if !meta.is_file() {
                    return Err(EngineError::Api {
                        status: 400,
                        message: ".gitcrest/pipelines.json is not a regular file.".to_owned(),
                    });
                }
                if meta.len() > sharing::MAX_FILE_BYTES as u64 {
                    return Err(EngineError::Api {
                        status: 400,
                        message: "The rules file is too large (max 256 KiB).".to_owned(),
                    });
                }
                tokio::fs::read(&path).await.map_err(|_| EngineError::Api {
                    status: 404,
                    message: "Could not read .gitcrest/pipelines.json.".to_owned(),
                })?
            }
        };
        let document = sharing::parse_document(&bytes).map_err(|err| EngineError::Api {
            status: 400,
            message: match err {
                sharing::SharingError::TooLarge => "The rules document is too large.".to_owned(),
                sharing::SharingError::Malformed => {
                    "The rules document is not valid JSON.".to_owned()
                }
                sharing::SharingError::UnsupportedVersion(v) => {
                    format!("Unsupported rules schemaVersion {v}.")
                }
                sharing::SharingError::TooManyRules => {
                    format!("At most {} rules can be saved.", sharing::MAX_RULES)
                }
                sharing::SharingError::InvalidRule(pos, inner) => {
                    format!("Rule #{pos} is invalid: {inner:?}")
                }
            },
        })?;
        let existing = self
            .engine
            .state
            .pipelines
            .list_project_rules(repo_id)
            .await?;
        let merged = sharing::merge_imported(&existing, &document.rules).map_err(|err| {
            EngineError::Api {
                status: 400,
                message: format!("Could not merge imported rules: {err:?}"),
            }
        })?;
        let imported = merged[existing.len()..].to_vec();
        if apply {
            self.engine
                .state
                .pipelines
                .save_project_rules(repo_id, &merged)
                .await?;
        }
        Ok(PipelineImportSummary {
            imported: imported.into_iter().map(pipeline_rule_to_summary).collect(),
            rules: merged.into_iter().map(pipeline_rule_to_summary).collect(),
        })
    }

    pub async fn act_pipeline_run(
        &self,
        repo_id: &str,
        run_id: &str,
        action: &str,
    ) -> Result<PipelineRunSummary, EngineError> {
        self.require_main_write()?;
        let act = match action {
            "resume" => RunAction::Resume,
            "skipTarget" => RunAction::SkipTarget,
            "stop" => RunAction::Stop,
            "returnToSource" => RunAction::ReturnToSource,
            "discard" => RunAction::Discard,
            other => {
                return Err(EngineError::Api {
                    status: 400,
                    message: format!("Unsupported pipeline run action: {other}"),
                })
            }
        };
        let run = self
            .engine
            .state
            .pipelines
            .act(repo_id, run_id, act)
            .await
            .map_err(map_pipeline_err)?;
        Ok(pipeline_run_to_summary(run))
    }

    pub async fn cancel_task(&self, task_id: &str) -> Result<Option<TaskSnapshot>, EngineError> {
        self.require_main_write()?;
        self.engine
            .state
            .tasks
            .cancel(task_id)
            .await
            .map_err(|msg| EngineError::Api {
                status: 409,
                message: msg,
            })
    }

    // === Settings: Identity, Commit Signing, Hosting Accounts, Credentials, & AI Providers ===

    pub async fn get_identity(
        &self,
        repo_id: Option<&str>,
    ) -> Result<IdentitySummary, EngineError> {
        let repo_path = match repo_id {
            Some(rid) => {
                self.require_repo_read(rid)?;
                let target = self
                    .engine
                    .state
                    .repository_targets
                    .task_target(rid)
                    .await?;
                Some(target.repository_path)
            }
            None => {
                self.require_main_write()?;
                None
            }
        };
        let id = identity::service::read(repo_path.as_deref())
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not read Git identity: {e:?}"),
            })?;
        Ok(IdentitySummary {
            name: id.name,
            email: id.email,
        })
    }

    pub async fn set_identity(
        &self,
        repo_id: Option<&str>,
        name: &str,
        email: &str,
    ) -> Result<IdentitySummary, EngineError> {
        self.require_main_write()?;
        let (repo_path, scope) = match repo_id {
            Some(rid) => {
                let target = self
                    .engine
                    .state
                    .repository_targets
                    .task_target(rid)
                    .await?;
                (
                    Some(target.repository_path),
                    identity::service::Scope::Local,
                )
            }
            None => (None, identity::service::Scope::Global),
        };
        identity::service::write(repo_path.as_deref(), scope, name, email)
            .await
            .map_err(|e| EngineError::Api {
                status: 400,
                message: format!("Could not update Git identity: {e:?}"),
            })?;
        let id = identity::service::read(repo_path.as_deref())
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not read updated Git identity: {e:?}"),
            })?;
        Ok(IdentitySummary {
            name: id.name,
            email: id.email,
        })
    }

    pub async fn clear_repo_identity(&self, repo_id: &str) -> Result<(), EngineError> {
        self.require_main_write()?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        identity::service::clear_local(&target.repository_path)
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not clear repository identity: {e:?}"),
            })
    }

    pub async fn get_signing_config(&self, repo_id: &str) -> Result<SigningSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let cfg = signing::service::read_config(&target.repository_path, repo_id.to_owned())
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not read commit signing configuration: {e:?}"),
            })?;
        let configured = cfg.signing_key.is_some();
        Ok(SigningSummary {
            enabled: cfg.sign_by_default,
            format: cfg.format,
            signing_key: cfg.signing_key,
            program: cfg.program,
            configured,
        })
    }

    pub async fn test_signing(&self, repo_id: &str) -> Result<SigningTestSummary, EngineError> {
        self.require_main_write()?;
        let target = self
            .engine
            .state
            .repository_targets
            .task_target(repo_id)
            .await?;
        let cfg = signing::service::read_config(&target.repository_path, repo_id.to_owned())
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Could not read commit signing configuration: {e:?}"),
            })?;
        let (signed, output) = signing::service::test_signing(&target.repository_path)
            .await
            .map_err(|e| EngineError::Api {
                status: 500,
                message: format!("Commit signing test failed: {e:?}"),
            })?;
        Ok(SigningTestSummary {
            ok: signed,
            format: cfg.format,
            message: if signed {
                "Signing test succeeded.".to_owned()
            } else {
                "Signing test failed.".to_owned()
            },
            detail: (!output.is_empty()).then_some(output),
        })
    }

    pub async fn list_accounts(&self) -> Result<Vec<AccountSummaryInfo>, EngineError> {
        self.require_main_write()?;
        let list = self
            .engine
            .state
            .accounts
            .list()
            .await
            .map_err(ApiError::from_account_error)?;
        Ok(list
            .accounts
            .into_iter()
            .map(|a| AccountSummaryInfo {
                account_id: a.account_id,
                provider: a.provider.as_str().to_owned(),
                host: a.host,
                login: a.login,
                display_name: a.display_name,
                auth_kind: a.auth_kind.as_str().to_owned(),
                state: a.state.as_str().to_owned(),
                selected: a.selected,
            })
            .collect())
    }

    pub async fn sign_in_account_token(
        &self,
        provider: &str,
        host: &str,
        token: &str,
    ) -> Result<AccountSummaryInfo, EngineError> {
        self.require_main_write()?;
        let p = HostingProvider::parse(provider).ok_or_else(|| EngineError::Api {
            status: 400,
            message: format!("Unsupported hosting provider: {provider}"),
        })?;
        let a = self
            .engine
            .state
            .accounts
            .sign_in_with_token(p, host, token)
            .await
            .map_err(ApiError::from_account_error)?;
        Ok(AccountSummaryInfo {
            account_id: a.account_id,
            provider: a.provider.as_str().to_owned(),
            host: a.host,
            login: a.login,
            display_name: a.display_name,
            auth_kind: a.auth_kind.as_str().to_owned(),
            state: a.state.as_str().to_owned(),
            selected: a.selected,
        })
    }

    pub async fn select_account(
        &self,
        account_id: &str,
    ) -> Result<AccountSummaryInfo, EngineError> {
        self.require_main_write()?;
        let a = self
            .engine
            .state
            .accounts
            .select(account_id)
            .await
            .map_err(ApiError::from_account_error)?;
        Ok(AccountSummaryInfo {
            account_id: a.account_id,
            provider: a.provider.as_str().to_owned(),
            host: a.host,
            login: a.login,
            display_name: a.display_name,
            auth_kind: a.auth_kind.as_str().to_owned(),
            state: a.state.as_str().to_owned(),
            selected: a.selected,
        })
    }

    pub async fn sign_out_account(&self, account_id: &str) -> Result<(), EngineError> {
        self.require_main_write()?;
        self.engine
            .state
            .accounts
            .sign_out(account_id)
            .await
            .map_err(ApiError::from_account_error)?;
        Ok(())
    }

    pub async fn get_credential_status(
        &self,
        host: &str,
    ) -> Result<CredentialStatusSummary, EngineError> {
        self.require_main_write()?;
        let manager = self.engine.state.credentials.clone();
        let host = host.to_owned();
        let status = tokio::task::spawn_blocking(move || manager.status(&host))
            .await
            .map_err(|_| {
                ApiError::from_credential_error(crate::credentials::CredentialError::Unavailable)
            })?
            .map_err(ApiError::from_credential_error)?;
        Ok(CredentialStatusSummary {
            host: status.host,
            username: status.username,
            is_configured: status.is_configured,
        })
    }

    pub async fn set_credential(
        &self,
        host: &str,
        username: &str,
        token: &str,
    ) -> Result<CredentialStatusSummary, EngineError> {
        self.require_main_write()?;
        let manager = self.engine.state.credentials.clone();
        let host = host.to_owned();
        let username = username.to_owned();
        let token = token.to_owned();
        let status = tokio::task::spawn_blocking(move || manager.set(&host, &username, &token))
            .await
            .map_err(|_| {
                ApiError::from_credential_error(crate::credentials::CredentialError::Unavailable)
            })?
            .map_err(ApiError::from_credential_error)?;
        Ok(CredentialStatusSummary {
            host: status.host,
            username: status.username,
            is_configured: status.is_configured,
        })
    }

    pub async fn delete_credential(&self, host: &str) -> Result<(), EngineError> {
        self.require_main_write()?;
        let manager = self.engine.state.credentials.clone();
        let host = host.to_owned();
        tokio::task::spawn_blocking(move || manager.delete(&host))
            .await
            .map_err(|_| {
                ApiError::from_credential_error(crate::credentials::CredentialError::Unavailable)
            })?
            .map_err(ApiError::from_credential_error)?;
        Ok(())
    }

    pub async fn get_task_retention_days(&self) -> Result<u32, EngineError> {
        self.require_main_write()?;
        Ok(self.engine.state.tasks.retention_days() as u32)
    }

    pub async fn set_task_retention_days(&self, days: u32) -> Result<u32, EngineError> {
        self.require_main_write()?;
        let clamped = days.clamp(1, 365);
        self.engine
            .state
            .tasks
            .set_retention_days(u64::from(clamped))
            .await
            .map_err(|message| EngineError::Api {
                status: 400,
                message,
            })?;
        Ok(self.engine.state.tasks.retention_days() as u32)
    }

    pub async fn has_active_ai_provider(&self) -> Result<bool, EngineError> {
        match self.capability {
            WindowCapability::MainReadWrite | WindowCapability::ConflictSession { .. } => {}
            WindowCapability::DiffReadOnly { .. } => {
                return Err(EngineError::PermissionDenied(
                    "DiffReadOnly window cannot query AI settings",
                ));
            }
        }
        let Json(s) = settings::get_ai_settings(State(self.engine.state.clone())).await?;
        let configured = s
            .active_provider_id
            .as_deref()
            .is_some_and(|active_id| s.providers.iter().any(|p| p.id == active_id));
        Ok(configured)
    }

    pub async fn get_ai_settings(&self) -> Result<AiSettingsSummary, EngineError> {
        self.require_main_write()?;
        let Json(s) = settings::get_ai_settings(State(self.engine.state.clone())).await?;
        Ok(AiSettingsSummary {
            active_provider_id: s.active_provider_id,
            providers: s
                .providers
                .into_iter()
                .map(|p| AiProviderSummary {
                    id: p.id,
                    name: p.name,
                    api_format: api_format_str(p.api_format).to_owned(),
                    base_url: p.base_url,
                    model: p.model,
                    max_output_tokens: p.max_output_tokens,
                    has_api_key: p.has_api_key,
                    is_local: p.is_local,
                })
                .collect(),
            config_path: s.config_path,
        })
    }

    pub async fn set_ai_settings(
        &self,
        active_provider_id: Option<String>,
        providers: Vec<AiProviderInputData>,
    ) -> Result<AiSettingsSummary, EngineError> {
        self.require_main_write()?;
        let req = AiSettingsRequest {
            active_provider_id,
            providers: providers
                .into_iter()
                .map(|p| AiProviderInput {
                    id: p.id,
                    name: p.name,
                    api_format: parse_api_format(&p.api_format),
                    base_url: p.base_url,
                    model: p.model,
                    max_output_tokens: p.max_output_tokens,
                    api_key: p.api_key.map(zeroize::Zeroizing::new),
                })
                .collect(),
        };
        let Json(s) =
            settings::set_ai_settings(State(self.engine.state.clone()), Ok(Json(req))).await?;
        Ok(AiSettingsSummary {
            active_provider_id: s.active_provider_id,
            providers: s
                .providers
                .into_iter()
                .map(|p| AiProviderSummary {
                    id: p.id,
                    name: p.name,
                    api_format: api_format_str(p.api_format).to_owned(),
                    base_url: p.base_url,
                    model: p.model,
                    max_output_tokens: p.max_output_tokens,
                    has_api_key: p.has_api_key,
                    is_local: p.is_local,
                })
                .collect(),
            config_path: s.config_path,
        })
    }

    pub async fn start_account_device_flow(
        &self,
        provider: &str,
        host: &str,
    ) -> Result<DeviceFlowSummary, EngineError> {
        self.require_main_write()?;
        let p = HostingProvider::parse(provider).ok_or_else(|| EngineError::Api {
            status: 400,
            message: format!("Unsupported hosting provider: {provider}"),
        })?;
        let flow = self
            .engine
            .state
            .accounts
            .start_device_flow(p, host)
            .await
            .map_err(ApiError::from_account_error)?;
        Ok(device_flow_to_summary(flow))
    }

    pub async fn get_account_device_flow(
        &self,
        flow_id: &str,
    ) -> Result<DeviceFlowSummary, EngineError> {
        self.require_main_write()?;
        let flow = self
            .engine
            .state
            .accounts
            .device_flow(flow_id)
            .map_err(ApiError::from_account_error)?;
        Ok(device_flow_to_summary(flow))
    }

    pub async fn cancel_account_device_flow(&self, flow_id: &str) -> Result<(), EngineError> {
        self.require_main_write()?;
        self.engine
            .state
            .accounts
            .cancel_device_flow(flow_id)
            .map_err(ApiError::from_account_error)?;
        Ok(())
    }

    pub async fn validate_account(
        &self,
        account_id: &str,
    ) -> Result<AccountSummaryInfo, EngineError> {
        self.require_main_write()?;
        let a = self
            .engine
            .state
            .accounts
            .validate(account_id)
            .await
            .map_err(ApiError::from_account_error)?;
        Ok(AccountSummaryInfo {
            account_id: a.account_id,
            provider: a.provider.as_str().to_owned(),
            host: a.host,
            login: a.login,
            display_name: a.display_name,
            auth_kind: a.auth_kind.as_str().to_owned(),
            state: a.state.as_str().to_owned(),
            selected: a.selected,
        })
    }

    pub async fn test_ai_provider(
        &self,
        provider: AiProviderInputData,
    ) -> Result<AiProviderTestSummary, EngineError> {
        self.require_main_write()?;
        let req = AiProviderTestRequest {
            provider: AiProviderInput {
                id: provider.id,
                name: provider.name,
                api_format: parse_api_format(&provider.api_format),
                base_url: provider.base_url,
                model: provider.model,
                max_output_tokens: provider.max_output_tokens,
                api_key: provider.api_key.map(zeroize::Zeroizing::new),
            },
        };
        let Json(reply) =
            settings::test_ai_provider(State(self.engine.state.clone()), Ok(Json(req))).await?;
        Ok(AiProviderTestSummary {
            model: reply.model,
            response: reply.response,
        })
    }

    pub async fn rename_branch(
        &self,
        repo_id: &str,
        name: &str,
        new_name: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let req = RenameBranchRequest {
            name: name.to_owned(),
            new_name: new_name.to_owned(),
        };
        let (_, Json(task)) = branches::handlers::rename_repository_branch(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn preflight_branch_switch(
        &self,
        repo_id: &str,
        name: &str,
        remote: bool,
        commit: bool,
    ) -> Result<BranchSwitchPreflightSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let query = BranchNameQuery {
            name: name.to_owned(),
            remote,
            commit,
        };
        let Json(p) = branches::handlers::preflight_branch_switch(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Query(query)),
        )
        .await?;
        Ok(BranchSwitchPreflightSummary {
            repo_id: p.repo_id,
            current: p.current,
            target: p.target,
            local_branch: p.local_branch,
            creates_local_branch: p.creates_local_branch,
            detached: p.detached,
            is_clean: p.is_clean,
            dirty_files: p.dirty_files,
            potentially_overwritten_paths: p.potentially_overwritten_paths,
        })
    }

    pub async fn prune_worktrees(&self, repo_id: &str) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let (_, Json(task)) = branches::handlers::prune_repository_worktrees(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
        )
        .await?;
        Ok(task)
    }

    pub async fn set_branch_upstream(
        &self,
        repo_id: &str,
        local_branch: &str,
        remote_name: &str,
        remote_branch: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let req = BranchUpstreamRequest {
            local_branch: local_branch.to_owned(),
            remote_name: remote_name.to_owned(),
            remote_branch: remote_branch.to_owned(),
        };
        let (_, Json(task)) = remotes::handlers::set_branch_upstream(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn preview_remote_branch_delete(
        &self,
        repo_id: &str,
        remote_name: &str,
        remote_branch: &str,
    ) -> Result<RemoteBranchDeletePreviewSummary, EngineError> {
        self.require_repo_read(repo_id)?;
        let query = RemoteBranchDeleteQuery {
            remote_name: remote_name.to_owned(),
            remote_branch: remote_branch.to_owned(),
        };
        let Json(p) = remotes::handlers::preview_repository_remote_branch_delete(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Query(query)),
        )
        .await?;
        Ok(RemoteBranchDeletePreviewSummary {
            repo_id: p.repo_id,
            remote_name: p.remote_name,
            remote_branch: p.remote_branch,
            target_ref: p.target_ref,
            expected_remote_oid: p.expected_remote_oid,
            commits_only_on_remote: p.commits_only_on_remote,
            affected_paths: p.affected_paths,
            omitted_path_count: p.omitted_path_count,
            preview_revision: p.preview_revision,
            can_delete: p.can_delete,
        })
    }

    pub async fn delete_remote_branch(
        &self,
        repo_id: &str,
        remote_name: &str,
        remote_branch: &str,
        expected_remote_oid: &str,
        preview_revision: &str,
        confirm_delete: bool,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let req = RemoteBranchDeleteRequest {
            remote_name: remote_name.to_owned(),
            remote_branch: remote_branch.to_owned(),
            expected_remote_oid: expected_remote_oid.to_owned(),
            preview_revision: preview_revision.to_owned(),
            confirm_delete,
        };
        let (_, Json(task)) = remotes::handlers::delete_repository_remote_branch(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn preview_remote_tag(
        &self,
        repo_id: &str,
        remote_name: &str,
        name: &str,
    ) -> Result<RemoteTagPreview, EngineError> {
        self.require_repo_read(repo_id)?;
        let query = RemoteTagQuery {
            remote_name: remote_name.to_owned(),
            name: name.to_owned(),
        };
        let Json(preview) = tags::handlers::preview_remote_tag(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Query(query)),
        )
        .await?;
        Ok(preview)
    }

    pub async fn push_tag(
        &self,
        repo_id: &str,
        remote_name: &str,
        name: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let body = PushTagBody {
            remote_name: remote_name.to_owned(),
            name: name.to_owned(),
        };
        let (_, Json(task)) = tags::handlers::push_repository_tag(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(body)),
        )
        .await?;
        Ok(task)
    }

    pub async fn delete_remote_tag(
        &self,
        repo_id: &str,
        remote_name: &str,
        name: &str,
        expected_remote_oid: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let body = DeleteRemoteTagBody {
            remote_name: remote_name.to_owned(),
            name: name.to_owned(),
            expected_remote_oid: expected_remote_oid.to_owned(),
        };
        let (_, Json(task)) = tags::handlers::delete_remote_tag(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(body)),
        )
        .await?;
        Ok(task)
    }

    pub async fn rollback_rebase_backup(
        &self,
        repo_id: &str,
        expected_head_oid: &str,
        backup_reference: &str,
        backup_oid: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let req = RebaseRollbackRequest {
            expected_head_oid: expected_head_oid.to_owned(),
            backup_reference: backup_reference.to_owned(),
            backup_oid: backup_oid.to_owned(),
            confirm_rollback: true,
        };
        let (_, Json(task)) = workflows::handlers::rollback_repository_rebase(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }

    pub async fn restore_reset_backup(
        &self,
        repo_id: &str,
        expected_head_oid: &str,
        backup_reference: &str,
        backup_oid: &str,
    ) -> Result<TaskSnapshot, EngineError> {
        self.require_main_write()?;
        let req = ResetRestoreRequest {
            expected_head_oid: expected_head_oid.to_owned(),
            backup_reference: backup_reference.to_owned(),
            backup_oid: backup_oid.to_owned(),
            confirm_restore: true,
        };
        let (_, Json(task)) = workflows::handlers::restore_repository_reset(
            State(self.engine.state.clone()),
            Path(repo_id.to_owned()),
            Ok(Json(req)),
        )
        .await?;
        Ok(task)
    }
}
