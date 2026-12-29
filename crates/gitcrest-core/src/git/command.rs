use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::ExitStatus,
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::watch,
    task::JoinHandle,
    time::Instant,
};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

use super::diagnostics::{CommandKind, OutputDiagnostics};
use crate::credentials::{AccountSelections, ASKPASS_ACCOUNTS_ENV};
use crate::domain::git_result::{GitCommandFailure, GitFailureCode};
use crate::execution::{TaskContext, TaskFailure};
use crate::{
    domain::{
        branch::BranchCommand,
        error::WorkflowError,
        remote::{
            PushTags, RemoteBranchDeleteCommand, RemoteCommand, RemotePullCommand,
            RemotePullStrategy, RemotePushCommand,
        },
        staging::StagingOperation,
        workflow::{
            WorkflowBackupNamespace, WorkflowBackupReference, WorkflowRebaseCommitList,
            WorkflowRemoteBranchComparison, WorkflowResetComparison, WorkflowState,
        },
    },
    ports::git::GitReadPort,
    ports::status::StatusReadPort,
    ports::{
        branches::BranchGitPort,
        diff::DiffGitPort,
        remotes::{
            RemoteCommandFuture, RemoteCommandPort, RemoteGitPort, RemotePreflightFuture,
            RemotePreflightReadPort, RemotePullRecoveryFuture, RemotePullRecoveryPort,
        },
    },
};

use super::{history, refs, status};

const GIT_EXECUTION_DEADLINE: Duration = Duration::from_secs(2 * 60 * 60);
const GIT_NETWORK_NO_PROGRESS_DEADLINE: Duration = Duration::from_secs(5 * 60);
const MAX_CAPTURED_STAGING_PATCH_BYTES: usize = 20 * 1024 * 1024;
static NEXT_TEMP_INDEX: AtomicU64 = AtomicU64::new(1);
static NEXT_TEMP_REBASE: AtomicU64 = AtomicU64::new(1);
mod local_first_merge;
mod read_policy;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GitOperation {
    Fetch,
    FetchPrune,
    FetchAll,
    FetchAllPrune,
}

impl GitOperation {
    fn arguments(self) -> &'static [&'static str] {
        match self {
            Self::Fetch => &["fetch", "--progress"],
            Self::FetchPrune => &["fetch", "--progress", "--prune"],
            Self::FetchAll => &["fetch", "--progress", "--all"],
            Self::FetchAllPrune => &["fetch", "--progress", "--all", "--prune"],
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Fetch => "Fetch",
            Self::FetchPrune => "Fetch and prune",
            Self::FetchAll => "Fetch all remotes",
            Self::FetchAllPrune => "Fetch all remotes and prune",
        }
    }
}

#[derive(Clone, Debug)]
pub struct GitCommandService {
    pub(super) git_program: String,
    account_selections: AccountSelections,
}

impl Default for GitCommandService {
    fn default() -> Self {
        Self {
            git_program: "git".into(),
            account_selections: AccountSelections::default(),
        }
    }
}

impl DiffGitPort for GitCommandService {
    async fn read_checkout_patch(
        &self,
        repository_path: &Path,
        relative_path: &str,
        scope: crate::domain::diff::DiffScope,
        untracked: bool,
    ) -> Result<Vec<u8>, crate::domain::error::DiffError> {
        super::diff::read_checkout_patch(repository_path, relative_path, scope, untracked).await
    }

    async fn read_file_patch(
        &self,
        repository_path: &Path,
        relative_path: &str,
        scope: crate::domain::diff::DiffScope,
        untracked: bool,
        context: crate::domain::diff::DiffContext,
    ) -> Result<Vec<u8>, crate::domain::error::DiffError> {
        super::diff::read_file_patch(repository_path, relative_path, scope, untracked, context)
            .await
    }

    async fn read_commit_file_patch(
        &self,
        repository_path: &Path,
        oid: &str,
        parent_oid: Option<&str>,
        relative_path: &str,
        context: crate::domain::diff::DiffContext,
    ) -> Result<Vec<u8>, crate::domain::error::DiffError> {
        super::diff::read_commit_file_patch(
            repository_path,
            oid,
            parent_oid,
            relative_path,
            context,
        )
        .await
    }

    async fn read_worktree_range_patch(
        &self,
        repository_path: &Path,
        from_oid: &str,
        relative_path: &str,
        context: crate::domain::diff::DiffContext,
    ) -> Result<Vec<u8>, crate::domain::error::DiffError> {
        super::diff::read_worktree_range_patch(repository_path, from_oid, relative_path, context)
            .await
    }
}

impl StatusReadPort for GitCommandService {
    async fn read_status(
        &self,
        repo_id: String,
        repository_path: &Path,
        paths: &[String],
    ) -> Result<crate::domain::status::StatusSnapshot, std::io::Error> {
        super::status_snapshot::read_status(repo_id, repository_path, paths).await
    }

    async fn read_status_fast(
        &self,
        repo_id: String,
        repository_path: &Path,
        paths: &[String],
    ) -> Result<crate::domain::status::StatusSnapshot, std::io::Error> {
        super::status_snapshot::read_status_fast(repo_id, repository_path, paths).await
    }

    async fn read_ignored_status(
        &self,
        repo_id: String,
        repository_path: &Path,
    ) -> Result<crate::domain::status::StatusSnapshot, std::io::Error> {
        super::status_snapshot::read_ignored_status(repo_id, repository_path).await
    }
}

impl GitReadPort for GitCommandService {
    async fn resolve_commit_target(
        &self,
        repository_path: &Path,
        target: &str,
    ) -> Result<String, WorkflowError> {
        history::resolve_commit_target(&self.git_program, repository_path, target).await
    }

    async fn read_commit_subject(
        &self,
        repository_path: &Path,
        target_oid: &str,
    ) -> Result<String, WorkflowError> {
        history::read_commit_subject(&self.git_program, repository_path, target_oid).await
    }

    async fn read_head_oid(&self, repository_path: &Path) -> Result<Option<String>, WorkflowError> {
        history::read_head_oid(&self.git_program, repository_path).await
    }

    async fn read_current_branch(
        &self,
        repository_path: &Path,
    ) -> Result<Option<String>, WorkflowError> {
        history::read_current_branch(&self.git_program, repository_path).await
    }

    async fn read_head_ref(&self, repository_path: &Path) -> Result<Option<String>, WorkflowError> {
        history::read_head_ref(&self.git_program, repository_path).await
    }

    async fn read_commit_parents(
        &self,
        repository_path: &Path,
        target_oid: &str,
    ) -> Result<Vec<crate::domain::workflow::WorkflowParentCommit>, WorkflowError> {
        history::read_commit_parents(&self.git_program, repository_path, target_oid).await
    }

    async fn read_worktree_state(
        &self,
        repository_path: &Path,
    ) -> Result<WorkflowState, WorkflowError> {
        status::read_worktree_state(&self.git_program, repository_path).await
    }

    async fn read_merge_relation(
        &self,
        repository_path: &Path,
        head_oid: &str,
        target_oid: &str,
    ) -> Result<crate::domain::workflow::MergeRelation, WorkflowError> {
        use crate::domain::workflow::{MergeKind, MergeRelation};
        let is_ancestor = |ancestor: &str, descendant: &str| {
            let mut command = Command::new(&self.git_program);
            super::process::apply_git_process_defaults(&mut command);
            command
                .args(["merge-base", "--is-ancestor", ancestor, descendant])
                .current_dir(repository_path)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true);
            async move {
                match command.status().await {
                    Ok(status) if status.success() => Ok(true),
                    Ok(status) if status.code() == Some(1) => Ok(false),
                    _ => Err(WorkflowError::GitFailed),
                }
            }
        };
        let kind = if is_ancestor(target_oid, head_oid).await? {
            MergeKind::UpToDate
        } else if is_ancestor(head_oid, target_oid).await? {
            MergeKind::FastForward
        } else {
            MergeKind::MergeCommit
        };
        let range = format!("{head_oid}..{target_oid}");
        let count = capture_git_output(
            &self.git_program,
            repository_path,
            ["rev-list", "--count", range.as_str()],
            64,
        )
        .await
        .map_err(|_| WorkflowError::GitFailed)?;
        let incoming_commit_count = String::from_utf8_lossy(&count)
            .trim()
            .parse()
            .map_err(|_| WorkflowError::GitFailed)?;
        Ok(MergeRelation {
            kind,
            incoming_commit_count,
        })
    }

    async fn read_operation(
        &self,
        repository_path: &Path,
    ) -> Result<Option<crate::domain::workflow::WorkflowOperation>, WorkflowError> {
        status::read_operation(&self.git_program, repository_path).await
    }

    async fn list_backup_references(
        &self,
        repository_path: &Path,
        namespace: WorkflowBackupNamespace,
    ) -> Result<Vec<WorkflowBackupReference>, WorkflowError> {
        refs::list_backup_references(&self.git_program, repository_path, namespace).await
    }

    async fn compare_for_reset(
        &self,
        repository_path: &Path,
        head_oid: &str,
        target_oid: &str,
    ) -> Result<WorkflowResetComparison, WorkflowError> {
        history::compare_for_reset(&self.git_program, repository_path, head_oid, target_oid).await
    }

    async fn list_rebase_commits(
        &self,
        repository_path: &Path,
        onto_oid: &str,
        head_oid: &str,
    ) -> Result<WorkflowRebaseCommitList, WorkflowError> {
        history::list_rebase_commits(&self.git_program, repository_path, onto_oid, head_oid).await
    }

    async fn compare_remote_branch_delete(
        &self,
        repository_path: &Path,
        current_head_oid: Option<&str>,
        expected_remote_oid: &str,
    ) -> Result<WorkflowRemoteBranchComparison, WorkflowError> {
        refs::compare_remote_branch_delete(
            &self.git_program,
            repository_path,
            current_head_oid,
            expected_remote_oid,
        )
        .await
    }
}

impl GitCommandService {
    #[allow(dead_code)]
    pub fn with_program(git_program: impl Into<String>) -> Self {
        Self {
            git_program: git_program.into(),
            account_selections: AccountSelections::default(),
        }
    }

    /// Git network commands authenticate as the account selected for each host.
    pub fn with_account_selections(mut self, account_selections: AccountSelections) -> Self {
        self.account_selections = account_selections;
        self
    }

    /// The askpass environment for a Git command that talks to a remote, after renewing any
    /// selected account's OAuth token that is about to expire.
    pub(crate) async fn network_environment(
        &self,
    ) -> Result<Vec<(OsString, OsString)>, TaskFailure> {
        self.account_selections.refresh_expiring_tokens().await;
        askpass_environment(&self.account_selections)
    }

    pub async fn list_worktrees(
        &self,
        repository_path: &Path,
    ) -> Result<Vec<WorktreeEntry>, TaskFailure> {
        let output = match capture_git_output(
            &self.git_program,
            repository_path,
            ["worktree", "list", "--porcelain", "-z"],
            256 * 1024,
        )
        .await
        {
            Ok(bytes) => bytes,
            // Git < 2.36 does not support `worktree list -z`; fall back to newline-delimited porcelain.
            Err(_) => {
                capture_git_output(
                    &self.git_program,
                    repository_path,
                    ["worktree", "list", "--porcelain"],
                    256 * 1024,
                )
                .await?
            }
        };
        let text = String::from_utf8_lossy(&output);
        Ok(parse_worktree_list(&text))
    }

    /// True when the working tree at `path` has tracked changes or untracked files.
    /// Output too large to capture also counts as dirty.
    pub async fn worktree_is_dirty(&self, path: &Path) -> bool {
        capture_git_output(
            &self.git_program,
            path,
            ["status", "--porcelain", "--untracked-files=normal"],
            64 * 1024,
        )
        .await
        .map(|output| !output.iter().all(u8::is_ascii_whitespace))
        .unwrap_or(true)
    }

    /// Paths Git ignores and does not track; ignored folders are reported as one entry ending in a slash.
    pub async fn list_ignored_paths(
        &self,
        repository_path: &Path,
    ) -> Result<Vec<String>, TaskFailure> {
        let output = capture_git_output(
            &self.git_program,
            repository_path,
            [
                "ls-files",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--directory",
                "-z",
            ],
            1024 * 1024,
        )
        .await?;
        Ok(output
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
            .map(|path| String::from_utf8_lossy(path).into_owned())
            .collect())
    }

