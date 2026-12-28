use gitcrest_core::{
    AccountSummaryInfo, AiProviderTestSummary, AiSettingsSummary, BranchSwitchPreflightSummary,
    ConflictSuggestionResult, CredentialStatusSummary, DeviceFlowSummary, DurableOperationSummary,
    IdentitySummary, PipelineImportSummary, PipelineRuleSummary, PipelineRunSummary,
    PullPreflightSummary, PushPreflightSummary, RebasePreviewSummary,
    RemoteBranchDeletePreviewSummary, RemoteListSummary, RemoteTagPreview, ResetPreviewSummary,
    ShelfApplyPreviewSummary, ShelfDetailSummary, ShelfSummary, SigningSummary, SigningTestSummary,
    StashImportSummary, StashPreviewSummary, StashSummary, WorkflowAdoptionSummary,
    WorkflowPreflightSummary, WorkflowRecoverySummary,
};
use nsh_core::prelude::JsObject;

use crate::bridge::TaskDto;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct WorkflowParentDto {
    pub mainline: u32,
    pub oid: String,
    pub subject: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct WorkflowPreflightDto {
    pub repo_id: String,
    pub action: String,
    pub head_oid: String,
    pub head_identity_kind: String,
    pub head_identity_ref: String,
    pub current_branch: String,
    pub target_oid: String,
    pub target_subject: String,
    pub target_parents: Vec<WorkflowParentDto>,
    pub requires_mainline: bool,
    pub operation_in_progress: String,
    pub is_clean: bool,
    pub dirty_paths: Vec<String>,
    pub omitted_dirty_path_count: u32,
    pub conflicted_paths: Vec<String>,
    pub can_start: bool,
    pub merge_kind: String,
    pub incoming_commit_count: u32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct WorkflowAdoptionDto {
    pub adopted: bool,
    pub task_id: String,
    pub operation: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct WorkflowRecoveryDto {
    pub repo_id: String,
    pub task_id: String,
    pub operation: String,
    pub head_oid: String,
    pub dirty_paths: Vec<String>,
    pub conflicted_paths: Vec<String>,
    pub omitted_conflicted_path_count: u32,
    pub can_continue: bool,
    pub can_skip: bool,
    pub can_abort: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ConflictSuggestionDto {
    pub provider: String,
    pub model: String,
    pub response: String,
    pub used_fallback: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ConflictActionStateDto {
    pub session_id: String,
    pub remaining_blocks: u32,
    pub dirty: bool,
    pub eol_summary: String,
    pub revision: u32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RebaseCommitDto {
    pub oid: String,
    pub subject: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RebasePreviewDto {
    pub repo_id: String,
    pub head_oid: String,
    pub onto_oid: String,
    pub current_branch: String,
    pub commits: Vec<RebaseCommitDto>,
    pub omitted_commit_count: u32,
    pub published_commit_oids: Vec<String>,
    pub dirty_paths: Vec<String>,
    pub operation_in_progress: String,
    pub preview_revision: String,
    pub can_start: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ResetPreviewDto {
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
    pub operation_in_progress: String,
    pub preview_revision: String,
    pub can_start: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DurableOperationDto {
    pub operation_id: String,
    pub repo_id: String,
    pub command_label: String,
    pub phase: String,
    pub status: String,
    pub wait_reason: String,
    pub failure_code: String,
    pub retained_backup_count: u32,
    pub version: f64,
    pub allowed_actions: Vec<String>,
    pub updated_at_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PullPreflightDto {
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

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PushCommitDto {
    pub oid: String,
    pub subject: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PushPreflightDto {
    pub repo_id: String,
    pub local_branch: String,
    pub remote_name: String,
    pub remote_branch: String,
    pub local_oid: String,
    pub expected_remote_oid: String,
    pub set_upstream: bool,
    pub ahead: u32,
    pub behind: u32,
    pub commits_to_push: Vec<PushCommitDto>,
    pub overwritten_commit_count: u32,
    pub changed_paths: Vec<String>,
    pub changed_path_count: u32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RemoteItemDto {
    pub name: String,
    pub fetch_url: String,
    pub push_url: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RemoteListDto {
    pub repo_id: String,
    pub default_remote: String,
    pub remotes: Vec<RemoteItemDto>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ShelfItemDto {
    pub shelf_id: String,
    pub repo_id: String,
    pub name: String,
    pub description: String,
    pub paths: Vec<String>,
    pub scope: String,
    pub head_oid: String,
    pub created_at_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ShelfApplyPreviewDto {
    pub shelf_id: String,
    pub expected_head_oid: String,
    pub preview_revision: String,
    pub can_apply_cleanly: bool,
    pub can_apply_with_conflicts: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ShelfDetailDto {
    pub shelf_id: String,
    pub name: String,
    pub description: String,
    pub paths: Vec<String>,
    pub patch: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct StashItemDto {
    pub index: u32,
    pub oid: String,
    pub base_oid: String,
    pub branch: String,
    pub message: String,
    pub created_at_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct StashPreviewDto {
    pub oid: String,
    pub index: u32,
    pub head_oid: String,
    pub base_oid: String,
    pub paths: Vec<String>,
    pub omitted_path_count: u32,
    pub can_apply: bool,
    pub overlapping_dirty_paths: Vec<String>,
    pub operation_in_progress: bool,
    pub patch: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct StashImportDto {
    pub repo_id: String,
    pub shelf_id: String,
    pub name: String,
    pub path_count: u32,
    pub dropped: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PipelineImportDto {
    pub imported: Vec<PipelineRuleDto>,
    pub rules: Vec<PipelineRuleDto>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PipelineTargetDto {
    pub branch: String,
    pub remote: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PipelineCommandDto {
    pub program: String,
    pub args: Vec<String>,
    pub timeout_seconds: u32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PipelineRuleDto {
    pub rule_id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger_kind: String,
    pub branch_pattern: String,
    pub targets: Vec<PipelineTargetDto>,
    pub commands: Vec<PipelineCommandDto>,
    pub merge_mode: String,
    pub commit_message_template: String,
    pub push_after_merge: bool,
    pub on_conflict: String,
    pub after_conflict_resolved: String,
    pub confirmation: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PipelineStepDto {
    pub position: u32,
    pub target_branch: String,
    pub remote: String,
    pub state: String,
    pub merge_oid: String,
    pub repo_context: String,
    pub message: String,
    pub workspace_failed: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PipelineRunDto {
    pub run_id: String,
    pub repo_id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub source_branch: String,
    pub source_oid: String,
    pub execution_mode: String,
    pub status: String,
    pub created_at_ms: f64,
    pub updated_at_ms: f64,
    pub steps: Vec<PipelineStepDto>,
    pub recovery: String,
    pub shelf_pending: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct IdentityDto {
    pub name: String,
    pub email: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SigningDto {
    pub enabled: bool,
    pub format: String,
    pub signing_key: String,
    pub program: String,
    pub configured: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SigningTestDto {
    pub ok: bool,
    pub format: String,
    pub message: String,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct AccountItemDto {
    pub account_id: String,
    pub provider: String,
    pub host: String,
    pub login: String,
    pub display_name: String,
    pub auth_kind: String,
    pub state: String,
    pub selected: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CredentialStatusDto {
    pub host: String,
    pub username: String,
    pub is_configured: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct AiProviderDto {
    pub id: String,
    pub name: String,
    pub api_format: String,
    pub base_url: String,
    pub model: String,
    pub max_output_tokens: u32,
    pub has_api_key: bool,
    pub is_local: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct AiSettingsDto {
    pub active_provider_id: String,
    pub providers: Vec<AiProviderDto>,
    pub config_path: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct OperationActionResultDto {
    pub submitted: bool,
    pub task_id: String,
    pub status: String,
}

pub fn workflow_preflight_to_dto(s: WorkflowPreflightSummary) -> WorkflowPreflightDto {
    WorkflowPreflightDto {
        repo_id: s.repo_id,
        action: s.action,
        head_oid: s.head_oid.unwrap_or_default(),
        head_identity_kind: s.head_identity_kind,
        head_identity_ref: s.head_identity_ref,
        current_branch: s.current_branch.unwrap_or_default(),
        target_oid: s.target_oid,
        target_subject: s.target_subject,
        target_parents: s
            .target_parents
            .into_iter()
            .map(|p| WorkflowParentDto {
                mainline: p.mainline,
                oid: p.oid,
                subject: p.subject,
            })
            .collect(),
        requires_mainline: s.requires_mainline,
        operation_in_progress: s.operation_in_progress.unwrap_or_default(),
        is_clean: s.is_clean,
        dirty_paths: s.dirty_paths,
        omitted_dirty_path_count: s.omitted_dirty_path_count,
        conflicted_paths: s.conflicted_paths,
        can_start: s.can_start,
        merge_kind: s.merge_kind.unwrap_or_default(),
        incoming_commit_count: s.incoming_commit_count,
    }
}

pub fn workflow_adoption_to_dto(s: WorkflowAdoptionSummary) -> WorkflowAdoptionDto {
    WorkflowAdoptionDto {
        adopted: s.adopted,
        task_id: s
            .task
            .as_ref()
            .map(|t| t.task_id.clone())
            .unwrap_or_default(),
        operation: s
            .task
            .as_ref()
            .map(|t| t.operation.clone())
            .unwrap_or_default(),
    }
}

pub fn workflow_recovery_to_dto(s: WorkflowRecoverySummary) -> WorkflowRecoveryDto {
    WorkflowRecoveryDto {
        repo_id: s.repo_id,
        task_id: s.task_id,
        operation: s.operation,
        head_oid: s.head_oid.unwrap_or_default(),
        dirty_paths: s.dirty_paths,
        conflicted_paths: s.conflicted_paths,
        omitted_conflicted_path_count: s.omitted_conflicted_path_count,
        can_continue: s.can_continue,
        can_skip: s.can_skip,
        can_abort: s.can_abort,
    }
}

pub fn conflict_suggestion_to_dto(s: ConflictSuggestionResult) -> ConflictSuggestionDto {
    ConflictSuggestionDto {
        provider: s.provider,
        model: s.model,
        response: s.response,
        used_fallback: s.used_fallback,
    }
}

pub fn rebase_preview_to_dto(s: RebasePreviewSummary) -> RebasePreviewDto {
    RebasePreviewDto {
        repo_id: s.repo_id,
        head_oid: s.head_oid.unwrap_or_default(),
        onto_oid: s.onto_oid,
        current_branch: s.current_branch.unwrap_or_default(),
        commits: s
            .commits
            .into_iter()
            .map(|c| RebaseCommitDto {
                oid: c.oid,
                subject: c.subject,
            })
            .collect(),
        omitted_commit_count: s.omitted_commit_count,
        published_commit_oids: s.published_commit_oids,
        dirty_paths: s.dirty_paths,
        operation_in_progress: s.operation_in_progress.unwrap_or_default(),
        preview_revision: s.preview_revision,
        can_start: s.can_start,
    }
}

pub fn reset_preview_to_dto(s: ResetPreviewSummary) -> ResetPreviewDto {
    ResetPreviewDto {
        repo_id: s.repo_id,
        expected_head_oid: s.expected_head_oid,
        target_oid: s.target_oid,
        current_branch: s.current_branch,
        mode: s.mode,
        commits_removed: s.commits_removed,
        commits_added: s.commits_added,
        affected_paths: s.affected_paths,
        omitted_path_count: s.omitted_path_count,
        dirty_paths: s.dirty_paths,
        operation_in_progress: s.operation_in_progress.unwrap_or_default(),
        preview_revision: s.preview_revision,
        can_start: s.can_start,
    }
}

pub fn durable_operation_to_dto(s: DurableOperationSummary) -> DurableOperationDto {
    DurableOperationDto {
        operation_id: s.operation_id,
        repo_id: s.repo_id,
        command_label: s.command_label,
        phase: s.phase,
        status: s.status,
        wait_reason: s.wait_reason.unwrap_or_default(),
        failure_code: s.failure_code.unwrap_or_default(),
        retained_backup_count: s.retained_backup_count,
        version: s.version as f64,
        allowed_actions: s.allowed_actions,
        updated_at_ms: s.updated_at_ms as f64,
    }
}

pub fn pull_preflight_to_dto(s: PullPreflightSummary) -> PullPreflightDto {
    PullPreflightDto {
        repo_id: s.repo_id,
        local_branch: s.local_branch,
        remote_name: s.remote_name,
        remote_branch: s.remote_branch,
        local_oid: s.local_oid,
        tracking_oid: s.tracking_oid,
        ahead: s.ahead,
        behind: s.behind,
        is_clean: s.is_clean,
        merge_requires_preservation: s.merge_requires_preservation,
        dirty_paths: s.dirty_paths,
        omitted_dirty_path_count: s.omitted_dirty_path_count,
        has_conflicts: s.has_conflicts,
        operation_in_progress: s.operation_in_progress,
        can_pull_merge: s.can_pull_merge,
        can_pull_rebase: s.can_pull_rebase,
    }
}

pub fn push_preflight_to_dto(s: PushPreflightSummary) -> PushPreflightDto {
    PushPreflightDto {
        repo_id: s.repo_id,
        local_branch: s.local_branch,
        remote_name: s.remote_name,
        remote_branch: s.remote_branch,
        local_oid: s.local_oid,
        expected_remote_oid: s.expected_remote_oid,
        set_upstream: s.set_upstream,
        ahead: s.ahead,
        behind: s.behind,
        commits_to_push: s
            .commits_to_push
            .into_iter()
            .map(|c| PushCommitDto {
                oid: c.oid,
                subject: c.subject,
            })
            .collect(),
        overwritten_commit_count: s.overwritten_commit_count,
        changed_paths: s.changed_paths,
        changed_path_count: s.changed_path_count,
    }
}

pub fn remote_list_to_dto(s: RemoteListSummary) -> RemoteListDto {
    RemoteListDto {
        repo_id: s.repo_id,
        default_remote: s.default_remote.unwrap_or_default(),
        remotes: s
            .remotes
            .into_iter()
            .map(|r| RemoteItemDto {
                name: r.name,
                fetch_url: r.fetch_urls.into_iter().next().unwrap_or_default(),
                push_url: r.push_urls.into_iter().next().unwrap_or_default(),
                is_default: r.is_default,
            })
            .collect(),
    }
}

pub fn shelf_to_dto(s: ShelfSummary) -> ShelfItemDto {
    ShelfItemDto {
        shelf_id: s.shelf_id,
        repo_id: s.repo_id,
        name: s.name,
        description: s.description,
        paths: s.paths,
        scope: s.scope.unwrap_or_default(),
        head_oid: s.head_oid.unwrap_or_default(),
        created_at_ms: s.created_at_ms as f64,
    }
}

pub fn shelf_apply_preview_to_dto(p: ShelfApplyPreviewSummary) -> ShelfApplyPreviewDto {
    ShelfApplyPreviewDto {
        shelf_id: p.shelf_id,
        expected_head_oid: p.expected_head_oid.unwrap_or_default(),
        preview_revision: p.preview_revision,
        can_apply_cleanly: p.can_apply_cleanly,
        can_apply_with_conflicts: p.can_apply_with_conflicts,
    }
}

pub fn shelf_detail_to_dto(d: ShelfDetailSummary) -> ShelfDetailDto {
    ShelfDetailDto {
        shelf_id: d.shelf_id,
        name: d.name,
        description: d.description,
        paths: d.paths,
        patch: d.patch,
    }
}

pub fn stash_to_dto(s: StashSummary) -> StashItemDto {
    StashItemDto {
        index: s.index as u32,
        oid: s.oid,
        base_oid: s.base_oid.unwrap_or_default(),
        branch: s.branch.unwrap_or_default(),
        message: s.message,
        created_at_ms: s.created_at_ms as f64,
    }
}

pub fn stash_preview_to_dto(p: StashPreviewSummary) -> StashPreviewDto {
    StashPreviewDto {
        oid: p.oid,
        index: p.index as u32,
        head_oid: p.head_oid.unwrap_or_default(),
        base_oid: p.base_oid.unwrap_or_default(),
        paths: p.paths,
        omitted_path_count: p.omitted_path_count as u32,
        can_apply: p.can_apply,
        overlapping_dirty_paths: p.overlapping_dirty_paths,
        operation_in_progress: p.operation_in_progress,
        patch: p.patch,
    }
}

pub fn stash_import_to_dto(s: StashImportSummary) -> StashImportDto {
    StashImportDto {
        repo_id: s.repo_id,
        shelf_id: s.shelf_id,
        name: s.name,
        path_count: s.path_count as u32,
        dropped: s.dropped,
    }
}

pub fn pipeline_import_to_dto(s: PipelineImportSummary) -> PipelineImportDto {
    PipelineImportDto {
        imported: s.imported.into_iter().map(pipeline_rule_to_dto).collect(),
        rules: s.rules.into_iter().map(pipeline_rule_to_dto).collect(),
    }
}

pub fn pipeline_rule_to_dto(r: PipelineRuleSummary) -> PipelineRuleDto {
    PipelineRuleDto {
        rule_id: r.rule_id,
        name: r.name,
        enabled: r.enabled,
        trigger_kind: r.trigger_kind,
        branch_pattern: r.branch_pattern,
        targets: r
            .targets
            .into_iter()
            .map(|t| PipelineTargetDto {
                branch: t.branch,
                remote: t.remote,
            })
            .collect(),
        commands: r
            .commands
            .into_iter()
            .map(|c| PipelineCommandDto {
                program: c.program,
                args: c.args,
                timeout_seconds: c.timeout_seconds as u32,
            })
            .collect(),
        merge_mode: r.merge_mode,
        commit_message_template: r.commit_message_template,
        push_after_merge: r.push_after_merge,
        on_conflict: r.on_conflict,
        after_conflict_resolved: r.after_conflict_resolved,
        confirmation: r.confirmation,
    }
}

pub fn pipeline_run_to_dto(r: PipelineRunSummary) -> PipelineRunDto {
    PipelineRunDto {
        run_id: r.run_id,
        repo_id: r.repo_id,
        rule_id: r.rule_id,
        rule_name: r.rule_name,
        source_branch: r.source_branch,
        source_oid: r.source_oid,
        execution_mode: r.execution_mode,
        status: r.status,
        created_at_ms: r.created_at_ms as f64,
        updated_at_ms: r.updated_at_ms as f64,
        steps: r
            .steps
            .into_iter()
            .map(|s| PipelineStepDto {
                position: s.position,
                target_branch: s.target_branch,
                remote: s.remote,
                state: s.state,
                merge_oid: s.merge_oid.unwrap_or_default(),
                repo_context: s.repo_context.unwrap_or_default(),
                message: s.message.unwrap_or_default(),
                workspace_failed: s.workspace_failed,
            })
            .collect(),
        recovery: r.recovery.unwrap_or_default(),
        shelf_pending: r.shelf_pending,
    }
}

pub fn identity_to_dto(s: IdentitySummary) -> IdentityDto {
    IdentityDto {
        name: s.name.unwrap_or_default(),
        email: s.email.unwrap_or_default(),
    }
}

pub fn signing_to_dto(s: SigningSummary) -> SigningDto {
    SigningDto {
        enabled: s.enabled,
        format: s.format,
        signing_key: s.signing_key.unwrap_or_default(),
        program: s.program.unwrap_or_default(),
        configured: s.configured,
    }
}

pub fn signing_test_to_dto(s: SigningTestSummary) -> SigningTestDto {
    SigningTestDto {
        ok: s.ok,
        format: s.format,
        message: s.message,
        detail: s.detail.unwrap_or_default(),
    }
}

pub fn account_to_dto(a: AccountSummaryInfo) -> AccountItemDto {
    AccountItemDto {
        account_id: a.account_id,
        provider: a.provider,
        host: a.host,
        login: a.login,
        display_name: a.display_name.unwrap_or_default(),
        auth_kind: a.auth_kind,
        state: a.state,
        selected: a.selected,
    }
}

pub fn credential_to_dto(c: CredentialStatusSummary) -> CredentialStatusDto {
    CredentialStatusDto {
        host: c.host,
        username: c.username.unwrap_or_default(),
        is_configured: c.is_configured,
    }
}

pub fn ai_settings_to_dto(s: AiSettingsSummary) -> AiSettingsDto {
    AiSettingsDto {
        active_provider_id: s.active_provider_id.unwrap_or_default(),
        providers: s
            .providers
            .into_iter()
            .map(|p| AiProviderDto {
                id: p.id,
                name: p.name,
                api_format: p.api_format,
                base_url: p.base_url,
                model: p.model,
                max_output_tokens: p.max_output_tokens.unwrap_or(0),
                has_api_key: p.has_api_key,
                is_local: p.is_local,
            })
            .collect(),
        config_path: s.config_path.unwrap_or_default(),
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DeviceFlowDto {
    pub flow_id: String,
    pub provider: String,
    pub host: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: String,
    pub expires_at_ms: f64,
    pub status: String,
    pub account_id: String,
    pub account_login: String,
    pub error_message: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct AiProviderTestDto {
    pub model: String,
    pub response: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct BranchSwitchPreflightDto {
    pub repo_id: String,
    pub current: String,
    pub target: String,
    pub local_branch: String,
    pub creates_local_branch: bool,
    pub detached: bool,
    pub is_clean: bool,
    pub dirty_files: Vec<String>,
    pub potentially_overwritten_paths: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RemoteBranchDeletePreviewDto {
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

pub fn device_flow_to_dto(s: DeviceFlowSummary) -> DeviceFlowDto {
    DeviceFlowDto {
        flow_id: s.flow_id,
        provider: s.provider,
        host: s.host,
        user_code: s.user_code,
        verification_uri: s.verification_uri,
        verification_uri_complete: s.verification_uri_complete.unwrap_or_default(),
        expires_at_ms: s.expires_at_ms as f64,
        status: s.status,
        account_id: s.account_id.unwrap_or_default(),
        account_login: s.account_login.unwrap_or_default(),
        error_message: s.error_message.unwrap_or_default(),
    }
}

pub fn ai_provider_test_to_dto(s: AiProviderTestSummary) -> AiProviderTestDto {
    AiProviderTestDto {
        model: s.model,
        response: s.response,
    }
}

pub fn branch_switch_preflight_to_dto(s: BranchSwitchPreflightSummary) -> BranchSwitchPreflightDto {
    BranchSwitchPreflightDto {
        repo_id: s.repo_id,
        current: s.current.unwrap_or_default(),
        target: s.target,
        local_branch: s.local_branch,
        creates_local_branch: s.creates_local_branch,
        detached: s.detached,
        is_clean: s.is_clean,
        dirty_files: s.dirty_files,
        potentially_overwritten_paths: s.potentially_overwritten_paths,
    }
}

pub fn remote_branch_delete_preview_to_dto(
    s: RemoteBranchDeletePreviewSummary,
) -> RemoteBranchDeletePreviewDto {
    RemoteBranchDeletePreviewDto {
        repo_id: s.repo_id,
        remote_name: s.remote_name,
        remote_branch: s.remote_branch,
        target_ref: s.target_ref,
        expected_remote_oid: s.expected_remote_oid,
        commits_only_on_remote: s.commits_only_on_remote,
        affected_paths: s.affected_paths,
        omitted_path_count: s.omitted_path_count,
        preview_revision: s.preview_revision,
        can_delete: s.can_delete,
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RemoteTagPreviewDto {
    pub repo_id: String,
    pub remote_name: String,
    pub name: String,
    pub remote_oid: String,
    pub local_oid: String,
    pub same_as_local: bool,
}

pub fn remote_tag_preview_to_dto(p: RemoteTagPreview) -> RemoteTagPreviewDto {
    RemoteTagPreviewDto {
        repo_id: p.repo_id,
        remote_name: p.remote_name,
        name: p.name,
        remote_oid: p.remote_oid.unwrap_or_default(),
        local_oid: p.local_oid.unwrap_or_default(),
        same_as_local: p.same_as_local,
    }
}

pub fn opt_task_to_action_result(task: Option<TaskDto>) -> OperationActionResultDto {
    match task {
        Some(t) => OperationActionResultDto {
            submitted: true,
            task_id: t.task_id,
            status: t.status,
        },
        None => OperationActionResultDto {
            submitted: true,
            task_id: String::new(),
            status: "completed".to_owned(),
        },
    }
}
