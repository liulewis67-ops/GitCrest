mod api;
mod bootstrap;
mod config;
mod credentials;
pub mod engine;
mod features;
pub mod layout;

mod domain;
mod events;
mod execution;
mod git;
mod lifecycle;
mod ports;
mod refresh;
mod state;
mod storage;

pub use domain::{
    diff::{
        DiffContentStatus, DiffContext, DiffDocument, DiffHunk, DiffRow, DiffRowKind, DiffRowSide,
        DiffScope, DiffSelection,
    },
    error::{ConflictError, DiffError, RepositoryError, WorkflowError},
    git_result::GitFailureCode,
    status::{ChangeCategory, ChangeKind, StatusFile, StatusSnapshot},
    task::{TaskErrorCategory, TaskSnapshot, TaskStatus},
    workflow::WorkflowOperation,
};
pub use engine::{
    AccountSummaryInfo, AiProviderInputData, AiProviderSummary, AiProviderTestSummary,
    AiSettingsSummary, BranchSwitchPreflightSummary, CommitMessageSuggestion,
    ConflictSuggestionResult, CoreEngine, CoreEngineConfig, CredentialStatusSummary,
    DeviceFlowSummary, DurableOperationSummary, EngineError, FirstRepoSnapshot, IdentitySummary,
    ImageDiffPair, PipelineCommandSummary, PipelineImportSummary, PipelineRuleSummary,
    PipelineRunSummary, PipelineStepSummary, PipelineTargetSummary, PullPreflightSummary,
    PushCommitSummary, PushPreflightSummary, RebaseCommitSummary, RebasePreviewSummary,
    RebaseTodoEntry, RemoteBranchDeletePreviewSummary, RemoteInfo, RemoteListSummary,
    ResetPreviewSummary, ScopedCoreHandle, ShelfApplyPreviewSummary, ShelfDetailSummary,
    ShelfSummary, SigningSummary, SigningTestSummary, StashImportSummary, StashPreviewSummary,
    StashSummary, WindowCapability, WorkflowAdoptionSummary, WorkflowParentSummary,
    WorkflowPreflightSummary, WorkflowRecoverySummary,
};
pub use events::envelope::EventEnvelope;
pub use features::{
    branches::{dto::WorktreeInfo, BranchError, BranchKind, BranchRef, BranchSnapshot},
    commits::{
        CommitDiffSelection, CommitError, CommitFileIntent, CommitFileSource, CommitRequest,
        CommitSelection, CommitSelectionMode, SelectionCommitIntent,
    },
    compare::dto::{CompareCommit, CompareFile, CompareList, CompareMode, CompareResult},
    history::{
        BlameDocument, BlameLine, CommitDetail, CommitFileStat, CommitPage, CommitPatch,
        CommitStats, CommitSummary, HistoryError, HistoryFilters, RefSnapshot, RepositoryRef,
    },
    ignore::dto::{IgnoreMode, IgnoreRule, IgnoreTarget},
    reflog::dto::{BackupRef, ReflogEntry, ReflogPage},
    repositories::Repository,
    staging::{StagingAction, StagingRequest},
    submodules::dto::{SubmoduleEntry, SubmoduleList, SubmoduleState},
    tags::dto::{CreatedTag, RemoteTagPreview, TagEntry, TagPage},
    workflows::conflicts::ConflictFile,
};

pub(crate) use events::publisher::EventBus;
use execution::TaskFailure;
use state::AppState;

#[cfg(test)]
use axum::{http::StatusCode, response::IntoResponse};
#[cfg(test)]
async fn write_probe() -> impl IntoResponse {
    StatusCode::NO_CONTENT
}

/// Fast synchronous `GIT_ASKPASS` entrypoint for single-binary desktop hosts.
pub fn run_askpass_cli() -> i32 {
    bootstrap::run_askpass_cli()
}

pub async fn run() -> i32 {
    bootstrap::run().await
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