    /// Called only inside a journaled owner step. Keep the tree reachable even
    /// when a restored/conflicted index no longer references its old cache tree.
    pub async fn protect_operation_index_tree(
        &self,
        repository_path: &Path,
        reference: &str,
        tree: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        if !reference
            .strip_prefix("refs/gitcrest/operations/index-")
            .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            || !matches!(tree.len(), 40 | 64)
            || !tree.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(TaskFailure::diagnosed(
                crate::domain::git_result::GitFailureCode::PreconditionChanged,
                "The protected index reference is invalid.",
            ));
        }
        run_command(
            &self.git_program,
            vec![
                "update-ref".into(),
                "--no-deref".into(),
                reference.into(),
                tree.into(),
                "0".repeat(tree.len()).into(),
            ],
            Some("git update-ref --no-deref <operation index reference> <tree> <zero>".into()),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Protect pre-restore index",
            task,
        )
        .await?;
        let tree_reference = format!("{reference}^{{tree}}");
        let output = capture_git_output(
            &self.git_program,
            repository_path,
            ["rev-parse", "--verify", &tree_reference],
            128,
        )
        .await?;
        if std::str::from_utf8(&output).ok().map(str::trim) != Some(tree) {
            return Err(TaskFailure::diagnosed(
                crate::domain::git_result::GitFailureCode::OutcomeUnknown,
                "The protected index tree could not be read back.",
            ));
        }
        Ok(())
    }

    /// An unexecuted first Clean must not already own source protection refs.
    pub async fn verify_operation_source_unclaimed(
        &self,
        path: &Path,
        head: &str,
        index: &str,
    ) -> Result<(), TaskFailure> {
        self.verify_local_read_policy(path).await?;
        let changed = || {
            TaskFailure::diagnosed(
                GitFailureCode::PreconditionChanged,
                "An unexecuted cleanup already has source protection references.",
            )
        };
        for (reference, prefix) in [
            (head, "refs/gitcrest/operations/source-head-"),
            (index, "refs/gitcrest/operations/source-index-"),
        ] {
            if !reference
                .strip_prefix(prefix)
                .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err(changed());
            }
        }
        let output = capture_git_output(
            &self.git_program,
            path,
            [
                "for-each-ref",
                "--count=1",
                "--format=%(refname)",
                head,
                index,
            ],
            512,
        )
        .await?;
        if !output.is_empty() {
            return Err(changed());
        }
        Ok(())
    }

    /// A Planned capture has not created its deterministic root. Refuse an
    /// existing ref; neither treat it as a receipt nor replace it during takeover.
    pub async fn verify_operation_index_unclaimed(
        &self,
        path: &Path,
        reference: &str,
    ) -> Result<(), TaskFailure> {
        self.verify_local_read_policy(path).await?;
        let changed = || {
            TaskFailure::diagnosed(
                GitFailureCode::PreconditionChanged,
                "A planned index capture already has a protection reference.",
            )
        };
        if !reference
            .strip_prefix("refs/gitcrest/operations/index-")
            .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err(changed());
        }
        let output = capture_git_output(
            &self.git_program,
            path,
            [
                "for-each-ref",
                "--count=1",
                "--format=%(refname)",
                reference,
            ],
            512,
        )
        .await?;
        if !output.is_empty() {
            return Err(changed());
        }
        Ok(())
    }

    /// Verifies a pre-restore tree root without comparing the now-restored index
    /// to it. Reads only; a missing or changed root is never recreated here.
    pub async fn verify_operation_index_root(
        &self,
        path: &Path,
        reference: &str,
        tree: &str,
    ) -> Result<(), TaskFailure> {
        self.verify_local_read_policy(path).await?;
        let changed = || {
            TaskFailure::diagnosed(
                crate::domain::git_result::GitFailureCode::PreconditionChanged,
                "The pre-restore index protection no longer matches its recorded tree.",
            )
        };
        if !reference
            .strip_prefix("refs/gitcrest/operations/index-")
            .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            || !matches!(tree.len(), 40 | 64)
            || !tree.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(changed());
        }
        for _ in 0..2 {
            let actual = capture_git_output(
                &self.git_program,
                path,
                ["rev-parse", "--verify", reference],
                128,
            )
            .await?;
            if std::str::from_utf8(&actual).ok().map(str::trim) != Some(tree) {
                return Err(changed());
            }
            let kind =
                capture_git_output(&self.git_program, path, ["cat-file", "-t", tree], 128).await?;
            if std::str::from_utf8(&kind).ok().map(str::trim) != Some("tree") {
                return Err(changed());
            }
        }
        Ok(())
    }

    /// Reads an existing protected tree and compares it with the real index.
    /// Unlike write-tree, these commands do not create objects or refresh index.
    pub async fn verify_captured_index(
        &self,
        path: &Path,
        reference: &str,
    ) -> Result<String, TaskFailure> {
        self.verify_local_read_policy(path).await?;
        if !reference
            .strip_prefix("refs/gitcrest/operations/index-")
            .is_some_and(|hash| {
                hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        {
            return Err(TaskFailure::diagnosed(
                crate::domain::git_result::GitFailureCode::PreconditionChanged,
                "The captured index reference is invalid.",
            ));
        }
        let typed = format!("{reference}^{{tree}}");
        let output = capture_git_output(
            &self.git_program,
            path,
            ["rev-parse", "--verify", &typed],
            128,
        )
        .await?;
        let tree = std::str::from_utf8(&output)
            .ok()
            .map(str::trim)
            .filter(|oid| {
                matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit())
            })
            .ok_or_else(|| {
                TaskFailure::diagnosed(
                    crate::domain::git_result::GitFailureCode::OutcomeUnknown,
                    "The captured index tree is unavailable.",
                )
            })?
            .to_owned();
        capture_git_output(
            &self.git_program,
            path,
            [
                "--no-optional-locks",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--cached",
                "--exit-code",
                "--quiet",
                &tree,
                "--",
            ],
            128,
        )
        .await?;
        let repeated = capture_git_output(
            &self.git_program,
            path,
            ["rev-parse", "--verify", &typed],
            128,
        )
        .await?;
        if std::str::from_utf8(&repeated).ok().map(str::trim) != Some(tree.as_str()) {
            return Err(TaskFailure::diagnosed(
                crate::domain::git_result::GitFailureCode::PreconditionChanged,
                "The captured index reference changed during verification.",
            ));
        }
        Ok(tree)
    }

    /// Refresh cached stat data without staging file contents. Callers must
    /// journal the index mutation before invoking this owner-task command.
    pub(crate) async fn refresh_index_stat(
        &self,
        path: &Path,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        run_command(
            &self.git_program,
            vec!["update-index".into(), "--refresh".into()],
            Some("git update-index --refresh".into()),
            None,
            Vec::new(),
            Vec::new(),
            Some(path),
            "Refresh restore index stat",
            task,
        )
        .await
        .map(|_| ())
    }

    pub async fn read_index_tree(&self, repository_path: &Path) -> Result<String, TaskFailure> {
        let output =
            capture_git_output(&self.git_program, repository_path, ["write-tree"], 128).await?;
        let oid = String::from_utf8(output).map_err(|_| {
            TaskFailure::command_failed("Git returned an invalid index tree ID".into())
        })?;
        let oid = oid.trim();
        if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(TaskFailure::command_failed(
                "Git returned an invalid index tree ID".into(),
            ));
        }
        Ok(oid.to_ascii_lowercase())
    }

    pub async fn protect_source_objects(
        &self,
        path: &Path,
        roots: &crate::domain::operation::SourceObjectRoots,
        task: TaskContext,
        create: bool,
    ) -> Result<(), TaskFailure> {
        if !create {
            self.verify_local_read_policy(path).await?;
        }
        for (reference, oid, kind) in [
            (&roots.head_reference, &roots.head_oid, "commit"),
            (&roots.index_reference, &roots.index_tree_oid, "tree"),
        ] {
            let prefix = if kind == "commit" {
                "refs/gitcrest/operations/source-head-"
            } else {
                "refs/gitcrest/operations/source-index-"
            };
            if !reference
                .strip_prefix(prefix)
                .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
                || !matches!(oid.len(), 40 | 64)
                || !oid.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(TaskFailure::diagnosed(
                    crate::domain::git_result::GitFailureCode::PreconditionChanged,
                    "Invalid source object protection identity.",
                ));
            }
            if create {
                run_command(
                    &self.git_program,
                    vec![
                        "update-ref".into(),
                        "--no-deref".into(),
                        reference.into(),
                        oid.into(),
                        "0".repeat(oid.len()).into(),
                    ],
                    Some("git update-ref <source protection reference> <object> <zero>".into()),
                    None,
                    Vec::new(),
                    Vec::new(),
                    Some(path),
                    "Protect original Git objects",
                    task.clone(),
                )
                .await?;
            }
            let typed = format!("{reference}^{{{kind}}}");
            let output = capture_git_output(
                &self.git_program,
                path,
                ["rev-parse", "--verify", &typed],
                128,
            )
            .await?;
            if std::str::from_utf8(&output).ok().map(str::trim) != Some(oid.as_str()) {
                return Err(TaskFailure::diagnosed(
                    crate::domain::git_result::GitFailureCode::OutcomeUnknown,
                    "Source object protection could not be verified.",
                ));
            }
        }
        Ok(())
    }

    pub async fn diff_index_trees(
        &self,
        repository_path: &Path,
        before_tree: &str,
        after_tree: &str,
    ) -> Result<Vec<u8>, TaskFailure> {
        for oid in [before_tree, after_tree] {
            if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(TaskFailure::command_failed(
                    "Git returned an invalid index tree ID".into(),
                ));
            }
        }
        capture_git_output(
            &self.git_program,
            repository_path,
            [
                "diff",
                "--binary",
                "--no-ext-diff",
                "--no-renames",
                before_tree,
                after_tree,
            ],
            MAX_CAPTURED_STAGING_PATCH_BYTES,
        )
        .await
    }

    pub async fn diff_index_trees_for_paths(
        &self,
        repository_path: &Path,
        before_tree: &str,
        after_tree: &str,
        paths: &[String],
    ) -> Result<Vec<u8>, TaskFailure> {
        validate_tree_ids(&[before_tree, after_tree])?;
        let mut arguments = vec![
            "diff".into(),
            "--binary".into(),
            "--no-ext-diff".into(),
            "--no-renames".into(),
            before_tree.into(),
            after_tree.into(),
            "--".into(),
        ];
        arguments.extend(paths.iter().map(OsString::from));
        capture_git_output_args(
            &self.git_program,
            repository_path,
            arguments,
            MAX_CAPTURED_STAGING_PATCH_BYTES,
        )
        .await
    }

    pub async fn diff_tree_to_worktree_paths(
        &self,
        repository_path: &Path,
        before_tree: &str,
        paths: &[String],
    ) -> Result<Vec<u8>, TaskFailure> {
        validate_tree_ids(&[before_tree])?;
        let mut arguments = vec![
            "diff".into(),
            "--binary".into(),
            "--no-ext-diff".into(),
            "--no-renames".into(),
            before_tree.into(),
            "--".into(),
        ];
        arguments.extend(paths.iter().map(OsString::from));
        capture_git_output_args(
            &self.git_program,
            repository_path,
            arguments,
            MAX_CAPTURED_STAGING_PATCH_BYTES,
        )
        .await
    }

    pub async fn execute(
        &self,
        repository_path: &Path,
        operation: GitOperation,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let environment = self.network_environment().await?;
        run_command(
            &self.git_program,
            operation.arguments().iter().map(OsString::from).collect(),
            None,
            None,
            Vec::new(),
            environment,
            Some(repository_path),
            operation.label(),
            task,
        )
        .await
    }

    /// Fetches a Pull target and records its commit in the same ref transaction.
    pub async fn fetch_pull_target(
        &self,
        path: &Path,
        expected: &RemotePullCommand,
        evidence_ref: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let source = format!("refs/heads/{}", expected.remote_branch);
        let tracking = format!(
            "refs/remotes/{}/{}",
            expected.remote_name, expected.remote_branch
        );
        let arguments = [
            "fetch",
            "--progress",
            "--atomic",
            "--no-tags",
            "--no-prune",
            "--no-prune-tags",
            "--no-recurse-submodules",
            "--no-auto-maintenance",
            "--no-write-fetch-head",
            "--refmap=",
            "--",
            expected.remote_name.as_str(),
        ]
        .into_iter()
        .map(OsString::from)
        .chain([
            format!("+{source}:{tracking}").into(),
            format!("{source}:{evidence_ref}").into(),
        ])
        .collect();
        run_command(
            &self.git_program,
            arguments,
            Some("Fetch reviewed Pull branch".into()),
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(path),
            "Fetch Pull target",
            task,
        )
        .await
    }

    pub async fn read_pull_fetch_ref(
        &self,
        path: &Path,
        reference: &str,
    ) -> Result<Option<String>, TaskFailure> {
        self.verify_local_read_policy(path).await?;
        let output = capture_git_output(
            &self.git_program,
            path,
            [
                "for-each-ref",
                "--count=2",
                "--format=%(refname) %(objectname)",
                reference,
            ],
            512,
        )
        .await?;
        if output.is_empty() {
            return Ok(None);
        }
        let invalid = || {
            TaskFailure::diagnosed(
                GitFailureCode::OutcomeUnknown,
                "The Pull fetch reference cannot be verified.",
            )
        };
        let text = std::str::from_utf8(&output).map_err(|_| invalid())?;
        let (name, oid) = text.trim_end().split_once(' ').ok_or_else(invalid)?;
        if name != reference
            || !matches!(oid.len(), 40 | 64)
            || !oid.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(invalid());
        }
        let commit = self
            .resolve_commit_target(path, reference)
            .await
            .map_err(|_| invalid())?;
        if commit != oid {
            return Err(invalid());
        }
        Ok(Some(commit))
    }

    /// Fetches one branch of one remote, refreshing its remote-tracking ref.
    pub async fn fetch_remote_branch(
        &self,
        repository_path: &Path,
        remote_name: &str,
        remote_branch: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        run_command(
            &self.git_program,
            vec![
                "fetch".into(),
                "--progress".into(),
                "--".into(),
                remote_name.into(),
                remote_branch.into(),
            ],
            None,
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            "Fetch remote branch",
            task,
        )
        .await
    }

    /// Update a branch without changing the checkout; occupied linked worktrees are left alone.
    pub async fn fast_forward_upstream(
        &self,
        repository_path: &Path,
        name: &str,
        expected_oid: &str,
        remote: &str,
        remote_branch: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let current = GitReadPort::read_current_branch(self, repository_path)
            .await
            .map_err(|_| {
                TaskFailure::command_failed("Could not read the current branch.".into())
            })?;
        let oid = self
            .resolve_commit_target(repository_path, &format!("refs/heads/{name}"))
            .await
            .map_err(|_| {
                TaskFailure::command_failed("The selected branch no longer exists.".into())
            })?;
        if oid != expected_oid {
            return Err(TaskFailure::command_failed(
                "The branch changed after selection. Refresh and try again.".into(),
            ));
        }
        let arguments = if current.as_deref() == Some(name) {
            let state = self
                .read_worktree_state(repository_path)
                .await
                .map_err(|_| {
                    TaskFailure::command_failed("Could not inspect the working tree.".into())
                })?;
            if !state.dirty_paths.is_empty()
                || !state.conflicted_paths.is_empty()
                || state.operation.is_some()
            {
                return Err(TaskFailure::command_failed("Pull skipped: the current worktree has local changes or a Git operation in progress.".into()));
            }
            vec![
                "pull".into(),
                "--progress".into(),
                "--ff-only".into(),
                "--no-rebase".into(),
                "--no-autostash".into(),
                "--".into(),
                remote.into(),
                remote_branch.into(),
            ]
        } else {
            if self
                .list_worktrees(repository_path)
                .await?
                .iter()
                .any(|tree| tree.branch.as_deref() == Some(name))
            {
                return Err(TaskFailure::command_failed("Pull skipped: this branch is checked out in another worktree. Open that worktree to update it.".into()));
            }
            // No '+' means Git rejects non-fast-forward updates; fetch also refuses checked-out branches.
            vec![
                "fetch".into(),
                "--progress".into(),
                "--no-tags".into(),
                "--".into(),
                remote.into(),
                format!("refs/heads/{remote_branch}:refs/heads/{name}").into(),
            ]
        };
        run_command(
            &self.git_program,
            arguments,
            None,
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            "Fast-forward branch",
            task,
        )
        .await
    }

    pub async fn execute_pull(
        &self,
        repository_path: &Path,
        expected: &RemotePullCommand,
        strategy: RemotePullStrategy,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let strategy_flag = match strategy {
            RemotePullStrategy::Merge => "--no-rebase",
            RemotePullStrategy::Rebase => "--rebase",
        };
        let result = run_command(
            &self.git_program,
            vec![
                "-c".into(),
                "merge.autoStash=false".into(),
                "-c".into(),
                "rebase.autoStash=false".into(),
                "pull".into(),
                "--progress".into(),
                "--no-edit".into(),
                strategy_flag.into(),
                "--".into(),
                expected.remote_name.clone().into(),
                expected.remote_branch.clone().into(),
            ],
            Some(match strategy {
                RemotePullStrategy::Merge => {
                    format!("pull --no-rebase {}", expected.remote_name)
                }
                RemotePullStrategy::Rebase => {
                    format!("pull --rebase {}", expected.remote_name)
                }
            }),
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            match strategy {
                RemotePullStrategy::Merge => "Pull with merge",
                RemotePullStrategy::Rebase => "Pull with rebase",
            },
            task,
        )
        .await;
        if matches!(result, Err(TaskFailure::Cancelled)) {
            return result;
        }
        workflow_command_result(&self.git_program, repository_path, result).await
    }
    pub async fn fast_forward_pull(
        &self,
        repository_path: &Path,
        target_oid: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        run_command(
            &self.git_program,
            [
                "merge",
                "--ff-only",
                "--no-squash",
                "--commit",
                "--no-autostash",
                "--no-overwrite-ignore",
                "--",
                target_oid,
            ]
            .into_iter()
            .map(OsString::from)
            .collect(),
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Fast-forward to fetched Pull commit",
            task,
        )
        .await
    }

    pub async fn merge_fetched_pull(
        &self,
        path: &Path,
        target: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let result = run_command(
            &self.git_program,
            [
                "merge",
                "--no-edit",
                "--no-squash",
                "--commit",
                "--no-autostash",
                "--no-overwrite-ignore",
                "--",
                target,
            ]
            .into_iter()
            .map(OsString::from)
            .collect(),
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(path),
            "Merge fetched Pull commit",
            task,
        )
        .await;
        workflow_command_result(&self.git_program, path, result).await
    }

    /// Removes the operation-owned rollback reference only while it still
    /// points at the recorded original HEAD.
    pub async fn release_pull_source_ref(
        &self,
        path: &Path,
        source_ref: &str,
        source: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        run_command(
            &self.git_program,
            ["update-ref", "-d", source_ref, source]
                .into_iter()
                .map(OsString::from)
                .collect(),
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(path),
            "Release the Pull rebase rollback reference",
            task,
        )
        .await
        .map(|_| ())
    }

    pub async fn rebase_fetched_pull(
        &self,
        path: &Path,
        source: &str,
        branch: &str,
        target: &str,
        source_ref: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        run_command(
            &self.git_program,
            ["update-ref", source_ref, source, ""]
                .into_iter()
                .map(OsString::from)
                .collect(),
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(path),
            "Protect the original Pull rebase HEAD",
            task.clone(),
        )
        .await?;
        let state = self.read_worktree_state(path).await.map_err(|_| {
            TaskFailure::diagnosed(
                GitFailureCode::PreconditionChanged,
                "The Pull rebase source cannot be read.",
            )
        })?;
        if state.operation.is_some()
            || !state.dirty_paths.is_empty()
            || state.omitted_dirty_path_count != 0
            || self.read_head_oid(path).await.ok().flatten().as_deref() != Some(source)
            || crate::ports::git::GitReadPort::read_current_branch(self, path)
                .await
                .ok()
                .flatten()
                .as_deref()
                != Some(branch)
        {
            return Err(TaskFailure::diagnosed(
                GitFailureCode::PreconditionChanged,
                "The Pull rebase source changed after its rollback reference was recorded.",
            ));
        }
        let result = run_command(
            &self.git_program,
            [
                "-c",
                "rebase.updateRefs=false",
                "rebase",
                "--no-autostash",
                "--no-fork-point",
                "--",
                target,
            ]
            .into_iter()
            .map(OsString::from)
            .collect(),
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(path),
            "Rebase onto fetched Pull commit",
            task,
        )
        .await;
        workflow_command_result(&self.git_program, path, result).await
    }

    pub async fn has_pull_merge_parents(
        &self,
        path: &Path,
        head: &str,
        source: &str,
        target: &str,
    ) -> Result<bool, TaskFailure> {
        let output = capture_git_output(
            &self.git_program,
            path,
            ["show", "-s", "--format=%P", head, "--"],
            256,
        )
        .await?;
        let parents = std::str::from_utf8(&output).map_err(|_| {
            TaskFailure::command_failed("Git returned invalid merge parents".into())
        })?;
        Ok(parents.split_ascii_whitespace().eq([source, target]))
    }

    pub async fn pull_merge_index_fingerprint(&self, path: &Path) -> Result<String, TaskFailure> {
        use sha2::{Digest, Sha256};
        let entries = capture_git_output(
            &self.git_program,
            path,
            ["--no-optional-locks", "ls-files", "--stage", "-z"],
            32 * 1024 * 1024,
        )
        .await?;
        Ok(format!("{:x}", Sha256::digest(entries)))
    }

    pub async fn matches_orig_head(
        &self,
        path: &Path,
        expected: &str,
    ) -> Result<bool, TaskFailure> {
        let value = capture_git_output(
            &self.git_program,
            path,
            ["rev-parse", "--verify", "ORIG_HEAD"],
            128,
        )
        .await?;
        Ok(std::str::from_utf8(&value).is_ok_and(|oid| oid.trim_end() == expected))
    }

    pub async fn matches_merge_head(
        &self,
        path: &Path,
        target: &str,
    ) -> Result<bool, WorkflowError> {
        let git_dir = status::read_git_dir(&self.git_program, path).await?;
        let read = async {
            let file = tokio::fs::File::open(git_dir.join("MERGE_HEAD")).await?;
            let mut bytes = Vec::new();
            file.take(68).read_to_end(&mut bytes).await?;
            Ok::<_, std::io::Error>(bytes)
        };
        let bytes = tokio::time::timeout(Duration::from_secs(5), read)
            .await
            .map_err(|_| WorkflowError::GitFailed)?
            .map_err(|_| WorkflowError::GitFailed)?;
        Ok(bytes
            .strip_suffix(b"\n")
            .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
            == Some(target.as_bytes()))
    }

    pub async fn matches_rebase_state(
        &self,
        path: &Path,
        branch: &str,
        source: &str,
        target: &str,
    ) -> Result<bool, WorkflowError> {
        let git_dir = status::read_git_dir(&self.git_program, path).await?;
        let state_dir = git_dir.join("rebase-merge");
        let read = |name: &'static str| {
            let file = state_dir.join(name);
            async move {
                let read = async {
                    let file = tokio::fs::File::open(file).await?;
                    let mut bytes = Vec::new();
                    file.take(1024).read_to_end(&mut bytes).await?;
                    Ok::<_, std::io::Error>(bytes)
                };
                let bytes = tokio::time::timeout(Duration::from_secs(5), read)
                    .await
                    .map_err(|_| WorkflowError::GitFailed)?
                    .map_err(|_| WorkflowError::GitFailed)?;
                String::from_utf8(bytes)
                    .map(|text| text.trim_end_matches(['\r', '\n']).to_owned())
                    .map_err(|_| WorkflowError::GitFailed)
            }
        };
        Ok(read("head-name").await? == format!("refs/heads/{branch}")
            && read("orig-head").await? == source
            && read("onto").await? == target)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn execute_workflow(
        &self,
        repository_path: &Path,
        action: crate::domain::workflow::WorkflowAction,
        target_oid: &str,
        no_fast_forward: bool,
        mainline: Option<u32>,
        dirty: bool,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let (arguments, label) = match action {
            crate::domain::workflow::WorkflowAction::Merge => {
                return self
                    .local_first_merge(repository_path, target_oid, no_fast_forward, dirty, task)
                    .await;
            }
            crate::domain::workflow::WorkflowAction::CherryPick => {
                let mut args: Vec<OsString> = vec!["cherry-pick".into(), "--no-edit".into()];
                if let Some(parent) = mainline {
                    args.push("-m".into());
                    args.push(parent.to_string().into());
                }
                args.push(target_oid.into());
                (args, "Cherry-pick commit")
            }
            crate::domain::workflow::WorkflowAction::Revert => {
                let mut args: Vec<OsString> = vec!["revert".into(), "--no-edit".into()];
                if let Some(parent) = mainline {
                    args.push("-m".into());
                    args.push(parent.to_string().into());
                }
                args.push(target_oid.into());
                (args, "Revert commit")
            }
        };
        let result = run_command(
            &self.git_program,
            arguments,
            Some(format!(
                "{} {}",
                label.to_lowercase(),
                &target_oid[..7.min(target_oid.len())]
            )),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            label,
            task,
        )
        .await;
        workflow_command_result(&self.git_program, repository_path, result).await
    }

    pub async fn execute_rebase(
        &self,
        repository_path: &Path,
        execution: &crate::domain::workflow::RebaseExecutionPlan,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let todo_plan = TemporaryRebasePlan::create(execution)?;
        let backup_ref = format!("refs/gitcrest/rebase-backups/{}", task.task_id());
        run_command(
            &self.git_program,
            vec![
                "update-ref".into(),
                backup_ref.clone().into(),
                execution.expected_head_oid.clone().into(),
            ],
            Some(format!("rebase backup {backup_ref}")),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Create rebase backup reference",
            task.clone(),
        )
        .await?;
        task.log(format!("Created rollback reference {backup_ref}."))
            .await;
        let editor = "sh -c 'cat \"$GITCREST_REBASE_TODO_FILE\" > \"$1\"' --";
        let environment = vec![
            (
                OsString::from("GIT_SEQUENCE_EDITOR"),
                OsString::from(editor),
            ),
            (
                OsString::from("GITCREST_REBASE_TODO_FILE"),
                todo_plan.todo_file.as_os_str().to_owned(),
            ),
            (OsString::from("GIT_EDITOR"), OsString::from("true")),
        ];
        let result = run_command(
            &self.git_program,
            vec![
                "rebase".into(),
                "--interactive".into(),
                "--onto".into(),
                execution.onto_oid.clone().into(),
                execution.onto_oid.clone().into(),
            ],
            Some(format!(
                "rebase onto {}",
                &execution.onto_oid[..7.min(execution.onto_oid.len())]
            )),
            None,
            Vec::new(),
            environment,
            Some(repository_path),
            "Rebase branch",
            task,
        )
        .await;
        if result.is_ok()
            && matches!(
                status::read_operation(&self.git_program, repository_path).await,
                Ok(Some(crate::domain::workflow::WorkflowOperation::Rebase))
            )
        {
            return Err(TaskFailure::diagnosed(GitFailureCode::GitOperationPaused,
                "Rebase paused at an edit step. Amend the current commit if needed, then continue or abort from Task Center.",
            ));
        }
        workflow_command_result(&self.git_program, repository_path, result).await
    }

    pub async fn execute_rebase_rollback(
        &self,
        repository_path: &Path,
        expected_head_oid: &str,
        backup_oid: &str,
        backup_ref: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let safety_ref = format!(
            "refs/gitcrest/rebase-backups/{}-before-rollback",
            task.task_id()
        );
        run_command(
            &self.git_program,
            vec![
                "update-ref".into(),
                safety_ref.clone().into(),
                expected_head_oid.into(),
            ],
            Some(format!("rebase rollback safety backup {safety_ref}")),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Save current branch before rebase rollback",
            task.clone(),
        )
        .await?;
        task.log(format!("Created safety reference {safety_ref}."))
            .await;
        task.log(format!("Restoring reviewed rebase backup {backup_ref}."))
            .await;
        run_command(
            &self.git_program,
            vec!["reset".into(), "--hard".into(), backup_oid.into()],
            Some(format!(
                "reset --hard {}",
                &backup_oid[..7.min(backup_oid.len())]
            )),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Restore rebase backup",
            task,
        )
        .await
    }

    pub async fn execute_reset(
        &self,
        repository_path: &Path,
        expected_head_oid: &str,
        target_oid: &str,
        mode_argument: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let backup_ref = format!("refs/gitcrest/reset-backups/{}", task.task_id());
        run_command(
            &self.git_program,
            vec![
                "update-ref".into(),
                backup_ref.clone().into(),
                expected_head_oid.into(),
            ],
            Some(format!("reset backup {backup_ref}")),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Create reset backup reference",
            task.clone(),
        )
        .await?;
        task.log(format!("Created recovery reference {backup_ref}."))
            .await;
        run_command(
            &self.git_program,
            vec!["reset".into(), mode_argument.into(), target_oid.into()],
            Some(format!(
                "reset {mode_argument} {}",
                &target_oid[..7.min(target_oid.len())]
            )),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Reset current branch",
            task,
        )
        .await
    }

    pub async fn execute_reset_restore(
        &self,
        repository_path: &Path,
        expected_head_oid: &str,
        backup_oid: &str,
        backup_ref: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let safety_ref = format!(
            "refs/gitcrest/reset-backups/{}-before-restore",
            task.task_id()
        );
        run_command(
            &self.git_program,
            vec![
                "update-ref".into(),
                safety_ref.clone().into(),
                expected_head_oid.into(),
            ],
            Some(format!("reset restore safety backup {safety_ref}")),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Save current branch before reset restore",
            task.clone(),
        )
        .await?;
        task.log(format!("Created safety reference {safety_ref}."))
            .await;
        task.log(format!("Restoring reviewed reset backup {backup_ref}."))
            .await;
        run_command(
            &self.git_program,
            vec!["reset".into(), "--hard".into(), backup_oid.into()],
            Some(format!(
                "reset --hard {}",
                &backup_oid[..7.min(backup_oid.len())]
            )),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Restore reset backup",
            task,
        )
        .await
    }

    /// Restore a single tracked working-tree path from the index (used for binary, mode-only,
    /// or empty tracked files that have no textual patch hunks).
    pub(crate) async fn restore_worktree_path(
        &self,
        repository_path: &Path,
        relative_path: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        run_command(
            &self.git_program,
            vec![
                "--literal-pathspecs".into(),
                "restore".into(),
                "--worktree".into(),
                "--".into(),
                relative_path.into(),
            ],
            Some(format!("restore --worktree -- {relative_path}")),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Discard working-tree file changes",
            task,
        )
        .await
    }

    pub async fn execute_workflow_recovery(
        &self,
        repository_path: &Path,
        operation: crate::domain::workflow::WorkflowOperation,
        action: crate::domain::workflow::WorkflowRecoveryAction,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let (arguments, label) = match (operation, action) {
            (
                crate::domain::workflow::WorkflowOperation::ShelfApply
                | crate::domain::workflow::WorkflowOperation::ResolveConflicts,
                _,
            ) => {
                return Err(TaskFailure::command_failed(
                    "This recovery action is not a Git merge, cherry-pick, or revert.".into(),
                ));
            }
            (
                crate::domain::workflow::WorkflowOperation::Rebase,
                crate::domain::workflow::WorkflowRecoveryAction::Continue,
            ) => (
                vec!["rebase".into(), "--continue".into()],
                "Continue rebase",
            ),
            (
                crate::domain::workflow::WorkflowOperation::Rebase,
                crate::domain::workflow::WorkflowRecoveryAction::Skip,
            ) => (vec!["rebase".into(), "--skip".into()], "Skip rebase commit"),
            (
                crate::domain::workflow::WorkflowOperation::Rebase,
                crate::domain::workflow::WorkflowRecoveryAction::Abort,
            ) => (vec!["rebase".into(), "--abort".into()], "Abort rebase"),
            (_, crate::domain::workflow::WorkflowRecoveryAction::Continue) => (
                vec!["commit".into(), "--no-edit".into()],
                "Continue Git operation",
            ),
            (
                crate::domain::workflow::WorkflowOperation::CherryPick,
                crate::domain::workflow::WorkflowRecoveryAction::Skip,
            ) => (
                vec!["cherry-pick".into(), "--skip".into()],
                "Skip cherry-pick commit",
            ),
            (
                crate::domain::workflow::WorkflowOperation::Revert,
                crate::domain::workflow::WorkflowRecoveryAction::Skip,
            ) => (vec!["revert".into(), "--skip".into()], "Skip revert commit"),
            (
                crate::domain::workflow::WorkflowOperation::Merge,
                crate::domain::workflow::WorkflowRecoveryAction::Abort,
            ) => (vec!["merge".into(), "--abort".into()], "Abort merge"),
            (
                crate::domain::workflow::WorkflowOperation::CherryPick,
                crate::domain::workflow::WorkflowRecoveryAction::Abort,
            ) => (
                vec!["cherry-pick".into(), "--abort".into()],
                "Abort cherry-pick",
            ),
            (
                crate::domain::workflow::WorkflowOperation::Revert,
                crate::domain::workflow::WorkflowRecoveryAction::Abort,
            ) => (vec!["revert".into(), "--abort".into()], "Abort revert"),
            (
                crate::domain::workflow::WorkflowOperation::Merge,
                crate::domain::workflow::WorkflowRecoveryAction::Skip,
            ) => {
                return Err(TaskFailure::command_failed(
                    "A merge operation cannot be skipped.".into(),
                ));
            }
        };
        let environment = if operation == crate::domain::workflow::WorkflowOperation::Rebase
            && action == crate::domain::workflow::WorkflowRecoveryAction::Continue
        {
            vec![(OsString::from("GIT_EDITOR"), OsString::from("true"))]
        } else {
            Vec::new()
        };
        let result = run_command(
            &self.git_program,
            arguments,
            Some(label.to_lowercase()),
            None,
            Vec::new(),
            environment,
            Some(repository_path),
            label,
            task,
        )
        .await;
        workflow_command_result(&self.git_program, repository_path, result).await
    }

    pub async fn execute_branch(
        &self,
        repository_path: &Path,
        operation: BranchCommand,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let activity_ref = match &operation {
            BranchCommand::Create { name, .. }
            | BranchCommand::Switch { name }
            | BranchCommand::FastForward { name, .. } => Some(name.clone()),
            BranchCommand::SwitchCarry {
                target,
                detached: false,
            } => Some(target.clone()),
            BranchCommand::SwitchTracking { local_branch, .. }
            | BranchCommand::WorktreeAddTracking { local_branch, .. } => Some(local_branch.clone()),
            BranchCommand::WorktreeAdd { branch, .. } => Some(branch.clone()),
            BranchCommand::Rename { new_name, .. } => Some(new_name.clone()),
            _ => None,
        };
        let (arguments, label) = match operation {
            BranchCommand::Create {
                name,
                checkout,
                worktree_path,
                start_point,
            } => {
                let mut arguments: Vec<OsString> = match (&worktree_path, checkout) {
                    (Some(path), _) => vec![
                        "worktree".into(),
                        "add".into(),
                        "-b".into(),
                        name.clone().into(),
                        "--".into(),
                        path.clone().into(),
                    ],
                    (None, true) => vec!["switch".into(), "--create".into(), name.into()],
                    (None, false) => vec!["branch".into(), "--".into(), name.into()],
                };
                if let Some(start_point) = start_point {
                    arguments.push(start_point.into());
                }
                let label = match (&worktree_path, checkout) {
                    (Some(_), _) => "Create worktree",
                    (None, true) => "Create and switch branch",
                    (None, false) => "Create branch",
                };
                (arguments, label)
            }
            BranchCommand::Switch { name } => (
                vec![
                    "switch".into(),
                    "--no-guess".into(),
                    "--".into(),
                    name.into(),
                ],
                "Switch branch",
            ),
            BranchCommand::SwitchDetached { oid } => (
                vec!["switch".into(), "--detach".into(), "--".into(), oid.into()],
                "Check out commit",
            ),
            BranchCommand::SwitchCarry { target, detached } => (
                vec![
                    "switch".into(),
                    "--no-overwrite-ignore".into(),
                    if detached {
                        "--detach".into()
                    } else {
                        "--no-guess".into()
                    },
                    "--".into(),
                    target.into(),
                ],
                "Switch with local changes",
            ),
            BranchCommand::SwitchTracking {
                local_branch,
                remote_ref,
            } => (
                vec![
                    "switch".into(),
                    "--track".into(),
                    "--create".into(),
                    local_branch.into(),
                    "--".into(),
                    remote_ref.into(),
                ],
                "Create tracking branch and switch",
            ),
            BranchCommand::FastForward {
                name,
                new_oid,
                expected_oid,
            } => (
                vec![
                    "update-ref".into(),
                    "-m".into(),
                    "gitcrest: fast-forward to remote branch".into(),
                    format!("refs/heads/{name}").into(),
                    new_oid.into(),
                    expected_oid.into(),
                ],
                "Fast-forward branch",
            ),
            BranchCommand::WorktreeAdd { branch, path } => (
                vec![
                    "worktree".into(),
                    "add".into(),
                    "--".into(),
                    path.into(),
                    branch.into(),
                ],
                "Create worktree",
            ),
            BranchCommand::WorktreeAddTracking {
                local_branch,
                remote_ref,
                path,
            } => (
                vec![
                    "worktree".into(),
                    "add".into(),
                    "--track".into(),
                    "-b".into(),
                    local_branch.into(),
                    "--".into(),
                    path.into(),
                    remote_ref.into(),
                ],
                "Create worktree",
            ),
            BranchCommand::WorktreePrune => (
                vec!["worktree".into(), "prune".into()],
                "Clean up missing worktrees",
            ),
            BranchCommand::WorktreeRemove { path, force } => {
                let mut arguments = vec!["worktree".into(), "remove".into()];
                if force {
                    arguments.push("--force".into());
                }
                arguments.extend(["--".into(), path.into()]);
                (arguments, "Remove worktree")
            }
            BranchCommand::Rename { old_name, new_name } => (
                vec![
                    "branch".into(),
                    "--move".into(),
                    "--".into(),
                    old_name.into(),
                    new_name.into(),
                ],
                "Rename branch",
            ),
            BranchCommand::Delete {
                name,
                allow_unmerged,
            } => {
                let mut arguments = vec!["branch".into()];
                if allow_unmerged {
                    arguments.push("--delete".into());
                    arguments.push("--force".into());
                } else {
                    arguments.push("--delete".into());
                }
                arguments.extend(["--".into(), name.into()]);
                (arguments, "Delete branch")
            }
        };
        run_command(
            &self.git_program,
            arguments,
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            label,
            task.clone(),
        )
        .await?;
        if let Some(name) = activity_ref {
            task.record_branch_activity(vec![format!("refs/heads/{name}")])
                .await;
        }
        Ok(())
    }

    pub async fn execute_remote(
        &self,
        repository_path: &Path,
        operation: RemoteCommand,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let (arguments, label, log_label, redactions, next_default) = match operation {
            RemoteCommand::Add { name, url } => (
                vec![
                    "remote".into(),
                    "add".into(),
                    name.into(),
                    url.clone().into(),
                ],
                "Add remote",
                "remote add",
                vec![url],
                None,
            ),
            RemoteCommand::SetUrl { name, url } => (
                vec![
                    "remote".into(),
                    "set-url".into(),
                    name.into(),
                    url.clone().into(),
                ],
                "Update remote URL",
                "remote set-url",
                vec![url],
                None,
            ),
            RemoteCommand::Remove { name, next_default } => (
                vec!["remote".into(), "remove".into(), name.into()],
                "Remove remote",
                "remote remove",
                Vec::new(),
                next_default,
            ),
            RemoteCommand::SetDefault { name } => (
                vec![
                    "config".into(),
                    "--local".into(),
                    "gitcrest.defaultRemote".into(),
                    name.into(),
                ],
                "Set default remote",
                "config default remote",
                Vec::new(),
                None,
            ),
            RemoteCommand::SetUpstream {
                local_branch,
                remote_name,
                remote_branch,
            } => (
                vec![
                    "branch".into(),
                    "--set-upstream-to".into(),
                    format!("refs/remotes/{remote_name}/{remote_branch}").into(),
                    local_branch.into(),
                ],
                "Set branch upstream",
                "branch set upstream",
                Vec::new(),
                None,
            ),
        };
        run_command(
            &self.git_program,
            arguments,
            Some(log_label.into()),
            None,
            redactions,
            Vec::new(),
            Some(repository_path),
            label,
            task.clone(),
        )
        .await?;
        if let Some(default) = next_default {
            run_command(
                &self.git_program,
                vec![
                    "config".into(),
                    "--local".into(),
                    "gitcrest.defaultRemote".into(),
                    default.into(),
                ],
                None,
                None,
                Vec::new(),
                Vec::new(),
                Some(repository_path),
                "Update default remote",
                task,
            )
            .await?;
        }
        Ok(())
    }

    pub async fn execute_push(
        &self,
        repository_path: &Path,
        expected: &RemotePushCommand,
        force_with_lease: bool,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let mut arguments = vec!["push".into(), "--progress".into(), "--porcelain".into()];
        // An empty expectation publishes only while the remote branch is absent.
        if force_with_lease || expected.expected_remote_oid.is_empty() {
            arguments.push(
                format!(
                    "--force-with-lease=refs/heads/{}:{}",
                    expected.remote_branch, expected.expected_remote_oid
                )
                .into(),
            );
        }
        if expected.set_upstream {
            arguments.push("--set-upstream".into());
        }
        match expected.tags {
            PushTags::None => {}
            PushTags::FollowTags => arguments.push("--follow-tags".into()),
            PushTags::All => arguments.push("--tags".into()),
        }
        arguments.extend([
            "--".into(),
            expected.remote_name.clone().into(),
            format!(
                "refs/heads/{}:refs/heads/{}",
                expected.local_branch, expected.remote_branch
            )
            .into(),
        ]);
        run_command(
            &self.git_program,
            arguments,
            Some(if force_with_lease {
                format!("push --force-with-lease {}", expected.remote_name)
            } else {
                format!("push {}", expected.remote_name)
            }),
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            if force_with_lease {
                "Push with lease"
            } else {
                "Push"
            },
            task.clone(),
        )
        .await?;
        task.record_branch_activity(vec![
            format!("refs/heads/{}", expected.local_branch),
            format!(
                "refs/remotes/{}/{}",
                expected.remote_name, expected.remote_branch
            ),
        ])
        .await;
        Ok(())
    }

    /// Checks out the commits the superproject records for some submodules, cloning those that were
    /// never cloned when `init` is set. Progress and output reach the task log.
    pub async fn execute_submodule_update(
        &self,
        repository_path: &Path,
        paths: &[String],
        init: bool,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let mut arguments: Vec<OsString> =
            vec!["submodule".into(), "update".into(), "--progress".into()];
        if init {
            arguments.push("--init".into());
        }
        arguments.push("--recursive".into());
        arguments.push("--".into());
        arguments.extend(paths.iter().map(OsString::from));
        run_command(
            &self.git_program,
            arguments,
            Some(format!(
                "submodule update{} ({} paths)",
                if init { " --init" } else { "" },
                paths.len()
            )),
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            if init {
                "Initialize and update submodules"
            } else {
                "Update submodules"
            },
            task,
        )
        .await
    }

    /// Applies the reviewed stash commit to the working tree.
    pub async fn execute_stash_apply(
        &self,
        repository_path: &Path,
        oid: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        run_command(
            &self.git_program,
            vec!["stash".into(), "apply".into(), "--quiet".into(), oid.into()],
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Apply stash",
            task,
        )
        .await
    }

    /// Creates a new Git stash entry, optionally scoped to specific repository-relative paths.
    pub async fn execute_stash_push(
        &self,
        repository_path: &Path,
        message: Option<&str>,
        include_untracked: bool,
        paths: &[String],
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let mut args: Vec<OsString> = vec!["stash".into(), "push".into()];
        if include_untracked {
            args.push("--include-untracked".into());
        }
        if let Some(message) = message.map(str::trim).filter(|value| !value.is_empty()) {
            args.push("-m".into());
            args.push(message.into());
        }
        if !paths.is_empty() {
            args.push("--".into());
            for path in paths {
                args.push(path.into());
            }
        }
        run_command(
            &self.git_program,
            args,
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Create stash",
            task,
        )
        .await
    }

    /// The object a tag points at on the remote, or `None` when the remote has no such tag.
    pub async fn read_remote_tag(
        &self,
        repository_path: &Path,
        remote_name: &str,
        tag_name: &str,
    ) -> Result<Option<String>, TaskFailure> {
        let reference = format!("refs/tags/{tag_name}");
        let output = capture_git_output_args_with_env(
            &self.git_program,
            repository_path,
            vec![
                "ls-remote".into(),
                "--tags".into(),
                "--".into(),
                remote_name.into(),
                reference.clone().into(),
            ],
            &self.network_environment().await?,
            64 * 1024,
        )
        .await?;
        Ok(String::from_utf8_lossy(&output).lines().find_map(|line| {
            let (oid, name) = line.split_once("\t")?;
            (name == reference).then(|| oid.to_owned())
        }))
    }

    /// Pushes one tag without force: Git itself refuses to move a tag the remote already has.
    pub async fn execute_tag_push(
        &self,
        repository_path: &Path,
        remote_name: &str,
        tag_name: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let reference = format!("refs/tags/{tag_name}");
        run_command(
            &self.git_program,
            vec![
                "push".into(),
                "--progress".into(),
                "--porcelain".into(),
                "--".into(),
                remote_name.into(),
                format!("{reference}:{reference}").into(),
            ],
            Some(format!("push {remote_name} tag {tag_name}")),
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            "Push tag",
            task,
        )
        .await
    }

    /// Deletes a tag on the remote only while it still points at `expected_oid`.
    pub async fn execute_remote_tag_delete(
        &self,
        repository_path: &Path,
        remote_name: &str,
        tag_name: &str,
        expected_oid: &str,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let reference = format!("refs/tags/{tag_name}");
        run_command(
            &self.git_program,
            vec![
                "push".into(),
                "--progress".into(),
                "--porcelain".into(),
                format!("--force-with-lease={reference}:{expected_oid}").into(),
                "--".into(),
                remote_name.into(),
                format!(":{reference}").into(),
            ],
            Some(format!("git push --delete {remote_name} tag {tag_name}")),
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            "Delete remote tag",
            task,
        )
        .await
    }

    pub async fn execute_remote_branch_delete(
        &self,
        repository_path: &Path,
        command: &RemoteBranchDeleteCommand,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let remote_ref = format!("refs/heads/{}", command.remote_branch);
        let lease = format!(
            "--force-with-lease={remote_ref}:{}",
            command.expected_remote_oid
        );
        run_command(
            &self.git_program,
            vec![
                "push".into(),
                "--progress".into(),
                "--porcelain".into(),
                lease.into(),
                "--".into(),
                command.remote_name.clone().into(),
                format!(":{remote_ref}").into(),
            ],
            Some(format!(
                "git push --delete {} {} with lease {}",
                command.remote_name,
                command.remote_branch,
                &command.expected_remote_oid[..7.min(command.expected_remote_oid.len())]
            )),
            None,
            Vec::new(),
            self.network_environment().await?,
            Some(repository_path),
            "Delete remote branch",
            task.clone(),
        )
        .await?;
        if run_command(
            &self.git_program,
            vec![
                "update-ref".into(),
                "-d".into(),
                command.target_ref.clone().into(),
                command.expected_remote_oid.clone().into(),
            ],
            None,
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Remove deleted remote-tracking reference",
            task.clone(),
        )
        .await
        .is_err()
        {
            task.log("Remote branch was deleted, but the local tracking ref changed and could not be removed safely. Fetch with prune to refresh it.").await;
        }
        Ok(())
    }

    pub async fn execute_clone(
        &self,
        remote_url: &str,
        destination: &Path,
        parent: &Path,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let environment = self.network_environment().await?;
        run_command(
            &self.git_program,
            [
                "clone".into(),
                "--progress".into(),
                "--".into(),
                remote_url.into(),
                destination.as_os_str().to_owned(),
            ]
            .into(),
            None,
            None,
            Vec::new(),
            environment,
            Some(parent),
            "Clone",
            task,
        )
        .await
    }

    pub async fn execute_staging(
        &self,
        repository_path: &Path,
        operation: StagingOperation,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let (arguments, input, label, log_label) = super::index::staging_invocation(operation);
        run_command(
            &self.git_program,
            arguments,
            Some(log_label.into()),
            input,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            label,
            task,
        )
        .await
    }

    /// Build the shelf's exact base from its patch, then merge trees. Unlike
    /// git apply --3way, a tree merge represents modify/delete conflicts too.
    pub async fn execute_shelf_three_way(
        &self,
        repository_path: &Path,
        patch: Vec<u8>,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        self.execute_shelf_three_way_with_local_changes(repository_path, patch, &[], task)
            .await
    }

    pub(crate) async fn execute_shelf_three_way_with_local_changes(
        &self,
        repository_path: &Path,
        patch: Vec<u8>,
        local_paths: &[String],
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let temporary = TemporaryIndex::create()?;
        run_command(
            &self.git_program,
            vec![
                "apply".into(),
                format!("--build-fake-ancestor={}", temporary.index.display()).into(),
            ],
            Some("git apply --build-fake-ancestor <shelf patch>".into()),
            Some(patch.clone()),
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Read shelf merge base",
            task.clone(),
        )
        .await?;
        let tree_path = repository_path.to_owned();
        let (base, current, saved) = tokio::task::spawn_blocking(move || {
            super::shelves::shelf_merge_trees(&tree_path, &temporary.index, &patch)
        })
        .await
        .map_err(|_| {
            TaskFailure::command_failed(
                "The shelf merge could not be prepared. The shelf was retained.".into(),
            )
        })??;
        self.merge_saved_trees(
            repository_path,
            (&base, &current, &saved),
            local_paths,
            task,
        )
        .await
    }

    async fn ls_tree_selected_entries(
        &self,
        repository_path: &Path,
        tree: &str,
        selected_paths: &[String],
    ) -> Result<(Vec<u8>, std::collections::HashSet<String>), TaskFailure> {
        let selected_set: std::collections::HashSet<&str> =
            selected_paths.iter().map(String::as_str).collect();
        let mut matched = std::collections::HashSet::new();
        let mut entries = Vec::new();
        for chunk in selected_paths.chunks(200) {
            let mut args: Vec<OsString> = vec![
                "--literal-pathspecs".into(),
                "ls-tree".into(),
                "-r".into(),
                "-z".into(),
                tree.into(),
                "--".into(),
            ];
            for path in chunk {
                args.push(path.into());
            }
            let output = capture_git_output_args_with_env(
                &self.git_program,
                repository_path,
                args,
                &[],
                16 * 1024 * 1024,
            )
            .await?;
            for record in output.split(|byte| *byte == 0) {
                if record.is_empty() {
                    continue;
                }
                let Some(tab) = record.iter().position(|byte| *byte == b'\t') else {
                    continue;
                };
                let path = String::from_utf8_lossy(&record[tab + 1..]);
                if selected_set.contains(path.as_ref()) && matched.insert(path.into_owned()) {
                    entries.extend_from_slice(record);
                    entries.push(0);
                }
            }
        }
        Ok((entries, matched))
    }

    pub(crate) async fn merge_stash_with_local_changes(
        &self,
        repository_path: &Path,
        trees: (&str, &str, &str),
        untracked_oid: Option<&str>,
        local_paths: &[String],
        selected_paths: Option<&[String]>,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let (base, current, stash) = trees;
        let saved = if let Some(selected) = selected_paths.filter(|paths| !paths.is_empty()) {
            let temporary = TemporaryIndex::create()?;
            let env = [(
                OsString::from("GIT_INDEX_FILE"),
                temporary.index.as_os_str().to_owned(),
            )];
            capture_git_output_args_with_env(
                &self.git_program,
                repository_path,
                vec!["read-tree".into(), base.into()],
                &env,
                1024,
            )
            .await?;
            let (stash_entries, mut matched) = self
                .ls_tree_selected_entries(repository_path, stash, selected)
                .await?;
            let mut untracked_entries = Vec::new();
            if let Some(untracked) = untracked_oid {
                let remaining: Vec<String> = selected
                    .iter()
                    .filter(|path| !matched.contains(path.as_str()))
                    .cloned()
                    .collect();
                if !remaining.is_empty() {
                    let (entries, extra) = self
                        .ls_tree_selected_entries(repository_path, untracked, &remaining)
                        .await?;
                    untracked_entries = entries;
                    matched.extend(extra);
                }
            }
            let zero_oid = "0".repeat(base.len());
            let mut index_info = Vec::new();
            for path in selected {
                if !matched.contains(path.as_str()) {
                    index_info.extend_from_slice(b"0 ");
                    index_info.extend_from_slice(zero_oid.as_bytes());
                    index_info.push(b'\t');
                    index_info.extend_from_slice(path.as_bytes());
                    index_info.push(0);
                }
            }
            index_info.extend_from_slice(&stash_entries);
            index_info.extend_from_slice(&untracked_entries);
            if !index_info.is_empty() {
                run_command(
                    &self.git_program,
                    vec!["update-index".into(), "-z".into(), "--index-info".into()],
                    Some("git update-index -z --index-info <selected stash paths>".into()),
                    Some(index_info),
                    Vec::new(),
                    env.to_vec(),
                    Some(repository_path),
                    "Read selected stash files",
                    task.clone(),
                )
                .await?;
            }
            String::from_utf8_lossy(
                &capture_git_output_args_with_env(
                    &self.git_program,
                    repository_path,
                    vec!["write-tree".into()],
                    &env,
                    128,
                )
                .await?,
            )
            .trim()
            .to_owned()
        } else if let Some(untracked) = untracked_oid {
            let temporary = TemporaryIndex::create()?;
            let env = [(
                OsString::from("GIT_INDEX_FILE"),
                temporary.index.as_os_str().to_owned(),
            )];
            capture_git_output_args_with_env(
                &self.git_program,
                repository_path,
                vec!["read-tree".into(), stash.into()],
                &env,
                1024,
            )
            .await?;
            let entries = capture_git_output(
                &self.git_program,
                repository_path,
                ["ls-tree", "-r", "-z", untracked],
                16 * 1024 * 1024,
            )
            .await?;
            run_command(
                &self.git_program,
                vec!["update-index".into(), "-z".into(), "--index-info".into()],
                Some("git update-index -z --index-info <saved untracked files>".into()),
                Some(entries),
                Vec::new(),
                env.to_vec(),
                Some(repository_path),
                "Read saved untracked files",
                task.clone(),
            )
            .await?;
            String::from_utf8_lossy(
                &capture_git_output_args_with_env(
                    &self.git_program,
                    repository_path,
                    vec!["write-tree".into()],
                    &env,
                    128,
                )
                .await?,
            )
            .trim()
            .to_owned()
        } else {
            stash.to_owned()
        };
        self.merge_saved_trees(repository_path, (base, current, &saved), local_paths, task)
            .await
    }

    async fn merge_saved_trees(
        &self,
        repository_path: &Path,
        (base, before_index, saved): (&str, &str, &str),
        local_paths: &[String],
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let mut current = before_index.to_owned();
        if !local_paths.is_empty() {
            let temporary = TemporaryIndex::create()?;
            let env = [(
                OsString::from("GIT_INDEX_FILE"),
                temporary.index.as_os_str().to_owned(),
            )];
            capture_git_output_args_with_env(
                &self.git_program,
                repository_path,
                vec!["read-tree".into(), before_index.into()],
                &env,
                1024,
            )
            .await?;
            let args = [
                "--literal-pathspecs",
                "add",
                "-A",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ]
            .map(OsString::from)
            .to_vec();
            run_command(
                &self.git_program,
                args,
                Some("git add <overlapping paths> (temporary index)".into()),
                Some(super::index::nul_separated(local_paths.to_vec())),
                Vec::new(),
                env.to_vec(),
                Some(repository_path),
                "Capture overlapping local edits",
                task.clone(),
            )
            .await?;
            current = String::from_utf8_lossy(
                &capture_git_output_args_with_env(
                    &self.git_program,
                    repository_path,
                    vec!["write-tree".into()],
                    &env,
                    128,
                )
                .await?,
            )
            .trim()
            .to_owned();
            if self.read_index_tree(repository_path).await? != before_index {
                return Err(TaskFailure::diagnosed(
                    GitFailureCode::PreconditionChanged,
                    "The index changed before the saved changes could be merged.",
                ));
            }
            if task.cancellation_requested() {
                return Err(TaskFailure::Cancelled);
            }
            self.restore_saved_change_index(
                repository_path,
                local_paths.to_vec(),
                current.clone(),
                &task,
            )
            .await?;
        }
        // Git checks the working files against CURRENT before replacing them.
        let merge = run_command(
            &self.git_program,
            vec![
                "read-tree".into(),
                "-m".into(),
                "-u".into(),
                base.into(),
                current.as_str().into(),
                saved.into(),
            ],
            Some("git read-tree -m -u <saved base> <current index> <saved changes>".into()),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Merge saved local changes",
            task.clone(),
        )
        .await;
        if let Err(error) = merge {
            // Keep real conflict stages if Git wrote them before an interruption.
            if !local_paths.is_empty()
                && self
                    .read_index_tree(repository_path)
                    .await
                    .is_ok_and(|tree| tree == current)
            {
                self.restore_saved_change_index(
                    repository_path,
                    local_paths.to_vec(),
                    before_index.to_owned(),
                    &task,
                )
                .await?;
            }
            return Err(error);
        }
        let conflicts = capture_git_output(
            &self.git_program,
            repository_path,
            ["ls-files", "-u", "-z"],
            16 * 1024 * 1024,
        )
        .await?;
        if conflicts.is_empty() {
            return Ok(());
        }
        let deleted_paths = super::shelves::saved_only_conflict_paths(&conflicts);
        if !deleted_paths.is_empty() {
            // Without --force, checkout-index refuses to overwrite a file that
            // appeared since read-tree. The saved stage remains in the index.
            run_command(
                &self.git_program,
                vec![
                    "checkout-index".into(),
                    "--stage=3".into(),
                    "-z".into(),
                    "--stdin".into(),
                ],
                Some("git checkout-index --stage=3 -z --stdin".into()),
                Some(deleted_paths),
                Vec::new(),
                Vec::new(),
                Some(repository_path),
                "Restore locally modified conflict files",
                task.clone(),
            )
            .await?;
        }
        run_command(
            &self.git_program,
            vec![
                "merge-index".into(),
                "-o".into(),
                "git-merge-one-file".into(),
                "-a".into(),
            ],
            Some("git merge-index -o git-merge-one-file -a".into()),
            None,
            Vec::new(),
            Vec::new(),
            Some(repository_path),
            "Resolve shelf file merges",
            task,
        )
        .await
    }

    /// Restores the affected index paths after the worktree has already been changed.
    pub(crate) async fn restore_saved_change_index(
        &self,
        repository_path: &Path,
        paths: Vec<String>,
        tree: String,
        task: &TaskContext,
    ) -> Result<(), TaskFailure> {
        if paths.is_empty() {
            return Ok(());
        }
        let (arguments, input, label, log_label) =
            super::index::staging_invocation(StagingOperation::RestoreShelfIndex { paths, tree });
        task.progress(label, None).await;
        task.log(log_label).await;
        capture_git_output_with_input(
            &self.git_program,
            repository_path,
            arguments,
            &[],
            1024,
            input,
        )
        .await
        .map(|_| ())
        .map_err(|error| {
            error.with_code(
                GitFailureCode::OutcomeUnknown,
                "Git could not set the index for saved changes. The saved entry was retained.",
            )
        })
    }

    // Commit execution keeps the isolation options beside the repository and task context.
    #[allow(clippy::too_many_arguments)]
    pub async fn execute_commit(
        &self,
        repository_path: &Path,
        message: String,
        amend: bool,
        sign_off: bool,
        sign: bool,
        selections: Option<Vec<u8>>,
        base_head: Option<String>,
        task: TaskContext,
    ) -> Result<(), TaskFailure> {
        let _temporary_index = if let Some(patch) = selections {
            let temporary = TemporaryIndex::create()?;
            let index_env = vec![(
                OsString::from("GIT_INDEX_FILE"),
                temporary.index.as_os_str().to_owned(),
            )];
            let read_tree = base_head.map_or_else(
                || vec!["read-tree".into(), "--empty".into()],
                |head| vec!["read-tree".into(), head.into()],
            );
            run_command(
                &self.git_program,
                read_tree,
                Some("read-tree <base> (temporary commit index)".into()),
                None,
                Vec::new(),
                index_env.clone(),
                Some(repository_path),
                "Prepare selected commit index",
                task.clone(),
            )
            .await?;
            run_command(
                &self.git_program,
                ["apply".into(), "--cached".into(), "--unidiff-zero".into()].into(),
                Some("apply selected staged patch to temporary commit index".into()),
                Some(patch),
                Vec::new(),
                index_env.clone(),
                Some(repository_path),
                "Prepare selected commit index",
                task.clone(),
            )
            .await?;
            Some((temporary, index_env))
        } else {
            None
        };
        let redactions = message
            .lines()
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect();
        let mut arguments = vec!["commit".into(), "--file=-".into()];
        if amend {
            arguments.push("--amend".into());
        }
        if sign_off {
            arguments.push("--signoff".into());
        }
        if sign {
            arguments.push("-S".into());
        } else {
            arguments.push("--no-gpg-sign".into());
        }
        run_command(
            &self.git_program,
            arguments,
            Some("commit --file=-".into()),
            Some(message.into_bytes()),
            redactions,
            _temporary_index
                .as_ref()
                .map_or_else(Vec::new, |(_, env)| env.clone()),
            Some(repository_path),
            "Commit",
            task,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn execute_selection_commit(
        &self,
        repository_path: &Path,
        message: String,
        amend: bool,
        sign_off: bool,
        sign: bool,
        base_head: Option<String>,
        actions: Vec<PlannedCommitAction>,
        task: TaskContext,
    ) -> Result<SelectionCommitOutcome, TaskFailure> {
        if task.cancellation_requested() {
            return Err(TaskFailure::Cancelled);
        }
        task.progress("Preparing commit index", Some(25)).await;

        let pre_commit_index_fingerprint = read_real_index_fingerprint(repository_path);
        let temporary = TemporaryIndex::create()?;
        let temp_env = vec![(
            OsString::from("GIT_INDEX_FILE"),
            temporary.index.as_os_str().to_owned(),
        )];

        // Initialize the isolated temporary index from HEAD (or empty tree on unborn HEAD).
        let read_tree = base_head.as_ref().map_or_else(
            || vec!["read-tree".into(), "--empty".into()],
            |head| vec!["read-tree".into(), head.into()],
        );
        run_command(
            &self.git_program,
            read_tree,
            Some("read-tree <base> (temporary commit index)".into()),
            None,
            Vec::new(),
            temp_env.clone(),
            Some(repository_path),
            "Preparing commit index",
            task.clone(),
        )
        .await?;

        // Collect batched updates for the temporary index.
        let mut index_whole_paths: Vec<String> = Vec::new();
        let mut index_whole_removals: Vec<String> = Vec::new();
        let mut wt_add_paths: Vec<String> = Vec::new();
        let mut wt_remove_paths: Vec<String> = Vec::new();
        let mut patches_to_apply: Vec<Vec<u8>> = Vec::new();

        let mut reconcile_wt_whole: Vec<(String, Option<String>)> = Vec::new();
        let mut reconcile_wt_hunks: Vec<Vec<u8>> = Vec::new();
        let mut affected_paths: Vec<String> = Vec::new();

        for action in actions {
            match action {
                PlannedCommitAction::IndexWhole {
                    path,
                    original_path,
                } => {
                    affected_paths.push(path.clone());
                    index_whole_paths.push(path);
                    if let Some(orig) = original_path {
                        affected_paths.push(orig.clone());
                        index_whole_removals.push(orig);
                    }
                }
                PlannedCommitAction::WorkingTreeWhole {
                    path,
                    original_path,
                    deleted,
                } => {
                    affected_paths.push(path.clone());
                    reconcile_wt_whole.push((path.clone(), original_path.clone()));
                    if deleted {
                        wt_remove_paths.push(path);
                    } else {
                        wt_add_paths.push(path);
                    }
                    if let Some(orig) = original_path {
                        affected_paths.push(orig.clone());
                        wt_remove_paths.push(orig);
                    }
                }
                PlannedCommitAction::IndexHunks { path, patch } => {
                    affected_paths.push(path);
                    patches_to_apply.push(patch);
                }
                PlannedCommitAction::WorkingTreeHunks { path, patch } => {
                    affected_paths.push(path);
                    patches_to_apply.push(patch.clone());
                    reconcile_wt_hunks.push(patch);
                }
            }
        }
        affected_paths.sort();
        affected_paths.dedup();

        // 1. Copy exact (mode, blob) entries from real index for IndexWhole selections.
        if !index_whole_paths.is_empty() || !index_whole_removals.is_empty() {
            let mut query_paths = index_whole_paths.clone();
            query_paths.extend(index_whole_removals.iter().cloned());
            let real_entries =
                read_real_index_entries(&self.git_program, repository_path, &query_paths).await?;
            let mut index_info = Vec::new();
            for path in &index_whole_paths {
                if let Some((mode, oid)) = real_entries.get(path) {
                    index_info.extend_from_slice(format!("{mode} {oid}\t{path}\0").as_bytes());
                } else {
                    index_info.extend_from_slice(
                        format!("0 0000000000000000000000000000000000000000\t{path}\0").as_bytes(),
                    );
                }
            }
            for orig in &index_whole_removals {
                if !real_entries.contains_key(orig) {
                    index_info.extend_from_slice(
                        format!("0 0000000000000000000000000000000000000000\t{orig}\0").as_bytes(),
                    );
                }
            }
            if !index_info.is_empty() {
                run_command(
                    &self.git_program,
                    vec!["update-index".into(), "-z".into(), "--index-info".into()],
                    Some("update-index -z --index-info (temporary commit index)".into()),
                    Some(index_info),
                    Vec::new(),
                    temp_env.clone(),
                    Some(repository_path),
                    "Preparing commit index",
                    task.clone(),
                )
                .await?;
            }
        }

        // 2. Stage selected WorkingTreeWhole files into the isolated temporary index only.
        if !wt_add_paths.is_empty() {
            let input = super::index::nul_separated(wt_add_paths);
            run_command(
                &self.git_program,
                vec![
                    "--literal-pathspecs".into(),
                    "add".into(),
                    "--all".into(),
                    "--pathspec-from-file=-".into(),
                    "--pathspec-file-nul".into(),
                ],
                Some("add --all <selected working tree paths> (temporary commit index)".into()),
                Some(input),
                Vec::new(),
                temp_env.clone(),
                Some(repository_path),
                "Preparing commit index",
                task.clone(),
            )
            .await?;
        }
        if !wt_remove_paths.is_empty() {
            let mut remove_info = Vec::new();
            for path in &wt_remove_paths {
                remove_info.extend_from_slice(
                    format!("0 0000000000000000000000000000000000000000\t{path}\0").as_bytes(),
                );
            }
            run_command(
                &self.git_program,
                vec!["update-index".into(), "-z".into(), "--index-info".into()],
                Some("remove deleted paths (temporary commit index)".into()),
                Some(remove_info),
                Vec::new(),
                temp_env.clone(),
                Some(repository_path),
                "Preparing commit index",
                task.clone(),
            )
            .await?;
        }

        // 3. Apply validated hunk patches to the isolated temporary index.
        for patch in patches_to_apply {
            run_command(
                &self.git_program,
                vec!["apply".into(), "--cached".into(), "--unidiff-zero".into()],
                Some("apply selected patch (temporary commit index)".into()),
                Some(patch),
                Vec::new(),
                temp_env.clone(),
                Some(repository_path),
                "Preparing commit index",
                task.clone(),
            )
            .await?;
        }

        if task.cancellation_requested() {
            return Err(TaskFailure::Cancelled);
        }

        // 4. Execute standard `git commit` against the isolated temporary index so hooks, signing, amend, and sign-off work natively.
        task.progress("Committing", Some(55)).await;
        let expected_tree_oid = capture_git_output_args_with_env(
            &self.git_program,
            repository_path,
            vec!["write-tree".into()],
            &temp_env,
            256,
        )
        .await
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .map(|s| s.trim().to_owned());

        let redactions = message
            .lines()
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect();
        let mut arguments = vec!["commit".into(), "--file=-".into()];
        if amend {
            arguments.push("--amend".into());
        }
        if sign_off {
            arguments.push("--signoff".into());
        }
        if sign {
            arguments.push("-S".into());
        } else {
            arguments.push("--no-gpg-sign".into());
        }
        let commit_result = run_command(
            &self.git_program,
            arguments,
            Some("commit --file=-".into()),
            Some(message.into_bytes()),
            redactions,
            temp_env,
            Some(repository_path),
            "Committing",
            task.clone(),
        )
        .await;

        let after_head = read_head_oid(&self.git_program, repository_path).await;
        if let Err(commit_err) = commit_result {
            // Check whether HEAD actually moved to our commit (e.g. post-commit hook failed after creating commit).
            let head_moved = after_head.is_some() && after_head != base_head;
            if !head_moved {
                return Err(commit_err);
            }
            // Verify the new HEAD's tree matches what we prepared so an external HEAD change is never misattributed.
            let new_oid = after_head.as_deref().unwrap_or_default();
            let actual_tree =
                read_commit_tree_oid(&self.git_program, repository_path, new_oid).await;
            if expected_tree_oid.is_none() || actual_tree != expected_tree_oid {
                return Err(TaskFailure::diagnosed(
                    GitFailureCode::OutcomeUnknown,
                    "Repository HEAD changed unexpectedly during commit. Refresh repository status before retrying.",
                ));
            }
        }

        let new_head = after_head.ok_or_else(|| {
            TaskFailure::diagnosed(
                GitFailureCode::OutcomeUnknown,
                "Commit completed but HEAD could not be verified.",
            )
        })?;

        // 5. Reconcile real `.git/index` ONLY for workingTree actions; unselected staged entries remain intact.
        let needs_reconcile = !reconcile_wt_whole.is_empty() || !reconcile_wt_hunks.is_empty();
        if needs_reconcile {
            task.progress("Reconciling index", Some(80)).await;
            super::index::wait_for_index_lock(repository_path).await;

            // Detect external concurrent modification of the real index before mutating it.
            let current_index_fingerprint = read_real_index_fingerprint(repository_path);
            if current_index_fingerprint != pre_commit_index_fingerprint {
                let short_oid = &new_head[..new_head.len().min(8)];
                return Err(TaskFailure::diagnosed(
                    GitFailureCode::OutcomeUnknown,
                    format!(
                        "Commit {short_oid} was created, but the Git index changed externally during commit. Refresh repository status before committing again."
                    ),
                ));
            }

            if !reconcile_wt_whole.is_empty() {
                let mut query_paths: Vec<String> = Vec::new();
                for (path, orig) in &reconcile_wt_whole {
                    query_paths.push(path.clone());
                    if let Some(orig) = orig {
                        query_paths.push(orig.clone());
                    }
                }
                let head_entries =
                    read_tree_entries(&self.git_program, repository_path, &new_head, &query_paths)
                        .await
                        .map_err(|_| reconcile_failure(&new_head))?;

                let mut update_info = Vec::new();
                for (path, orig) in &reconcile_wt_whole {
                    if let Some((mode, oid)) = head_entries.get(path) {
                        update_info.extend_from_slice(format!("{mode} {oid}\t{path}\0").as_bytes());
                    } else {
                        update_info.extend_from_slice(
                            format!("0 0000000000000000000000000000000000000000\t{path}\0")
                                .as_bytes(),
                        );
                    }
                    if let Some(orig) = orig {
                        if !head_entries.contains_key(orig) {
                            update_info.extend_from_slice(
                                format!("0 0000000000000000000000000000000000000000\t{orig}\0")
                                    .as_bytes(),
                            );
                        }
                    }
                }
                if !update_info.is_empty() {
                    run_command(
                        &self.git_program,
                        vec!["update-index".into(), "-z".into(), "--index-info".into()],
                        Some("reconcile real index with committed paths".into()),
                        Some(update_info),
                        Vec::new(),
                        Vec::new(),
                        Some(repository_path),
                        "Reconciling index",
                        task.clone(),
                    )
                    .await
                    .map_err(|_| reconcile_failure(&new_head))?;
                }
            }

            for patch in reconcile_wt_hunks {
                run_command(
                    &self.git_program,
                    vec!["apply".into(), "--cached".into(), "--unidiff-zero".into()],
                    Some("reconcile real index with committed hunks".into()),
                    Some(patch),
                    Vec::new(),
                    Vec::new(),
                    Some(repository_path),
                    "Reconciling index",
                    task.clone(),
                )
                .await
                .map_err(|_| reconcile_failure(&new_head))?;
            }

            // Refresh stat cache in real index (exit code 1 simply means modified files exist).
            let _ = capture_git_output_args(
                &self.git_program,
                repository_path,
                vec!["update-index".into(), "--refresh".into(), "-q".into()],
                4096,
            )
            .await;
        }

        Ok(SelectionCommitOutcome {
            commit_oid: new_head,
            affected_paths,
            needs_full_resync: false,
        })
    }
}

pub(crate) enum PlannedCommitAction {
    IndexWhole {
        path: String,
        original_path: Option<String>,
    },
    WorkingTreeWhole {
        path: String,
        original_path: Option<String>,
        deleted: bool,
    },
    IndexHunks {
        path: String,
        patch: Vec<u8>,
    },
    WorkingTreeHunks {
        path: String,
        patch: Vec<u8>,
    },
}

pub(crate) struct SelectionCommitOutcome {
    pub(crate) commit_oid: String,
    pub(crate) affected_paths: Vec<String>,
    pub(crate) needs_full_resync: bool,
}

fn reconcile_failure(commit_oid: &str) -> TaskFailure {
    let short_oid = &commit_oid[..commit_oid.len().min(8)];
    TaskFailure::diagnosed(
        GitFailureCode::OutcomeUnknown,
        format!(
            "Commit {short_oid} was created, but reconciling the Git index failed. Refresh repository status before retrying."
        ),
    )
}

fn read_real_index_fingerprint(repository_path: &Path) -> Option<[u8; 32]> {
    use sha2::{Digest, Sha256};
    let index_path = super::index::git_dir(repository_path)?.join("index");
    let bytes = std::fs::read(index_path).ok()?;
    let digest = Sha256::digest(&bytes);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Some(out)
}

async fn read_head_oid(git_program: &str, repository_path: &Path) -> Option<String> {
    let bytes = capture_git_output_args(
        git_program,
        repository_path,
        vec!["rev-parse".into(), "--verify".into(), "HEAD".into()],
        256,
    )
    .await
    .ok()?;
    let oid = String::from_utf8(bytes).ok()?.trim().to_owned();
    (!oid.is_empty()).then_some(oid)
}

async fn read_commit_tree_oid(
    git_program: &str,
    repository_path: &Path,
    commit_oid: &str,
) -> Option<String> {
    let bytes = capture_git_output_args(
        git_program,
        repository_path,
        vec![
            "rev-parse".into(),
            "--verify".into(),
            format!("{commit_oid}^{{tree}}").into(),
        ],
        256,
    )
    .await
    .ok()?;
    let oid = String::from_utf8(bytes).ok()?.trim().to_owned();
    (!oid.is_empty()).then_some(oid)
}

async fn read_real_index_entries(
    git_program: &str,
    repository_path: &Path,
    paths: &[String],
) -> Result<std::collections::HashMap<String, (String, String)>, TaskFailure> {
    let mut entries = std::collections::HashMap::new();
    for chunk in paths.chunks(200) {
        let mut args: Vec<OsString> = vec![
            "--literal-pathspecs".into(),
            "ls-files".into(),
            "--stage".into(),
            "-z".into(),
            "--".into(),
        ];
        args.extend(chunk.iter().map(OsString::from));
        let output =
            capture_git_output_args(git_program, repository_path, args, 8 * 1024 * 1024).await?;
        for record in output.split(|&b| b == 0).filter(|r| !r.is_empty()) {
            let Some(tab) = record.iter().position(|&b| b == b'\t') else {
                continue;
            };
            let meta = std::str::from_utf8(&record[..tab]).unwrap_or_default();
            let path = String::from_utf8_lossy(&record[tab + 1..]).into_owned();
            let mut parts = meta.split_whitespace();
            let (Some(mode), Some(oid), Some(stage)) = (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if stage == "0" {
                entries.insert(path, (mode.to_owned(), oid.to_owned()));
            }
        }
    }
    Ok(entries)
}

async fn read_tree_entries(
    git_program: &str,
    repository_path: &Path,
    tree_ish: &str,
    paths: &[String],
) -> Result<std::collections::HashMap<String, (String, String)>, TaskFailure> {
    let mut entries = std::collections::HashMap::new();
    for chunk in paths.chunks(200) {
        let mut args: Vec<OsString> = vec![
            "--literal-pathspecs".into(),
            "ls-tree".into(),
            "-z".into(),
            tree_ish.into(),
            "--".into(),
        ];
        args.extend(chunk.iter().map(OsString::from));
        let output =
            capture_git_output_args(git_program, repository_path, args, 8 * 1024 * 1024).await?;
        for record in output.split(|&b| b == 0).filter(|r| !r.is_empty()) {
            let Some(tab) = record.iter().position(|&b| b == b'\t') else {
                continue;
            };
            let meta = std::str::from_utf8(&record[..tab]).unwrap_or_default();
            let path = String::from_utf8_lossy(&record[tab + 1..]).into_owned();
            let mut parts = meta.split_whitespace();
            let (Some(mode), Some(_kind), Some(oid)) = (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            entries.insert(path, (mode.to_owned(), oid.to_owned()));
        }
    }
    Ok(entries)
}

impl RemoteCommandPort for GitCommandService {
    fn execute_fetch<'a>(
        &'a self,
        repository_path: &'a Path,
        prune: bool,
        all: bool,
        task: TaskContext,
    ) -> RemoteCommandFuture<'a> {
        Box::pin(async move {
            let operation = match (all, prune) {
                (true, true) => GitOperation::FetchAllPrune,
                (true, false) => GitOperation::FetchAll,
                (false, true) => GitOperation::FetchPrune,
                (false, false) => GitOperation::Fetch,
            };
            GitCommandService::execute(self, repository_path, operation, task).await
        })
    }

    fn execute_remote<'a>(
        &'a self,
        repository_path: &'a Path,
        operation: RemoteCommand,
        task: TaskContext,
    ) -> RemoteCommandFuture<'a> {
        Box::pin(async move {
            GitCommandService::execute_remote(self, repository_path, operation, task).await
        })
    }

    fn delete_remote_branch<'a>(
        &'a self,
        repository_path: &'a Path,
        command: RemoteBranchDeleteCommand,
        task: TaskContext,
    ) -> RemoteCommandFuture<'a> {
        Box::pin(async move {
            GitCommandService::execute_remote_branch_delete(self, repository_path, &command, task)
                .await
        })
    }

    fn pull<'a>(
        &'a self,
        repository_path: &'a Path,
        command: RemotePullCommand,
        strategy: RemotePullStrategy,
        task: TaskContext,
    ) -> RemoteCommandFuture<'a> {
        Box::pin(async move {
            GitCommandService::execute_pull(self, repository_path, &command, strategy, task).await
        })
    }

    fn push<'a>(
        &'a self,
        repository_path: &'a Path,
        command: RemotePushCommand,
        force_with_lease: bool,
        task: TaskContext,
    ) -> RemoteCommandFuture<'a> {
        Box::pin(async move {
            GitCommandService::execute_push(self, repository_path, &command, force_with_lease, task)
                .await
        })
    }
}

