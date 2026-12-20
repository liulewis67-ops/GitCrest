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
    CoreEngine, CoreEngineConfig, EngineError, FirstRepoSnapshot, ScopedCoreHandle,
    WindowCapability,
};
pub use events::envelope::EventEnvelope;
pub use features::{
    branches::{BranchError, BranchKind, BranchRef, BranchSnapshot},
    commits::{
        CommitDiffSelection, CommitError, CommitFileIntent, CommitFileSource, CommitRequest,
        CommitSelection, CommitSelectionMode, SelectionCommitIntent,
    },
    history::{
        CommitDetail, CommitFileStat, CommitPage, CommitPatch, CommitStats, CommitSummary,
        HistoryError, HistoryFilters, RefSnapshot, RepositoryRef,
    },
    repositories::Repository,
    staging::{StagingAction, StagingRequest},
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