impl RemotePullRecoveryPort for GitCommandService {
    fn is_am_rebase<'a>(&'a self, repository_path: &'a Path) -> RemotePullRecoveryFuture<'a, bool> {
        Box::pin(async move {
            let output = capture_git_output(
                &self.git_program,
                repository_path,
                ["rev-parse", "--git-path", "rebase-apply"],
                4096,
            )
            .await
            .map_err(|_| WorkflowError::GitFailed)?;
            let path = std::str::from_utf8(&output).map_err(|_| WorkflowError::GitFailed)?;
            let path = PathBuf::from(path.trim());
            let path = if path.is_absolute() {
                path
            } else {
                repository_path.join(path)
            };
            match tokio::fs::metadata(path).await {
                Ok(metadata) => Ok(metadata.is_dir()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
                Err(_) => Err(WorkflowError::GitFailed),
            }
        })
    }

    fn abort_rebase<'a>(
        &'a self,
        repository_path: &'a Path,
        am_rebase: bool,
    ) -> RemotePullRecoveryFuture<'a, ()> {
        Box::pin(async move {
            let arguments = if am_rebase {
                vec!["am".into(), "--abort".into()]
            } else {
                vec!["rebase".into(), "--abort".into()]
            };
            capture_git_output_args(&self.git_program, repository_path, arguments, 1024)
                .await
                .map(|_| ())
                .map_err(|_| WorkflowError::GitFailed)
        })
    }

    fn read_branch_oid<'a>(
        &'a self,
        repository_path: &'a Path,
        branch: &'a str,
    ) -> RemotePullRecoveryFuture<'a, String> {
        Box::pin(async move {
            let output = capture_git_output_args(
                &self.git_program,
                repository_path,
                vec![
                    "rev-parse".into(),
                    "--verify".into(),
                    format!("refs/heads/{branch}").into(),
                ],
                1024,
            )
            .await
            .map_err(|_| WorkflowError::GitFailed)?;
            std::str::from_utf8(&output)
                .map(str::trim)
                .map(str::to_owned)
                .map_err(|_| WorkflowError::GitFailed)
        })
    }

    fn read_current_branch<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> RemotePullRecoveryFuture<'a, String> {
        Box::pin(async move {
            let output = capture_git_output(
                &self.git_program,
                repository_path,
                ["branch", "--show-current"],
                1024,
            )
            .await
            .map_err(|_| WorkflowError::GitFailed)?;
            std::str::from_utf8(&output)
                .map(str::trim)
                .map(str::to_owned)
                .map_err(|_| WorkflowError::GitFailed)
        })
    }

    fn switch_branch<'a>(
        &'a self,
        repository_path: &'a Path,
        branch: &'a str,
    ) -> RemotePullRecoveryFuture<'a, ()> {
        Box::pin(async move {
            capture_git_output_args(
                &self.git_program,
                repository_path,
                vec!["switch".into(), "--".into(), branch.into()],
                1024,
            )
            .await
            .map(|_| ())
            .map_err(|_| WorkflowError::GitFailed)
        })
    }

    fn read_index_tree<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> RemotePullRecoveryFuture<'a, String> {
        Box::pin(async move {
            let output =
                capture_git_output(&self.git_program, repository_path, ["write-tree"], 1024)
                    .await
                    .map_err(|_| WorkflowError::GitFailed)?;
            std::str::from_utf8(&output)
                .map(str::trim)
                .map(str::to_owned)
                .map_err(|_| WorkflowError::GitFailed)
        })
    }

    fn read_merge_tree<'a>(
        &'a self,
        repository_path: &'a Path,
        local_oid: &'a str,
        tracking_oid: &'a str,
    ) -> RemotePullRecoveryFuture<'a, String> {
        Box::pin(async move {
            pull_merge_index_tree(&self.git_program, repository_path, local_oid, tracking_oid)
                .await
                .map_err(|_| WorkflowError::GitFailed)
        })
    }

    fn reset_merge<'a>(
        &'a self,
        repository_path: &'a Path,
        local_oid: &'a str,
    ) -> RemotePullRecoveryFuture<'a, ()> {
        Box::pin(async move {
            capture_git_output_args(
                &self.git_program,
                repository_path,
                vec!["reset".into(), "--merge".into(), local_oid.into()],
                1024,
            )
            .await
            .map(|_| ())
            .map_err(|_| WorkflowError::GitFailed)
        })
    }

    fn has_staged_changes<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> RemotePullRecoveryFuture<'a, bool> {
        Box::pin(async move {
            capture_git_output(
                &self.git_program,
                repository_path,
                ["diff", "--cached", "--name-only", "-z"],
                2 * 1024 * 1024,
            )
            .await
            .map(|paths| !paths.is_empty())
            .map_err(|_| WorkflowError::GitFailed)
        })
    }
}

impl RemotePreflightReadPort for GitCommandService {
    fn resolve_target<'a>(
        &'a self,
        repository_path: &'a Path,
        target: &'a str,
    ) -> RemotePreflightFuture<'a, String> {
        Box::pin(
            async move { GitReadPort::resolve_commit_target(self, repository_path, target).await },
        )
    }

    fn read_head<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> RemotePreflightFuture<'a, Option<String>> {
        Box::pin(async move { GitReadPort::read_head_oid(self, repository_path).await })
    }

    fn compare_delete_impact<'a>(
        &'a self,
        repository_path: &'a Path,
        current_head_oid: Option<&'a str>,
        target_oid: &'a str,
    ) -> RemotePreflightFuture<'a, WorkflowRemoteBranchComparison> {
        Box::pin(async move {
            GitReadPort::compare_remote_branch_delete(
                self,
                repository_path,
                current_head_oid,
                target_oid,
            )
            .await
        })
    }

    fn read_worktree<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> RemotePreflightFuture<'a, WorkflowState> {
        Box::pin(async move { GitReadPort::read_worktree_state(self, repository_path).await })
    }

    fn read_pull_state<'a>(
        &'a self,
        repository_path: &'a Path,
        local_branch: &'a str,
    ) -> RemotePreflightFuture<'a, crate::domain::remote::RemotePullState> {
        Box::pin(async move {
            let branch_git = super::refs::GitBranchAdapter;
            let remote_git = super::remote::GitRemoteAdapter;
            if !crate::domain::branch::is_branch_name_syntactically_valid(local_branch)
                || !branch_git
                    .validate_name(repository_path, local_branch)
                    .await
                    .map_err(map_remote_git_workflow_error)?
            {
                return Err(WorkflowError::InvalidTarget);
            }
            let upstream = remote_git
                .read_branch_upstream(repository_path, local_branch)
                .await
                .map_err(map_remote_git_workflow_error)?;
            if upstream.remote_name.is_empty()
                || upstream.remote_name == "."
                || !crate::domain::remote::is_remote_name_syntactically_valid(&upstream.remote_name)
                || !upstream.remote_ref.starts_with("refs/heads/")
            {
                return Err(WorkflowError::InvalidTarget);
            }
            if !remote_git
                .validate_name(repository_path, &upstream.remote_name)
                .await
                .map_err(map_remote_git_workflow_error)?
            {
                return Err(WorkflowError::InvalidTarget);
            }
            let remote_branch = upstream
                .remote_ref
                .strip_prefix("refs/heads/")
                .filter(|branch| !branch.is_empty())
                .ok_or(WorkflowError::InvalidTarget)?;
            if !crate::domain::branch::is_branch_name_syntactically_valid(remote_branch)
                || !branch_git
                    .validate_name(repository_path, remote_branch)
                    .await
                    .map_err(map_remote_git_workflow_error)?
            {
                return Err(WorkflowError::InvalidTarget);
            }
            let tracking_oid = remote_git
                .resolve_tracking_commit(repository_path, &upstream.remote_name, remote_branch)
                .await
                .map_err(map_remote_git_workflow_error)?
                .ok_or(WorkflowError::CommitNotFound)?;
            remote_git
                .compare_tracking_branch(
                    repository_path,
                    local_branch,
                    &upstream.remote_name,
                    remote_branch,
                )
                .await
                .map_err(map_remote_git_workflow_error)?;
            let worktree = GitReadPort::read_worktree_state(self, repository_path).await?;
            let has_conflicts =
                !worktree.conflicted_paths.is_empty() || worktree.omitted_conflicted_path_count > 0;
            let operation_in_progress = worktree.operation.is_some();
            Ok(crate::domain::remote::RemotePullState {
                local_oid: upstream.local_oid,
                remote_name: upstream.remote_name,
                remote_branch: remote_branch.to_owned(),
                tracking_oid,
                is_clean: worktree.dirty_paths.is_empty()
                    && !has_conflicts
                    && !operation_in_progress,
                has_conflicts,
                operation_in_progress,
            })
        })
    }
}

fn map_remote_git_workflow_error(error: crate::domain::error::GitAdapterError) -> WorkflowError {
    match error {
        crate::domain::error::GitAdapterError::Unavailable => WorkflowError::GitUnavailable,
        crate::domain::error::GitAdapterError::TimedOut => WorkflowError::TimedOut,
        crate::domain::error::GitAdapterError::OutputTooLarge => WorkflowError::TooLarge,
        crate::domain::error::GitAdapterError::Failed
        | crate::domain::error::GitAdapterError::ReferenceAlreadyExists => WorkflowError::GitFailed,
    }
}

pub(super) async fn capture_git_output<const N: usize>(
    git_program: &str,
    repository_path: &Path,
    arguments: [&str; N],
    max_bytes: usize,
) -> Result<Vec<u8>, TaskFailure> {
    capture_git_output_args(
        git_program,
        repository_path,
        arguments.into_iter().map(OsString::from).collect(),
        max_bytes,
    )
    .await
}

fn validate_tree_ids(oids: &[&str]) -> Result<(), TaskFailure> {
    if oids.iter().any(|oid| {
        !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return Err(TaskFailure::command_failed(
            "Git returned an invalid index tree ID".into(),
        ));
    }
    Ok(())
}

async fn capture_git_output_args(
    git_program: &str,
    repository_path: &Path,
    arguments: Vec<OsString>,
    max_bytes: usize,
) -> Result<Vec<u8>, TaskFailure> {
    capture_git_output_args_with_env(git_program, repository_path, arguments, &[], max_bytes).await
}

async fn capture_git_output_args_with_env(
    git_program: &str,
    repository_path: &Path,
    arguments: Vec<OsString>,
    environment: &[(OsString, OsString)],
    max_bytes: usize,
) -> Result<Vec<u8>, TaskFailure> {
    capture_git_output_with_input(
        git_program,
        repository_path,
        arguments,
        environment,
        max_bytes,
        None,
    )
    .await
}

async fn capture_git_output_with_input(
    git_program: &str,
    repository_path: &Path,
    arguments: Vec<OsString>,
    environment: &[(OsString, OsString)],
    max_bytes: usize,
    input: Option<Vec<u8>>,
) -> Result<Vec<u8>, TaskFailure> {
    // The index snapshots captured here include `write-tree`, which takes the index lock: give an outside holder a moment.
    if super::index::changes_index(&arguments) {
        super::index::wait_for_index_lock(repository_path).await;
    }
    let capture =
        async {
            let mut command = Command::new(git_program);
            super::process::apply_git_process_defaults(&mut command);
            command
                .args(arguments)
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("GCM_INTERACTIVE", "never")
                .envs(environment.iter().cloned())
                .env("GIT_NO_LAZY_FETCH", "1")
                .stdin(if input.is_some() {
                    std::process::Stdio::piped()
                } else {
                    std::process::Stdio::null()
                })
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true)
                .current_dir(repository_path);
            let mut child = command.spawn().map_err(|_| {
                TaskFailure::diagnosed(GitFailureCode::GitUnavailable, "Git could not be started")
            })?;
            let stdout = child.stdout.take().ok_or_else(|| {
                TaskFailure::command_failed("Git output could not be read".into())
            })?;
            let mut output = Vec::new();
            let mut stdout = stdout.take(max_bytes.saturating_add(1) as u64);
            let stdin = child.stdin.take();
            let (read, wrote) = tokio::join!(stdout.read_to_end(&mut output), async move {
                if let (Some(mut stdin), Some(input)) = (stdin, input) {
                    stdin.write_all(&input).await?;
                }
                Ok::<(), std::io::Error>(())
            });
            if read.is_err() || wrote.is_err() || output.len() > max_bytes {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(TaskFailure::command_failed(if output.len() > max_bytes {
                    "The staging change is too large to keep an undo patch for".into()
                } else {
                    "Git output could not be read".into()
                }));
            }
            let status = child.wait().await.map_err(|_| {
                TaskFailure::command_failed("Git process ended unexpectedly".into())
            })?;
            finish_status(status)?;
            Ok(output)
        };
    tokio::time::timeout(Duration::from_secs(30), capture)
        .await
        .map_err(|_| {
            TaskFailure::command_failed("Git index snapshot exceeded its 30-second deadline".into())
        })?
}

async fn workflow_command_result(
    git_program: &str,
    repository_path: &Path,
    result: Result<(), TaskFailure>,
) -> Result<(), TaskFailure> {
    if result.is_ok() {
        return result;
    }
    let failure = result.expect_err("success returned above");
    match status::read_worktree_state(git_program, repository_path).await {
        Ok(state)
            if state.operation.is_some()
                || !state.conflicted_paths.is_empty()
                || state.omitted_conflicted_path_count > 0 =>
        {
            let code =
                if state.conflicted_paths.is_empty() && state.omitted_conflicted_path_count == 0 {
                    GitFailureCode::GitOperationPaused
                } else {
                    GitFailureCode::HistoryConflict
                };
            let operation = state
                .operation
                .unwrap_or(crate::domain::workflow::WorkflowOperation::ResolveConflicts);
            let operation_name = match operation {
                crate::domain::workflow::WorkflowOperation::Merge => "Merge",
                crate::domain::workflow::WorkflowOperation::CherryPick => "Cherry-pick",
                crate::domain::workflow::WorkflowOperation::Revert => "Revert",
                crate::domain::workflow::WorkflowOperation::Rebase => "Rebase",
                crate::domain::workflow::WorkflowOperation::ShelfApply => "Shelf apply",
                crate::domain::workflow::WorkflowOperation::ResolveConflicts => "Resolve conflicts",
            };
            let empty_sequencer_pause = matches!(
                operation,
                crate::domain::workflow::WorkflowOperation::CherryPick
                    | crate::domain::workflow::WorkflowOperation::Revert
            ) && state.conflicted_paths.is_empty()
                && state.omitted_conflicted_path_count == 0
                && state.dirty_paths.is_empty()
                && state.omitted_dirty_path_count == 0;
            let message = if empty_sequencer_pause {
                format!(
                    "{operation_name} produced no changes to apply. Skip or abort the paused operation from Task Center."
                )
            } else {
                format!(
                    "{operation_name} stopped with an unresolved Git operation. Resolve the listed files, then continue or abort it."
                )
            };
            Err(failure.with_code(code, message))
        }
        Ok(_) => Err(failure),
        Err(_) => Err(failure.with_code(GitFailureCode::OutcomeUnknown,
            "Git stopped, but repository state could not be verified. Inspect repository state before retrying.")),
    }
}

fn askpass_environment(
    account_selections: &AccountSelections,
) -> Result<Vec<(OsString, OsString)>, TaskFailure> {
    let executable = std::env::current_exe().map_err(|_| {
        TaskFailure::command_failed("The Git credential helper could not be located".into())
    })?;
    let mut environment = vec![
        (OsString::from("GIT_ASKPASS"), executable.into_os_string()),
        (
            OsString::from("GIT_ASKPASS_REQUIRE"),
            OsString::from("force"),
        ),
        (OsString::from("GITCREST_GIT_ASKPASS"), OsString::from("1")),
    ];
    environment.extend(account_environment(account_selections));
    Ok(environment)
}

/// Tells askpass which signed-in account answers for each host. Git consults credential helpers
/// before askpass, so a configured helper such as Git Credential Manager would otherwise answer for
/// these hosts with whatever it has stored; an empty URL-scoped `credential.helper` clears the
/// helper list for that host only.
fn account_environment(account_selections: &AccountSelections) -> Vec<(OsString, OsString)> {
    let Some(selections) = account_selections.env_value() else {
        return Vec::new();
    };
    let hosts = account_selections.hosts();
    let mut environment = vec![
        (
            OsString::from(ASKPASS_ACCOUNTS_ENV),
            OsString::from(selections),
        ),
        (
            OsString::from("GIT_CONFIG_COUNT"),
            OsString::from(hosts.len().to_string()),
        ),
    ];
    for (index, host) in hosts.iter().enumerate() {
        environment.push((
            OsString::from(format!("GIT_CONFIG_KEY_{index}")),
            OsString::from(format!("credential.https://{host}.helper")),
        ));
        environment.push((
            OsString::from(format!("GIT_CONFIG_VALUE_{index}")),
            OsString::new(),
        ));
    }
    environment
}

struct TemporaryIndex {
    directory: std::path::PathBuf,
    index: std::path::PathBuf,
}

impl TemporaryIndex {
    fn create() -> Result<Self, TaskFailure> {
        let parent = std::env::temp_dir();
        for _ in 0..10 {
            let directory = parent.join(format!(
                "gitcrest-commit-index-{}-{}",
                std::process::id(),
                NEXT_TEMP_INDEX.fetch_add(1, Ordering::Relaxed)
            ));
            match std::fs::create_dir(&directory) {
                Ok(()) => {
                    let index = directory.join("index");
                    return Ok(Self { directory, index });
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => break,
            }
        }
        Err(TaskFailure::command_failed(
            "A temporary Git index could not be created".into(),
        ))
    }
}

async fn pull_merge_index_tree(
    git_program: &str,
    repository_path: &Path,
    local_oid: &str,
    tracking_oid: &str,
) -> Result<String, TaskFailure> {
    let base = capture_git_output_args(
        git_program,
        repository_path,
        vec!["merge-base".into(), local_oid.into(), tracking_oid.into()],
        1024,
    )
    .await?;
    let base = std::str::from_utf8(&base)
        .map_err(|_| {
            TaskFailure::diagnosed(
                GitFailureCode::OutcomeUnknown,
                pull_cancel_outcome_unknown(),
            )
        })?
        .trim();
    if base.is_empty() {
        return Err(TaskFailure::diagnosed(
            GitFailureCode::OutcomeUnknown,
            pull_cancel_outcome_unknown(),
        ));
    }

    let temporary_index = TemporaryIndex::create()?;
    capture_git_output_args(
        git_program,
        repository_path,
        vec![
            "read-tree".into(),
            "-m".into(),
            format!("--index-output={}", temporary_index.index.display()).into(),
            base.into(),
            local_oid.into(),
            tracking_oid.into(),
        ],
        1024,
    )
    .await?;
    let index_environment = [(
        OsString::from("GIT_INDEX_FILE"),
        temporary_index.index.as_os_str().to_owned(),
    )];
    let tree = capture_git_output_args_with_env(
        git_program,
        repository_path,
        vec!["write-tree".into()],
        &index_environment,
        1024,
    )
    .await?;
    std::str::from_utf8(&tree)
        .map(str::trim)
        .map(str::to_owned)
        .map_err(|_| {
            TaskFailure::diagnosed(
                GitFailureCode::OutcomeUnknown,
                pull_cancel_outcome_unknown(),
            )
        })
}

impl Drop for TemporaryIndex {
    fn drop(&mut self) {
        if let Ok(entries) = std::fs::read_dir(&self.directory) {
            for entry in entries.flatten() {
                if entry
                    .file_type()
                    .is_ok_and(|kind| kind.is_file() || kind.is_symlink())
                {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        let _ = std::fs::remove_dir(&self.directory);
    }
}

struct TemporaryRebasePlan {
    directory: std::path::PathBuf,
    todo_file: std::path::PathBuf,
}

impl TemporaryRebasePlan {
    fn create(
        execution: &crate::domain::workflow::RebaseExecutionPlan,
    ) -> Result<Self, TaskFailure> {
        let parent = std::env::temp_dir();
        let directory = (0..10)
            .find_map(|_| {
                let directory = parent.join(format!(
                    "gitcrest-rebase-todo-{}-{}",
                    std::process::id(),
                    NEXT_TEMP_REBASE.fetch_add(1, Ordering::Relaxed)
                ));
                match std::fs::create_dir(&directory) {
                    Ok(()) => Some(directory),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => None,
                    Err(_) => None,
                }
            })
            .ok_or_else(|| {
                TaskFailure::command_failed("A temporary rebase plan could not be created".into())
            })?;
        let plan = Self {
            todo_file: directory.join("todo"),
            directory,
        };
        let subjects = execution
            .commits
            .iter()
            .map(|commit| (commit.oid.as_str(), commit.subject.as_str()))
            .collect::<std::collections::HashMap<_, _>>();
        let mut lines = Vec::new();
        for (index, item) in execution.todo.iter().enumerate() {
            let subject = subjects.get(item.oid.as_str()).ok_or_else(|| {
                TaskFailure::command_failed(
                    "The reviewed rebase todo no longer matches its preview".into(),
                )
            })?;
            if item.action == crate::domain::workflow::RebaseAction::Reword {
                let message_path = plan.directory.join(format!("message-{index}"));
                std::fs::write(
                    &message_path,
                    item.message.as_deref().unwrap_or_default().as_bytes(),
                )
                .map_err(|_| {
                    TaskFailure::command_failed("A reword message could not be prepared".into())
                })?;
                lines.push(format!("pick {} {}", item.oid, subject));
                lines.push(format!(
                    "exec git commit --amend --file {}",
                    shell_quote_path(&message_path)?
                ));
            } else {
                lines.push(format!(
                    "{} {} {}",
                    item.action.git_keyword(),
                    item.oid,
                    subject
                ));
            }
        }
        std::fs::write(&plan.todo_file, lines.join("\n") + "\n").map_err(|_| {
            TaskFailure::command_failed("The reviewed rebase todo could not be prepared".into())
        })?;
        Ok(plan)
    }
}

impl Drop for TemporaryRebasePlan {
    fn drop(&mut self) {
        if let Ok(entries) = std::fs::read_dir(&self.directory) {
            for entry in entries.flatten() {
                if entry
                    .file_type()
                    .is_ok_and(|kind| kind.is_file() || kind.is_symlink())
                {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        let _ = std::fs::remove_dir(&self.directory);
    }
}

fn shell_quote_path(path: &Path) -> Result<String, TaskFailure> {
    let path = path
        .to_str()
        .ok_or_else(|| {
            TaskFailure::command_failed("A temporary rebase path could not be encoded".into())
        })?
        .replace('\\', "/");
    Ok(format!("'{}'", path.replace('\'', "'\\''")))
}

fn pull_cancel_outcome_unknown() -> String {
    "Pull cancellation outcome could not be verified. Inspect repository state before retrying."
        .into()
}

// Git command execution carries process, logging, cancellation, and repository context together.
#[allow(clippy::too_many_arguments)]
async fn run_command(
    git_program: &str,
    arguments: Vec<OsString>,
    log_label: Option<String>,
    input: Option<Vec<u8>>,
    redactions: Vec<String>,
    environment: Vec<(OsString, OsString)>,
    working_directory: Option<&Path>,
    label: &str,
    mut task: TaskContext,
) -> Result<(), TaskFailure> {
    // Any Git command that writes the index fails at once if an outside process holds its lock, so give that process
    // a short, bounded chance to finish first. GitCrest's own writers are serialized and never hold it here.
    if let Some(directory) = working_directory {
        if super::index::changes_index(&arguments) {
            super::index::wait_for_index_lock(directory).await;
        }
    }
    task.progress(label, None).await;
    let rendered_args = log_label.unwrap_or_else(|| {
        arguments
            .iter()
            .map(|argument| argument.to_string_lossy())
            .collect::<Vec<_>>()
            .join(" ")
    });
    task.log(format!("git {rendered_args}")).await;

    let mut command = Command::new(git_program);
    super::process::apply_git_process_defaults(&mut command);
    command
        .args(&arguments)
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .env("LANGUAGE", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .envs(environment)
        .stdin(if input.is_some() {
            std::process::Stdio::piped()
        } else {
            std::process::Stdio::null()
        })
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    if let Some(working_directory) = working_directory {
        command.current_dir(working_directory);
    }
    #[cfg(unix)]
    command.as_std_mut().process_group(0);
    let mut child = command.spawn().map_err(|_| {
        TaskFailure::diagnosed(GitFailureCode::GitUnavailable, "Git could not be started")
    })?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdin_writer = if let Some(input) = input {
        child
            .stdin
            .take()
            .map(|mut stdin| tokio::spawn(async move { stdin.write_all(&input).await }))
    } else {
        None
    };
    let (activity_sender, mut activity) = watch::channel(Instant::now());
    let kind = CommandKind::from_arguments(&arguments);
    let stdout_reader = stdout.map(|stream| {
        read_task_output(
            stream,
            task.clone(),
            activity_sender.clone(),
            redactions.clone(),
            kind,
            false,
        )
    });
    let stderr_reader = stderr.map(|stream| {
        read_task_output(
            stream,
            task.clone(),
            activity_sender.clone(),
            redactions,
            kind,
            true,
        )
    });
    let execution_deadline = Instant::now() + GIT_EXECUTION_DEADLINE;
    let mut network_deadline = Instant::now() + GIT_NETWORK_NO_PROGRESS_DEADLINE;
    let status = loop {
        tokio::select! {
            biased;
            _ = task.cancelled() => {
                terminate_process_tree(&mut child).await;
                abort_reader(stdout_reader).await;
                abort_reader(stderr_reader).await;
                abort_writer(stdin_writer).await;
                return Err(TaskFailure::Cancelled);
            }
            _ = tokio::time::sleep_until(execution_deadline) => {
                terminate_process_tree(&mut child).await;
                abort_reader(stdout_reader).await;
                abort_reader(stderr_reader).await;
                abort_writer(stdin_writer).await;
                return Err(TaskFailure::diagnosed(GitFailureCode::TimedOut, "Git operation exceeded its two-hour execution deadline. Inspect repository state before retrying."));
            }
            _ = tokio::time::sleep_until(network_deadline) => {
                terminate_process_tree(&mut child).await;
                abort_reader(stdout_reader).await;
                abort_reader(stderr_reader).await;
                abort_writer(stdin_writer).await;
                return Err(TaskFailure::diagnosed(GitFailureCode::TimedOut, "Git operation made no progress before the five-minute timeout. Inspect repository state before retrying."));
            }
            changed = activity.changed() => {
                if changed.is_ok() {
                    network_deadline = *activity.borrow() + GIT_NETWORK_NO_PROGRESS_DEADLINE;
                }
            }
            result = child.wait() => {
                match result {
                    Ok(status) => break status,
                    Err(_) => {
                        terminate_process_tree(&mut child).await;
                        abort_reader(stdout_reader).await;
                        abort_reader(stderr_reader).await;
                        abort_writer(stdin_writer).await;
                        return Err(TaskFailure::diagnosed(GitFailureCode::OutcomeUnknown, "Git process ended unexpectedly. Inspect repository state before retrying."));
                    }
                }
            }
        }
    };
    let input_failed = if let Some(mut writer) = stdin_writer {
        match tokio::time::timeout(Duration::from_secs(2), &mut writer).await {
            Ok(result) => !matches!(result, Ok(Ok(()))),
            Err(_) => {
                writer.abort();
                let _ = writer.await;
                true
            }
        }
    } else {
        false
    };
    let stdout = await_reader(stdout_reader).await;
    let stderr = await_reader(stderr_reader).await;
    let truncated = stdout.truncated || stderr.truncated || stdout.incomplete || stderr.incomplete;
    if input_failed || stdout.incomplete || stderr.incomplete {
        return Err(TaskFailure::Diagnosed {
            failure: GitCommandFailure { code: GitFailureCode::OutcomeUnknown, exit_code: status.code(), diagnostics_truncated: truncated },
            message: "Git command output or patch delivery could not be confirmed. Inspect repository state before retrying.".into(),
        });
    }
    if status.success() {
        if arguments.first().is_some_and(|command| {
            matches!(
                command.to_str(),
                Some("commit" | "merge" | "pull" | "rebase" | "reset" | "cherry-pick" | "revert")
            )
        }) {
            if let Some(directory) = working_directory {
                let directory = directory.to_path_buf();
                let branch = tokio::task::spawn_blocking(move || {
                    let repository = git2::Repository::open(directory).ok()?;
                    let head = repository.head().ok()?;
                    head.is_branch()
                        .then(|| head.name().map(str::to_owned))
                        .flatten()
                })
                .await
                .ok()
                .flatten();
                if let Some(branch) = branch {
                    task.record_branch_activity(vec![branch]).await;
                }
            }
        }
        Ok(())
    } else {
        Err(TaskFailure::Diagnosed {
            failure: GitCommandFailure {
                code: stderr.failure_code.or(stdout.failure_code).unwrap_or(
                    if status.code().is_none() {
                        GitFailureCode::OutcomeUnknown
                    } else {
                        GitFailureCode::CommandFailed
                    },
                ),
                exit_code: status.code(),
                diagnostics_truncated: truncated,
            },
            message: format!(
                "Git command failed with exit code {}",
                status
                    .code()
                    .map_or_else(|| "unknown".into(), |code| code.to_string())
            ),
        })
    }
}

fn finish_status(status: ExitStatus) -> Result<(), TaskFailure> {
    if status.success() {
        Ok(())
    } else {
        Err(TaskFailure::Diagnosed {
            failure: GitCommandFailure {
                code: if status.code().is_some() {
                    GitFailureCode::CommandFailed
                } else {
                    GitFailureCode::OutcomeUnknown
                },
                exit_code: status.code(),
                diagnostics_truncated: false,
            },
            message: format!(
                "Git command failed with exit code {}",
                status
                    .code()
                    .map_or_else(|| "unknown".into(), |code| code.to_string())
            ),
        })
    }
}

fn read_task_output<R>(
    stream: R,
    task: TaskContext,
    activity: watch::Sender<Instant>,
    redactions: Vec<String>,
    kind: CommandKind,
    diagnose: bool,
) -> JoinHandle<OutputDiagnostics>
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        const MAX_RECORD_BYTES: usize = 16 * 1024;
        let mut redactions = redactions
            .iter()
            .flat_map(|secret| secret.split(['\r', '\n']))
            .filter(|secret| !secret.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>();
        redactions.sort_unstable();
        redactions.dedup();
        // A formatter can itself abbreviate a private value before we receive the record.
        let suppress_private_output = redactions
            .iter()
            .any(|secret| secret.len() > MAX_RECORD_BYTES);
        let mut stream = stream;
        let mut diagnostics = OutputDiagnostics::default();
        let mut chunk = [0_u8; 8192];
        let mut record = Vec::with_capacity(MAX_RECORD_BYTES);
        let mut record_truncated = false;
        loop {
            let count = match stream.read(&mut chunk).await {
                Ok(0) => break,
                Ok(count) => count,
                Err(_) => {
                    diagnostics.incomplete = true;
                    break;
                }
            };
            activity.send_replace(Instant::now());
            for byte in &chunk[..count] {
                if matches!(*byte, b'\r' | b'\n') {
                    report_output_record(
                        &record,
                        &task,
                        &redactions,
                        kind,
                        diagnose,
                        &mut diagnostics,
                        record_truncated || suppress_private_output,
                    )
                    .await;
                    record.clear();
                    record_truncated = false;
                } else if record.len() < MAX_RECORD_BYTES {
                    record.push(*byte);
                } else {
                    diagnostics.truncated = true;
                    record_truncated = true;
                }
            }
        }
        report_output_record(
            &record,
            &task,
            &redactions,
            kind,
            diagnose,
            &mut diagnostics,
            record_truncated || suppress_private_output,
        )
        .await;
        diagnostics
    })
}

async fn report_output_record(
    record: &[u8],
    task: &TaskContext,
    redactions: &[String],
    kind: CommandKind,
    diagnose: bool,
    diagnostics: &mut OutputDiagnostics,
    suppress_output: bool,
) {
    if record.is_empty() {
        return;
    }
    if diagnose {
        diagnostics.observe(kind, record);
    } else if kind == CommandKind::Push {
        diagnostics.observe_push_status(record);
    }
    if suppress_output {
        task.log("[Git output omitted: record too large to retain or safely redact]")
            .await;
        return;
    }
    let Ok(line) = std::str::from_utf8(record) else {
        diagnostics.truncated = true;
        task.log("[Git output omitted: text encoding could not be safely redacted]")
            .await;
        return;
    };
    if let Some(progress) = parse_progress(line) {
        task.progress(progress_phase(line), Some(progress)).await;
    }
    task.log(redact_output_record(line, redactions)).await;
}

/// Mask only original input; repeated patterns must not expand replacement markers recursively.
fn redact_output_record(line: &str, redactions: &[String]) -> String {
    if redactions.is_empty() {
        return line.to_owned();
    }
    let mut masked = vec![false; line.len()];
    for secret in redactions.iter().filter(|secret| !secret.is_empty()) {
        for (start, value) in line.match_indices(secret.as_str()) {
            masked[start..start + value.len()].fill(true);
        }
    }
    let mut output = String::new();
    let mut cursor = 0;
    while cursor < line.len() {
        let start = cursor;
        let private = masked[start];
        while cursor < line.len() && masked[cursor] == private {
            cursor += 1;
        }
        if private {
            output.push_str("[commit message]");
        } else {
            output.push_str(&line[start..cursor]);
        }
    }
    output
}

async fn await_reader(reader: Option<JoinHandle<OutputDiagnostics>>) -> OutputDiagnostics {
    if let Some(mut reader) = reader {
        match tokio::time::timeout(Duration::from_secs(2), &mut reader).await {
            Ok(Ok(diagnostics)) => return diagnostics,
            Ok(Err(_)) => {}
            Err(_) => {
                reader.abort();
                let _ = reader.await;
            }
        }
        return OutputDiagnostics {
            incomplete: true,
            ..Default::default()
        };
    }
    OutputDiagnostics::default()
}

async fn abort_writer(writer: Option<JoinHandle<std::io::Result<()>>>) {
    if let Some(writer) = writer {
        writer.abort();
        let _ = writer.await;
    }
}

pub(crate) async fn terminate_process_tree(child: &mut tokio::process::Child) {
    #[cfg(unix)]
    {
        if let Some(pid) = child.id() {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGTERM);
            }
            if tokio::time::timeout(Duration::from_secs(2), child.wait())
                .await
                .is_err()
            {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
        }
    }
    #[cfg(windows)]
    {
        if let Some(pid) = child.id() {
            let taskkill = std::env::var_os("SystemRoot")
                .map(|root| {
                    std::path::PathBuf::from(root)
                        .join("System32")
                        .join("taskkill.exe")
                })
                .unwrap_or_else(|| "taskkill.exe".into());
            let mut taskkill_cmd = Command::new(taskkill);
            super::process::apply_no_window(&mut taskkill_cmd);
            let result = taskkill_cmd
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .await;
            if !result.is_ok_and(|status| status.success()) {
                let _ = child.kill().await;
            }
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = child.kill().await;
    }
    let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
}

async fn abort_reader<T>(reader: Option<JoinHandle<T>>) {
    if let Some(reader) = reader {
        reader.abort();
        let _ = reader.await;
    }
}

fn parse_progress(line: &str) -> Option<u8> {
    let percent = line
        .split_whitespace()
        .find_map(|word| word.strip_suffix('%'))?;
    percent.parse::<u8>().ok().filter(|value| *value <= 100)
}

fn progress_phase(line: &str) -> &'static str {
    if line.contains("Writing objects") {
        "Writing objects"
    } else if line.contains("Compressing objects") {
        "Compressing objects"
    } else if line.contains("Enumerating objects") {
        "Enumerating objects"
    } else if line.contains("Resolving deltas") {
        "Resolving deltas"
    } else {
        "Receiving objects"
    }
}

#[cfg(test)]
mod tests {
    use std::{process::Command as StdCommand, time::Duration};

    use super::*;
    use crate::features::tasks::{TaskService, TaskStatus};

    #[test]
    fn hands_selected_accounts_to_askpass_and_bypasses_helpers_only_for_their_hosts() {
        let selections = AccountSelections::default();
        assert!(account_environment(&selections).is_empty());

        let github = format!("acct_{}", "a".repeat(32));
        let gitlab = format!("acct_{}", "b".repeat(32));
        selections.replace(vec![
            ("github.com".into(), github.clone()),
            ("gitlab.example.com:8443".into(), gitlab.clone()),
        ]);
        let environment: Vec<(String, String)> = account_environment(&selections)
            .into_iter()
            .map(|(key, value)| (key.into_string().unwrap(), value.into_string().unwrap()))
            .collect();
        assert_eq!(
            environment,
            vec![
                (
                    ASKPASS_ACCOUNTS_ENV.to_string(),
                    format!("github.com={github};gitlab.example.com:8443={gitlab}")
                ),
                ("GIT_CONFIG_COUNT".into(), "2".into()),
                (
                    "GIT_CONFIG_KEY_0".into(),
                    "credential.https://github.com.helper".into()
                ),
                ("GIT_CONFIG_VALUE_0".into(), String::new()),
                (
                    "GIT_CONFIG_KEY_1".into(),
                    "credential.https://gitlab.example.com:8443.helper".into()
                ),
                ("GIT_CONFIG_VALUE_1".into(), String::new()),
            ]
        );
    }

    #[tokio::test]
    async fn renews_account_tokens_before_building_the_network_environment() {
        use std::{
            ffi::OsStr,
            sync::{atomic::AtomicUsize, Arc},
        };

        struct CountingRefresher(AtomicUsize);
        impl crate::credentials::AccountTokenRefresher for CountingRefresher {
            fn refresh_expiring_tokens(&self) -> crate::credentials::RefreshFuture<'_> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Box::pin(async {})
            }
        }

        let selections = AccountSelections::default();
        let refresher = Arc::new(CountingRefresher(AtomicUsize::new(0)));
        selections.set_token_refresher(refresher.clone());
        let service = GitCommandService::default().with_account_selections(selections);
        let environment = service.network_environment().await.unwrap();
        assert_eq!(refresher.0.load(Ordering::SeqCst), 1);
        assert!(environment
            .iter()
            .any(|(key, _)| key == OsStr::new("GIT_ASKPASS")));
    }

    fn git(path: &Path, args: &[&str]) {
        let output = StdCommand::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn git_output(path: &Path, args: &[&str]) -> String {
        let output = StdCommand::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    fn init_repo(path: &Path) {
        std::fs::create_dir_all(path).unwrap();
        git(path, &["init", "--quiet"]);
        git(path, &["config", "user.name", "GitCrest Test"]);
        git(
            path,
            &["config", "user.email", "gitcrest-test@example.invalid"],
        );
        std::fs::write(path.join("seed.txt"), "seed\n").unwrap();
        git(path, &["add", "."]);
        git(path, &["commit", "--quiet", "-m", "seed"]);
    }

    #[test]
    fn parses_progress_and_keeps_command_set_typed() {
        assert_eq!(parse_progress("Receiving objects: 42% (42/100)"), Some(42));
        assert_eq!(
            progress_phase("Writing objects: 100% (2/2)"),
            "Writing objects"
        );
        assert_eq!(parse_progress("remote: Counting objects"), None);
        assert_eq!(GitOperation::Fetch.arguments(), ["fetch", "--progress"]);
        assert_eq!(
            GitOperation::FetchPrune.arguments(),
            ["fetch", "--progress", "--prune"]
        );
    }

    async fn completed_task(
        tasks: &TaskService,
        task_id: &str,
    ) -> crate::domain::task::TaskSnapshot {
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                let task = tasks.get(task_id).await.unwrap();
                if !matches!(task.status, TaskStatus::Queued | TaskStatus::Running) {
                    return task;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("diagnostic task timed out")
    }

    #[tokio::test]
    async fn checkout_diagnoses_overwritten_tracked_and_untracked_files_without_changing_them() {
        for untracked in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path();
            init_repo(path);
            git(path, &["branch", "source"]);
            git(path, &["checkout", "--quiet", "-b", "target"]);
            let filename = if untracked { "blocked.txt" } else { "seed.txt" };
            std::fs::write(path.join(filename), "target\n").unwrap();
            git(path, &["add", "."]);
            git(path, &["commit", "--quiet", "-m", "target"]);
            git(path, &["checkout", "--quiet", "source"]);
            std::fs::write(path.join(filename), "local edits\n").unwrap();
            let root = path.to_owned();
            let tasks = TaskService::default();
            let task = tasks
                .submit(
                    Some("repo".into()),
                    None,
                    "diagnostic-checkout",
                    "branchSwitch",
                    move |context| async move {
                        GitCommandService::default()
                            .execute_branch(
                                &root,
                                crate::domain::branch::BranchCommand::Switch {
                                    name: "target".into(),
                                },
                                context,
                            )
                            .await
                            .map(|()| None)
                    },
                )
                .await
                .unwrap();
            let task = completed_task(&tasks, &task.task_id).await;
            assert_eq!(task.status, TaskStatus::Failed);
            assert_eq!(
                task.failure_code,
                Some(if untracked {
                    GitFailureCode::UntrackedFilesWouldBeOverwritten
                } else {
                    GitFailureCode::LocalChangesWouldBeOverwritten
                })
            );
            assert!(task.command_exit_code.is_some_and(|code| code != 0));
            assert_eq!(git_output(path, &["branch", "--show-current"]), "source");
            assert_eq!(
                std::fs::read_to_string(path.join(filename)).unwrap(),
                "local edits\n"
            );
        }
    }

    #[tokio::test]
    async fn merge_prefers_local_conflicts_and_restores_staged_unstaged_and_untracked_changes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path();
        init_repo(path);
        std::fs::write(path.join("remove.txt"), "base\n").unwrap();
        git(path, &["add", "remove.txt"]);
        git(path, &["commit", "--quiet", "-m", "base file"]);
        git(path, &["branch", "source"]);
        git(path, &["checkout", "--quiet", "-b", "target"]);
        std::fs::write(path.join("seed.txt"), "target\n").unwrap();
        git(path, &["commit", "--quiet", "-am", "target"]);
        git(path, &["rm", "remove.txt"]);
        std::fs::write(path.join("collision.txt"), "incoming\n").unwrap();
        git(path, &["add", "collision.txt"]);
        git(path, &["commit", "--quiet", "-m", "incoming files"]);
        let target_oid = git_output(path, &["rev-parse", "HEAD"]);
        git(path, &["checkout", "--quiet", "source"]);
        std::fs::write(path.join("seed.txt"), "source\n").unwrap();
        git(path, &["commit", "--quiet", "-am", "source"]);
        std::fs::write(path.join("remove.txt"), "keep me\n").unwrap();
        git(path, &["commit", "--quiet", "-am", "keep file"]);
        std::fs::write(path.join("seed.txt"), "staged\n").unwrap();
        git(path, &["add", "seed.txt"]);
        std::fs::write(path.join("seed.txt"), "unstaged\n").unwrap();
        std::fs::write(path.join("collision.txt"), "untracked\n").unwrap();
        std::fs::write(path.join("draft.txt"), "draft\n").unwrap();
        let root = path.to_owned();
        let tasks = TaskService::default();
        let task = tasks
            .submit(
                Some("repo".into()),
                None,
                "diagnostic-merge",
                "merge",
                move |context| async move {
                    GitCommandService::default()
                        .execute_workflow(
                            &root,
                            crate::domain::workflow::WorkflowAction::Merge,
                            &target_oid,
                            false,
                            None,
                            true,
                            context,
                        )
                        .await
                        .map(|()| None)
                },
            )
            .await
            .unwrap();
        let task = completed_task(&tasks, &task.task_id).await;
        assert_eq!(task.status, TaskStatus::Succeeded, "{task:?}");
        assert!(git_output(path, &["ls-files", "-u"]).is_empty());
        assert_eq!(git_output(path, &["show", "HEAD:seed.txt"]), "source");
        assert_eq!(git_output(path, &["show", "HEAD:remove.txt"]), "keep me");
        assert_eq!(
            git_output(path, &["show", "HEAD:collision.txt"]),
            "incoming"
        );
        assert_eq!(git_output(path, &["show", ":seed.txt"]), "staged");
        assert_eq!(
            std::fs::read_to_string(path.join("seed.txt"))
                .unwrap()
                .trim_end(),
            "unstaged"
        );
        assert_eq!(
            std::fs::read_to_string(path.join("collision.txt"))
                .unwrap()
                .trim_end(),
            "untracked"
        );
        assert_eq!(
            git_output(path, &["ls-files", "--others", "--exclude-standard"]),
            "draft.txt"
        );
        assert!(git_output(path, &["stash", "list"]).is_empty());
    }

    #[tokio::test]
    async fn output_reader_never_logs_partial_private_values() {
        for secret in [
            "private-fragment-".repeat(4096),
            "private-left\rprivate-right".to_owned(),
            "private-秘密".to_owned(),
        ] {
            let tasks = TaskService::default();
            let redaction = secret.clone();
            let task = tasks
                .submit(
                    None,
                    None,
                    "private-output",
                    "commit",
                    move |context| async move {
                        let (mut writer, reader) = tokio::io::duplex(1024);
                        let writing = tokio::spawn(async move {
                            writer
                                .write_all(format!("[main abc1234] {secret}\n").as_bytes())
                                .await
                                .unwrap();
                            if !secret.is_ascii() {
                                writer.write_all(b"private-\xff\xff\n").await.unwrap();
                            }
                            if secret.len() > 16 * 1024 {
                                // Model a formatter that already shortened the sensitive value.
                                writer
                                    .write_all(
                                        format!("[main abc1234] {}...\n", &secret[..80]).as_bytes(),
                                    )
                                    .await
                                    .unwrap();
                            }
                        });
                        let (activity, _) = watch::channel(Instant::now());
                        let diagnostics = await_reader(Some(read_task_output(
                            reader,
                            context,
                            activity,
                            vec![redaction],
                            CommandKind::Other,
                            false,
                        )))
                        .await;
                        writing.await.unwrap();
                        assert!(!diagnostics.incomplete);
                        Ok(None)
                    },
                )
                .await
                .unwrap();
            let task = completed_task(&tasks, &task.task_id).await;
            assert_eq!(task.status, TaskStatus::Succeeded);
            assert!(!task.logs.iter().any(|line| line.contains("private-")));
            assert!(task
                .logs
                .iter()
                .any(|line| line.contains("[commit message]")
                    || line.contains("[Git output omitted:")));
        }
    }

    #[test]
    fn output_redaction_does_not_reprocess_replacement_markers() {
        let patterns = ["m", "m", "message", "秘密"].map(str::to_owned);
        assert_eq!(
            redact_output_record("message: m / 秘密", &patterns),
            "[commit message]: [commit message] / [commit message]"
        );
    }

    #[tokio::test]
    async fn output_reader_drains_long_records_and_keeps_diagnostics_after_log_eviction() {
        let tasks = TaskService::default();
        let task = tasks
            .submit(
                Some("repo".into()),
                None,
                "diagnostic-reader",
                "fetch",
                move |context| async move {
                    let (mut writer, reader) = tokio::io::duplex(1024);
                    let writing = tokio::spawn(async move {
                        writer
                            .write_all(
                                b"fatal: Authentication failed for 'https://example.invalid/'\r\n",
                            )
                            .await
                            .unwrap();
                        writer.write_all(&vec![b'x'; 1024 * 1024]).await.unwrap();
                        writer.write_all(b"\n").await.unwrap();
                        for _ in 0..250 {
                            writer.write_all(b"later output\r").await.unwrap();
                        }
                        writer.write_all(&[0xff, b'\n']).await.unwrap();
                    });
                    let (activity, _) = watch::channel(Instant::now());
                    let diagnostics = await_reader(Some(read_task_output(
                        reader,
                        context,
                        activity,
                        Vec::new(),
                        CommandKind::Other,
                        true,
                    )))
                    .await;
                    writing.await.unwrap();
                    assert!(!diagnostics.incomplete);
                    Err(TaskFailure::Diagnosed {
                        failure: GitCommandFailure {
                            code: diagnostics.failure_code.unwrap(),
                            exit_code: Some(128),
                            diagnostics_truncated: diagnostics.truncated,
                        },
                        message: "Command failed".into(),
                    })
                },
            )
            .await
            .unwrap();
        let task = completed_task(&tasks, &task.task_id).await;
        assert_eq!(
            task.failure_code,
            Some(GitFailureCode::AuthenticationFailed)
        );
        assert_eq!(
            task.error_category,
            Some(crate::domain::task::TaskErrorCategory::Authentication)
        );
        assert_eq!(task.command_exit_code, Some(128));
        assert!(task.diagnostics_truncated);
        assert!(!task
            .logs
            .iter()
            .any(|line| line.contains("Authentication failed")));
    }

    async fn stage_seed_file(path: &Path) -> crate::domain::task::TaskSnapshot {
        let tasks = TaskService::default();
        let repository = path.to_path_buf();
        let task = tasks
            .submit(
                Some("repo".into()),
                None,
                "index-lock-wait",
                "stagePaths",
                move |context| async move {
                    GitCommandService::default()
                        .execute_staging(
                            &repository,
                            crate::domain::staging::StagingOperation::StagePath("seed.txt".into()),
                            context,
                        )
                        .await
                        .map(|()| None)
                },
            )
            .await
            .unwrap();
        completed_task(&tasks, &task.task_id).await
    }

    #[tokio::test]
    async fn an_index_change_waits_for_an_outside_process_to_release_the_index_lock() {
        let directory = tempfile::tempdir().unwrap();
        init_repo(directory.path());
        std::fs::write(
            directory.path().join("seed.txt"),
            "changed
",
        )
        .unwrap();
        let lock = directory.path().join(".git/index.lock");
        std::fs::write(&lock, "").unwrap();
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            std::fs::remove_file(lock).unwrap();
        });
        let started = Instant::now();
        let task = stage_seed_file(directory.path()).await;
        releaser.join().unwrap();
        assert_eq!(task.status, TaskStatus::Succeeded, "{:?}", task.message);
        assert!(
            started.elapsed() >= Duration::from_millis(350),
            "it waited for the lock"
        );
        assert_eq!(
            git_output(directory.path(), &["diff", "--cached", "--name-only"]),
            "seed.txt"
        );
    }

    #[tokio::test]
    async fn reading_the_index_tree_waits_for_an_outside_process_to_release_the_index_lock() {
        // `git write-tree` writes the index's tree cache back, so it dies on a held lock like any index change does.
        let directory = tempfile::tempdir().unwrap();
        init_repo(directory.path());
        let expected = git_output(directory.path(), &["write-tree"]);
        let lock = directory.path().join(".git/index.lock");
        std::fs::write(&lock, "").unwrap();
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            std::fs::remove_file(lock).unwrap();
        });
        let started = Instant::now();
        let tree = GitCommandService::default()
            .read_index_tree(directory.path())
            .await
            .expect("the tree is read once the lock is gone");
        releaser.join().unwrap();
        assert_eq!(tree, expected);
        assert!(
            started.elapsed() >= Duration::from_millis(350),
            "it waited for the lock"
        );
    }

    #[tokio::test]
    async fn a_lock_that_is_never_released_fails_in_bounded_time_with_gits_own_message() {
        let directory = tempfile::tempdir().unwrap();
        init_repo(directory.path());
        std::fs::write(
            directory.path().join("seed.txt"),
            "changed
",
        )
        .unwrap();
        std::fs::write(directory.path().join(".git/index.lock"), "").unwrap();
        let started = Instant::now();
        let task = stage_seed_file(directory.path()).await;
        assert_eq!(task.status, TaskStatus::Failed);
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "the wait is bounded"
        );
        assert!(
            task.logs.iter().any(|line| line.contains("index.lock")),
            "{:?}",
            task.logs
        );
        assert_eq!(
            git_output(directory.path(), &["diff", "--cached", "--name-only"]),
            ""
        );
    }

    #[tokio::test]
    async fn successful_commit_and_noncurrent_push_record_only_the_affected_branches() {
        use crate::ports::branch_activity::BranchActivityStorePort;

        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source");
        let bare = directory.path().join("remote.git");
        init_repo(&source);
        git(
            directory.path(),
            &["init", "--bare", "--quiet", bare.to_str().unwrap()],
        );
        git(
            &source,
            &["remote", "add", "origin", bare.to_str().unwrap()],
        );
        git(&source, &["branch", "older"]);
        let current = git_output(&source, &["branch", "--show-current"]);
        let store = crate::storage::RepositoryStore::default();
        let tasks = TaskService::default().with_branch_activity(std::sync::Arc::new(store.clone()));

        let path = source.clone();
        let task = tasks
            .submit(
                Some("repo".into()),
                None,
                "shared-common-dir",
                "commit",
                move |context| async move {
                    run_command(
                        "git",
                        vec![
                            "commit".into(),
                            "--allow-empty".into(),
                            "-m".into(),
                            "new commit".into(),
                        ],
                        None,
                        None,
                        Vec::new(),
                        Vec::new(),
                        Some(&path),
                        "Commit",
                        context,
                    )
                    .await
                    .map(|()| None)
                },
            )
            .await
            .unwrap();
        wait_for_activity_task(&tasks, &task.task_id, TaskStatus::Succeeded).await;
        let current_ref = format!("refs/heads/{current}");
        let before_push = store.branch_activity("shared-common-dir").unwrap();
        assert!(before_push.contains_key(&current_ref));
        assert!(!before_push.contains_key("refs/heads/older"));

        for remote in ["origin", "missing-remote"] {
            let command = GitCommandService::default();
            let path = source.clone();
            let expected = RemotePushCommand {
                set_upstream: true,
                tags: PushTags::None,
                local_branch: "older".into(),
                remote_name: remote.into(),
                remote_branch: "published".into(),
                local_oid: git_output(&source, &["rev-parse", "older"]),
                expected_remote_oid: String::new(),
            };
            let before = store.branch_activity("shared-common-dir").unwrap();
            let task = tasks
                .submit(
                    Some("linked-worktree-id".into()),
                    None,
                    "shared-common-dir",
                    "push",
                    move |context| async move {
                        command
                            .execute_push(&path, &expected, false, context)
                            .await
                            .map(|()| None)
                    },
                )
                .await
                .unwrap();
            wait_for_activity_task(
                &tasks,
                &task.task_id,
                if remote == "origin" {
                    TaskStatus::Succeeded
                } else {
                    TaskStatus::Failed
                },
            )
            .await;
            let after = store.branch_activity("shared-common-dir").unwrap();
            assert_eq!(after[&current_ref], before_push[&current_ref]);
            if remote == "origin" {
                assert!(after["refs/heads/older"] >= before_push[&current_ref]);
                assert_eq!(
                    after["refs/heads/older"],
                    after["refs/remotes/origin/published"]
                );
            } else {
                assert_eq!(after, before);
            }
        }
        assert!(store
            .branch_activity("another-repository")
            .unwrap()
            .is_empty());
    }

    async fn wait_for_activity_task(tasks: &TaskService, task_id: &str, expected: TaskStatus) {
        let completed = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let current = tasks.get(task_id).await.unwrap();
                if matches!(
                    current.status,
                    TaskStatus::Succeeded | TaskStatus::Failed | TaskStatus::Cancelled
                ) {
                    break current;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(completed.status, expected, "{:?}", completed.logs);
    }

    #[tokio::test]
    async fn fetch_task_uses_local_remote_and_records_sanitized_result() {
        for all in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let source = directory.path().join("source");
            let target = directory.path().join("target");
            let bare = directory.path().join("remote.git");
            init_repo(&source);
            init_repo(&target);
            let output = StdCommand::new("git")
                .arg("init")
                .arg("--bare")
                .arg("--quiet")
                .arg(&bare)
                .output()
                .unwrap();
            assert!(output.status.success());
            git(
                &source,
                &["remote", "add", "origin", bare.to_str().unwrap()],
            );
            git(&source, &["push", "--quiet", "-u", "origin", "HEAD"]);
            git(
                &target,
                &["remote", "add", "origin", bare.to_str().unwrap()],
            );

            git(
                &target,
                &["remote", "add", "secondary", bare.to_str().unwrap()],
            );
            let branch = git_output(&source, &["branch", "--show-current"]);
            let tasks = TaskService::default();
            let command = GitCommandService::default();
            let path = target.clone();
            let task = tasks
                .submit(
                    Some("repo".into()),
                    None,
                    "common-dir",
                    "fetch",
                    move |context| async move {
                        command
                            .execute_fetch(&path, false, all, context)
                            .await
                            .map(|()| None)
                    },
                )
                .await
                .unwrap();
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    let current = tasks.get(&task.task_id).await.unwrap();
                    if matches!(
                        current.status,
                        TaskStatus::Succeeded | TaskStatus::Failed | TaskStatus::Cancelled
                    ) {
                        break current;
                    }
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            let completed = tasks.get(&task.task_id).await.unwrap();
            assert_eq!(completed.status, TaskStatus::Succeeded);
            assert!(completed.logs.iter().any(|line| line.contains("From ")));
            let tracking = format!("refs/remotes/secondary/{branch}");
            let secondary = StdCommand::new("git")
                .arg("-C")
                .arg(&target)
                .args(["rev-parse", "--verify", &tracking])
                .output()
                .unwrap();
            assert_eq!(secondary.status.success(), all);
        }
    }

    #[tokio::test]
    async fn push_succeeds_and_force_with_lease_rejects_a_remote_that_moved_after_preview() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source");
        let bare = directory.path().join("remote.git");
        let other = directory.path().join("other");
        init_repo(&source);
        git(
            directory.path(),
            &["init", "--bare", "--quiet", bare.to_str().unwrap()],
        );
        git(
            &source,
            &["remote", "add", "origin", bare.to_str().unwrap()],
        );
        let branch_output = StdCommand::new("git")
            .arg("-C")
            .arg(&source)
            .args(["branch", "--show-current"])
            .output()
            .unwrap();
        assert!(branch_output.status.success());
        let branch = String::from_utf8_lossy(&branch_output.stdout)
            .trim()
            .to_owned();
        git(&source, &["push", "--quiet", "-u", "origin", &branch]);
        std::fs::write(source.join("local.txt"), "local\n").unwrap();
        git(&source, &["add", "local.txt"]);
        git(&source, &["commit", "--quiet", "-m", "local push"]);

        let tasks = TaskService::default();
        let command = GitCommandService::default();
        let preview = crate::features::remotes::push::read_push_preflight(
            "repo".into(),
            &source,
            Some(&branch),
            false,
        )
        .await
        .unwrap();
        let path = source.clone();
        let task = tasks
            .submit(
                Some("repo".into()),
                None,
                "push-common-dir",
                "push",
                move |context| async move {
                    command
                        .execute_push(
                            &path,
                            &crate::domain::remote::RemotePushCommand::from(&preview),
                            false,
                            context,
                        )
                        .await
                        .map(|()| None)
                },
            )
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let current = tasks.get(&task.task_id).await.unwrap();
                if matches!(current.status, TaskStatus::Succeeded | TaskStatus::Failed) {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            tasks.get(&task.task_id).await.unwrap().status,
            TaskStatus::Succeeded
        );
        assert_eq!(
            git_output(&bare, &["rev-parse", &format!("refs/heads/{branch}")]),
            git_output(&source, &["rev-parse", "HEAD"])
        );

        std::fs::write(source.join("next.txt"), "next\n").unwrap();
        git(&source, &["add", "next.txt"]);
        git(&source, &["commit", "--quiet", "-m", "next local push"]);
        let stale_preview = crate::features::remotes::push::read_push_preflight(
            "repo".into(),
            &source,
            Some(&branch),
            false,
        )
        .await
        .unwrap();
        git(
            directory.path(),
            &[
                "clone",
                "--quiet",
                bare.to_str().unwrap(),
                other.to_str().unwrap(),
            ],
        );
        git(&other, &["config", "user.name", "Other Push Test"]);
        git(
            &other,
            &["config", "user.email", "other-push@example.invalid"],
        );
        std::fs::write(other.join("remote.txt"), "remote\n").unwrap();
        git(&other, &["add", "remote.txt"]);
        git(&other, &["commit", "--quiet", "-m", "remote moved"]);
        git(&other, &["push", "--quiet", "origin", &branch]);
        let remote_head = git_output(&bare, &["rev-parse", &format!("refs/heads/{branch}")]);

        let command = GitCommandService::default();
        let path = source.clone();
        let task = tasks
            .submit(
                Some("repo".into()),
                None,
                "push-common-dir",
                "pushForceWithLease",
                move |context| async move {
                    command
                        .execute_push(
                            &path,
                            &crate::domain::remote::RemotePushCommand::from(&stale_preview),
                            true,
                            context,
                        )
                        .await
                        .map(|()| None)
                },
            )
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let current = tasks.get(&task.task_id).await.unwrap();
                if matches!(current.status, TaskStatus::Succeeded | TaskStatus::Failed) {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let failed = tasks.get(&task.task_id).await.unwrap();
        assert_eq!(failed.status, TaskStatus::Failed);
        assert_eq!(
            failed.error_category,
            Some(crate::domain::task::TaskErrorCategory::PushRejected)
        );
        assert_eq!(failed.failure_code, Some(GitFailureCode::LeaseStale));
        assert_eq!(failed.command_exit_code, Some(1));
        assert_eq!(
            git_output(&bare, &["rev-parse", &format!("refs/heads/{branch}")]),
            remote_head
        );

        git(&source, &["fetch", "--quiet", "origin"]);
        let force_preview = crate::features::remotes::push::read_push_preflight(
            "repo".into(),
            &source,
            Some(&branch),
            false,
        )
        .await
        .unwrap();
        assert_eq!((force_preview.ahead, force_preview.behind), (1, 1));
        let command = GitCommandService::default();
        let path = source.clone();
        let task = tasks
            .submit(
                Some("repo".into()),
                None,
                "push-common-dir",
                "pushForceWithLease",
                move |context| async move {
                    command
                        .execute_push(
                            &path,
                            &crate::domain::remote::RemotePushCommand::from(&force_preview),
                            true,
                            context,
                        )
                        .await
                        .map(|()| None)
                },
            )
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let current = tasks.get(&task.task_id).await.unwrap();
                if matches!(current.status, TaskStatus::Succeeded | TaskStatus::Failed) {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            tasks.get(&task.task_id).await.unwrap().status,
            TaskStatus::Succeeded
        );
        assert_eq!(
            git_output(&bare, &["rev-parse", &format!("refs/heads/{branch}")]),
            git_output(&source, &["rev-parse", "HEAD"])
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancellation_terminates_the_git_process_group_before_returning() {
        let mut command = Command::new("sh");
        command
            .args(["-c", "sleep 30 & wait"])
            .kill_on_drop(true)
            .as_std_mut()
            .process_group(0);
        let mut child = command.spawn().unwrap();
        terminate_process_tree(&mut child).await;
        assert!(child.try_wait().unwrap().is_some());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn cancellation_terminates_the_windows_process_tree_before_returning() {
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        terminate_process_tree(&mut child).await;
        assert!(child.try_wait().unwrap().is_some());
    }
}

/// One entry of `git worktree list --porcelain`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorktreeEntry {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub locked: bool,
    pub prunable: bool,
}

fn parse_worktree_list(text: &str) -> Vec<WorktreeEntry> {
    let mut entries = Vec::new();
    let nul_delimited = text.contains('\0');
    let separator = if nul_delimited { "\0\0" } else { "\n\n" };
    for block in text.split(separator) {
        let mut entry: Option<WorktreeEntry> = None;
        let fields: Vec<_> = if nul_delimited {
            block.split('\0').collect()
        } else {
            block
                .lines()
                .map(|line| line.trim_end_matches('\r'))
                .collect()
        };
        for line in fields {
            if let Some(path) = line.strip_prefix("worktree ") {
                entry = Some(WorktreeEntry {
                    path: path.to_string(),
                    head: None,
                    branch: None,
                    detached: false,
                    bare: false,
                    locked: false,
                    prunable: false,
                });
            } else if let Some(entry) = entry.as_mut() {
                if let Some(head) = line.strip_prefix("HEAD ") {
                    entry.head = Some(head.to_string());
                } else if let Some(branch) = line.strip_prefix("branch ") {
                    entry.branch = Some(
                        branch
                            .strip_prefix("refs/heads/")
                            .unwrap_or(branch)
                            .to_string(),
                    );
                } else if line == "detached" {
                    entry.detached = true;
                } else if line == "bare" {
                    entry.bare = true;
                } else if line == "locked" || line.starts_with("locked ") {
                    entry.locked = true;
                } else if line == "prunable" || line.starts_with("prunable ") {
                    entry.prunable = true;
                }
            }
        }
        if let Some(entry) = entry {
            entries.push(entry);
        }
    }
    entries
}

#[cfg(test)]
mod worktree_list_tests {
    use super::parse_worktree_list;

    #[test]
    fn nul_records_preserve_special_path_characters() {
        let text = "worktree /repo\0HEAD aaaa\0branch refs/heads/main\0\0worktree /linked\nfolder\\name\r\0HEAD bbbb\0detached\0prunable reason\0\0";
        let entries = parse_worktree_list(text);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].path, "/linked\nfolder\\name\r");
        assert!(entries[1].detached && entries[1].prunable);
    }

    #[test]
    fn parses_branch_detached_and_locked_worktrees() {
        let text = "worktree /repo\nHEAD aaaa\nbranch refs/heads/main\n\nworktree /repo-wt\nHEAD bbbb\ndetached\nlocked reason\n\n";
        let entries = parse_worktree_list(text);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].branch.as_deref(), Some("main"));
        assert!(entries[1].detached && entries[1].locked);
        assert_eq!(entries[1].path, "/repo-wt");
    }
}
