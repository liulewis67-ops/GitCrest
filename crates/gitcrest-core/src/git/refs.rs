use std::{path::Path, process::Stdio, time::Duration};

use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

use crate::domain::{
    branch::BranchReference,
    error::{GitAdapterError, WorkflowError},
    workflow::{WorkflowBackupNamespace, WorkflowBackupReference, WorkflowRemoteBranchComparison},
};

use super::process::{apply_git_process_defaults, run_git, text};
use crate::ports::branches::{BranchGitFuture, BranchGitPort};

const MAX_BRANCH_OUTPUT: usize = 8 * 1024 * 1024;
const BRANCH_GIT_DEADLINE: Duration = Duration::from_secs(20);
/// Above this local branch count, skip per-branch disk reflog reads and rely on
/// `%(committerdate:unix)` from `for-each-ref` + SQLite `branch_activity` (B-03).
const MAX_LOCAL_REFLOG_SCAN_BRANCHES: usize = 128;

#[derive(Clone, Copy, Default)]
pub(crate) struct GitBranchAdapter;

impl BranchGitPort for GitBranchAdapter {
    fn reference_activity<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> BranchGitFuture<'a, std::collections::HashMap<String, i64>> {
        let path = repository_path.to_path_buf();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || {
                let repository =
                    git2::Repository::open(path).map_err(|_| GitAdapterError::Failed)?;
                let mut activity = std::collections::HashMap::new();
                // B-03 fix: never read local reflogs or peel commits for `refs/remotes/*` (often
                // thousands of branches). Committer dates already come from `for-each-ref`, so
                // here we only check bounded local branch reflogs (`refs/heads/*`).
                let mut local_names = Vec::new();
                for reference in repository
                    .references_glob("refs/heads/*")
                    .map_err(|_| GitAdapterError::Failed)?
                {
                    let reference = reference.map_err(|_| GitAdapterError::Failed)?;
                    if let Some(name) = reference.name() {
                        local_names.push(name.to_owned());
                        if local_names.len() > MAX_LOCAL_REFLOG_SCAN_BRANCHES {
                            return Ok(activity);
                        }
                    }
                }
                for name in local_names {
                    if let Some(seconds) = repository
                        .reflog(&name)
                        .ok()
                        .and_then(|log| log.get(0).map(|entry| entry.committer().when().seconds()))
                    {
                        activity.insert(name, seconds.saturating_mul(1000));
                    }
                }
                Ok(activity)
            })
            .await
            .map_err(|_| GitAdapterError::Failed)?
        })
    }
    fn paths_changed_between_oids<'a>(
        &'a self,
        repository_path: &'a Path,
        current_oid: &'a str,
        target_oid: &'a str,
    ) -> BranchGitFuture<'a, Vec<String>> {
        Box::pin(async move {
            if [current_oid, target_oid].iter().any(|oid| {
                !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|b| b.is_ascii_hexdigit())
            }) {
                return Err(GitAdapterError::Failed);
            }
            let output = self
                .run_git(
                    repository_path,
                    &["diff", "--name-only", "-z", current_oid, target_oid, "--"],
                    false,
                )
                .await?
                .ok_or(GitAdapterError::Failed)?;
            Ok(output
                .split(|b| *b == 0)
                .filter(|path| !path.is_empty())
                .map(|path| String::from_utf8_lossy(path).into_owned())
                .collect())
        })
    }
    fn validate_name<'a>(
        &'a self,
        repository_path: &'a Path,
        name: &'a str,
    ) -> BranchGitFuture<'a, bool> {
        Box::pin(async move {
            let output = self
                .run_git(
                    repository_path,
                    &["check-ref-format", "--branch", name],
                    true,
                )
                .await?;
            Ok(output.is_some())
        })
    }

    fn list_references<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> BranchGitFuture<'a, Vec<BranchReference>> {
        Box::pin(async move {
            let output = self
                .run_git(
                    repository_path,
                    &[
                        "for-each-ref",
                        "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%(upstream:track)%00%(worktreepath)%00%(committerdate:unix)",
                        "refs/heads",
                        "refs/remotes",
                    ],
                    false,
                )
                .await?
                .ok_or(GitAdapterError::Failed)?;
            output
                .split(|byte| *byte == b'\n')
                .filter(|record| !record.is_empty())
                .map(parse_branch_reference)
                .collect()
        })
    }

    fn list_references_fast<'a>(
        &'a self,
        repository_path: &'a Path,
        current_branch: Option<&'a str>,
    ) -> BranchGitFuture<'a, Vec<BranchReference>> {
        let path = repository_path.to_path_buf();
        let current = current_branch.map(str::to_owned);
        Box::pin(async move {
            let libgit2_path = path.clone();
            let libgit2_current = current.clone();
            if let Ok(Ok(refs)) = tokio::task::spawn_blocking(move || {
                list_references_fast_libgit2(&libgit2_path, libgit2_current.as_deref())
            })
            .await
            {
                return Ok(refs);
            }
            // Fallback to `git for-each-ref` if libgit2 cannot open an exotic repository format.
            let output = self
                .run_git(
                    &path,
                    &[
                        "for-each-ref",
                        "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%00%(worktreepath)%00%(committerdate:unix)",
                        "refs/heads",
                        "refs/remotes",
                    ],
                    false,
                )
                .await?
                .ok_or(GitAdapterError::Failed)?;
            let mut refs = output
                .split(|byte| *byte == b'\n')
                .filter(|record| !record.is_empty())
                .map(parse_branch_reference)
                .collect::<Result<Vec<_>, _>>()?;
            if let Some(current) = current.as_deref() {
                let current_full = format!("refs/heads/{current}");
                if let Some(active) = refs.iter_mut().find(|r| r.full_name == current_full) {
                    if active.upstream.is_some() {
                        if let Ok(Some(track_out)) = self
                            .run_git(
                                &path,
                                &["for-each-ref", "--format=%(upstream:track)", &current_full],
                                true,
                            )
                            .await
                        {
                            let track_text = String::from_utf8_lossy(&track_out);
                            if let Ok((mut ahead, mut behind, upstream_gone)) =
                                parse_branch_track(track_text.trim())
                            {
                                if !upstream_gone && ahead.is_none() && behind.is_none() {
                                    ahead = Some(0);
                                    behind = Some(0);
                                }
                                active.ahead = ahead;
                                active.behind = behind;
                                active.upstream_gone = upstream_gone;
                            }
                        }
                    }
                }
            }
            Ok(refs)
        })
    }

    fn unmerged_commit_count<'a>(
        &'a self,
        repository_path: &'a Path,
        current: &'a str,
        branch: &'a str,
    ) -> BranchGitFuture<'a, u32> {
        Box::pin(async move {
            let current_ref = normalize_current_ref(current);
            let branch_ref = format!("refs/heads/{branch}");
            let range = format!("{current_ref}..{branch_ref}");
            let output = self
                .run_git(repository_path, &["rev-list", "--count", &range], false)
                .await?
                .ok_or(GitAdapterError::Failed)?;
            std::str::from_utf8(&output)
                .map_err(|_| GitAdapterError::Failed)?
                .trim()
                .parse::<u32>()
                .map_err(|_| GitAdapterError::Failed)
        })
    }

    fn paths_changed_between<'a>(
        &'a self,
        repository_path: &'a Path,
        current: &'a str,
        target: &'a str,
    ) -> BranchGitFuture<'a, Vec<String>> {
        Box::pin(async move {
            let current_ref = normalize_current_ref(current);
            // A full ref such as refs/remotes/origin/feature is used as is; a bare name is a local branch.
            let target_ref = if target.starts_with("refs/") {
                target.to_owned()
            } else {
                format!("refs/heads/{target}")
            };
            let output = self
                .run_git(
                    repository_path,
                    &["diff", "--name-only", "-z", &current_ref, &target_ref],
                    false,
                )
                .await?
                .ok_or(GitAdapterError::Failed)?;
            Ok(output
                .split(|byte| *byte == 0)
                .filter(|path| !path.is_empty())
                .map(|path| String::from_utf8_lossy(path).into_owned())
                .collect())
        })
    }
}

fn normalize_current_ref(current: &str) -> String {
    if current.starts_with("refs/") || current.len() == 40 || current.len() == 64 {
        current.to_owned()
    } else {
        format!("refs/heads/{current}")
    }
}

/// Zero-subprocess in-process `libgit2` fast branch reader (B-03).
/// Reads thousands of packed/loose refs, upstream mappings, worktree bindings, and cached
/// committer dates in milliseconds without spawning `git.exe`.
fn list_references_fast_libgit2(
    repository_path: &Path,
    current_branch: Option<&str>,
) -> Result<Vec<BranchReference>, git2::Error> {
    use std::collections::HashMap;

    let repo = git2::Repository::open(repository_path)?;

    // 1. Collect branch.<name>.remote / branch.<name>.merge from config snapshot in one pass.
    let mut branch_remote: HashMap<String, String> = HashMap::new();
    let mut branch_merge: HashMap<String, String> = HashMap::new();
    if let Ok(mut cfg) = repo.config().and_then(|mut c| c.snapshot()) {
        if let Ok(mut entries) = cfg.entries(Some("branch\\..*\\.(remote|merge)$")) {
            while let Some(entry_res) = entries.next() {
                if let Ok(entry) = entry_res {
                    if let (Some(key), Some(val)) = (entry.name(), entry.value()) {
                        if let Some(rest) = key.strip_prefix("branch.") {
                            if let Some(name) = rest.strip_suffix(".remote") {
                                branch_remote.insert(name.to_owned(), val.to_owned());
                            } else if let Some(name) = rest.strip_suffix(".merge") {
                                branch_merge.insert(name.to_owned(), val.to_owned());
                            }
                        }
                    }
                }
            }
        }
        let _ = &mut cfg;
    }

    // 2. Collect checked-out branch -> worktree path map (O(worktrees), never O(refs)).
    let mut worktree_by_branch: HashMap<String, String> = HashMap::new();
    if let Some(workdir) = repo.workdir() {
        if let Ok(head_ref) = repo.find_reference("HEAD") {
            if let Some(target) = head_ref.symbolic_target() {
                worktree_by_branch.insert(
                    target.to_owned(),
                    workdir
                        .to_string_lossy()
                        .trim_end_matches(['/', '\\'])
                        .to_owned(),
                );
            }
        }
    }
    if let Ok(worktrees) = repo.worktrees() {
        for wt_name in worktrees.iter().flatten() {
            if let Ok(wt) = repo.find_worktree(wt_name) {
                if let Ok(wt_repo) = git2::Repository::open_from_worktree(&wt) {
                    if let (Some(workdir), Ok(head_ref)) =
                        (wt_repo.workdir(), wt_repo.find_reference("HEAD"))
                    {
                        if let Some(target) = head_ref.symbolic_target() {
                            worktree_by_branch.insert(
                                target.to_owned(),
                                workdir
                                    .to_string_lossy()
                                    .trim_end_matches(['/', '\\'])
                                    .to_owned(),
                            );
                        }
                    }
                }
            }
        }
    }

    // 3. Single pass over all refs/heads/* and refs/remotes/* with Oid->timestamp cache.
    let mut commit_time_cache: HashMap<git2::Oid, Option<i64>> = HashMap::new();
    let mut oid_by_full_name: HashMap<String, git2::Oid> = HashMap::new();
    let mut raw_refs: Vec<(String, String, git2::Oid, Option<i64>)> = Vec::new();

    for reference in repo.references()? {
        let reference = reference?;
        let Some(full_name) = reference.name() else {
            continue;
        };
        let short_name = if let Some(short) = full_name.strip_prefix("refs/heads/") {
            short
        } else if let Some(short) = full_name.strip_prefix("refs/remotes/") {
            short
        } else {
            continue;
        };
        // Fast path: direct references already carry their target OID in memory (`packed-refs`),
        // avoiding per-ref loose-file `stat()` calls that `reference.resolve()` triggers on NTFS.
        let oid = match reference.target() {
            Some(oid) => oid,
            None => match reference.resolve().ok().and_then(|r| r.target()) {
                Some(oid) => oid,
                None => continue,
            },
        };
        let committer_date_ms = *commit_time_cache.entry(oid).or_insert_with(|| {
            repo.find_commit(oid)
                .ok()
                .map(|c| c.committer().when().seconds().saturating_mul(1000))
        });
        oid_by_full_name.insert(full_name.to_owned(), oid);
        raw_refs.push((
            full_name.to_owned(),
            short_name.to_owned(),
            oid,
            committer_date_ms,
        ));
    }

    let mut result = Vec::with_capacity(raw_refs.len());
    for (full_name, name, oid, committer_date_ms) in raw_refs {
        let is_local = full_name.starts_with("refs/heads/");
        let mut upstream = None;
        let mut upstream_gone = false;
        let mut ahead = None;
        let mut behind = None;

        if is_local {
            if let (Some(remote), Some(merge)) = (branch_remote.get(&name), branch_merge.get(&name))
            {
                let upstream_branch = merge.strip_prefix("refs/heads/").unwrap_or(merge.as_str());
                let (short_up, full_up) = if remote == "." {
                    (
                        upstream_branch.to_owned(),
                        format!("refs/heads/{upstream_branch}"),
                    )
                } else {
                    (
                        format!("{remote}/{upstream_branch}"),
                        format!("refs/remotes/{remote}/{upstream_branch}"),
                    )
                };
                upstream = Some(short_up);
                if let Some(&up_oid) = oid_by_full_name.get(&full_up) {
                    if current_branch == Some(name.as_str()) {
                        if let Ok((a, b)) = repo.graph_ahead_behind(oid, up_oid) {
                            ahead = Some(a as u32);
                            behind = Some(b as u32);
                        }
                    }
                } else {
                    upstream_gone = true;
                }
            }
        }

        let worktree_path = worktree_by_branch.get(&full_name).cloned();
        result.push(BranchReference {
            full_name,
            name,
            oid: oid.to_string(),
            upstream,
            upstream_gone,
            ahead,
            behind,
            worktree_path,
            committer_date_ms,
        });
    }

    Ok(result)
}

fn parse_branch_reference(record: &[u8]) -> Result<BranchReference, GitAdapterError> {
    let fields = record.splitn(7, |byte| *byte == 0).collect::<Vec<_>>();
    if fields.len() < 6 {
        return Err(GitAdapterError::Failed);
    }
    let full_name = String::from_utf8_lossy(fields[0]).into_owned();
    if !full_name.starts_with("refs/heads/") && !full_name.starts_with("refs/remotes/") {
        return Err(GitAdapterError::Failed);
    }
    let track = String::from_utf8_lossy(fields[4]);
    let worktree_path =
        (!fields[5].is_empty()).then(|| String::from_utf8_lossy(fields[5]).into_owned());
    let (mut ahead, mut behind, upstream_gone) = parse_branch_track(&track)?;
    let upstream = (!fields[3].is_empty()).then(|| String::from_utf8_lossy(fields[3]).into_owned());
    if upstream.is_some() && !upstream_gone && ahead.is_none() && behind.is_none() {
        ahead = Some(0);
        behind = Some(0);
    }
    let committer_date_ms = fields
        .get(6)
        .and_then(|raw| std::str::from_utf8(raw).ok())
        .and_then(|text| text.trim().parse::<i64>().ok())
        .map(|seconds| seconds.saturating_mul(1000));
    Ok(BranchReference {
        full_name,
        name: String::from_utf8_lossy(fields[1]).into_owned(),
        oid: String::from_utf8_lossy(fields[2]).into_owned(),
        upstream,
        upstream_gone,
        ahead,
        behind,
        worktree_path,
        committer_date_ms,
    })
}

pub(crate) fn parse_branch_track(
    value: &str,
) -> Result<(Option<u32>, Option<u32>, bool), GitAdapterError> {
    if value.is_empty() {
        return Ok((None, None, false));
    }
    let value = value.trim();
    if value == "[gone]" {
        return Ok((None, None, true));
    }
    let value = value
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .ok_or(GitAdapterError::Failed)?;
    let mut ahead = None;
    let mut behind = None;
    for item in value.split(", ") {
        let Some((direction, count)) = item.split_once(' ') else {
            return Err(GitAdapterError::Failed);
        };
        let count = count.parse::<u32>().map_err(|_| GitAdapterError::Failed)?;
        match direction {
            "ahead" => ahead = Some(count),
            "behind" => behind = Some(count),
            _ => return Err(GitAdapterError::Failed),
        }
    }
    Ok((Some(ahead.unwrap_or(0)), Some(behind.unwrap_or(0)), false))
}

impl GitBranchAdapter {
    async fn run_git(
        &self,
        repository_path: &Path,
        arguments: &[&str],
        allow_nonzero: bool,
    ) -> Result<Option<Vec<u8>>, GitAdapterError> {
        let mut command = Command::new("git");
        apply_git_process_defaults(&mut command);
        command
            .env("GIT_NO_LAZY_FETCH", "1")
            .arg("-C")
            .arg(repository_path)
            .args(arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|_| GitAdapterError::Unavailable)?;
        let stdout = child.stdout.take().ok_or(GitAdapterError::Failed)?;
        let stderr = child.stderr.take().ok_or(GitAdapterError::Failed)?;
        let stdout_reader = tokio::spawn(read_branch_output(stdout, MAX_BRANCH_OUTPUT));
        let stderr_reader = tokio::spawn(read_branch_output(stderr, 16 * 1024));
        let status = match tokio::time::timeout(BRANCH_GIT_DEADLINE, child.wait()).await {
            Ok(Ok(status)) => status,
            Ok(Err(_)) => {
                let _ = child.kill().await;
                return Err(GitAdapterError::Failed);
            }
            Err(_) => {
                let _ = child.kill().await;
                return Err(GitAdapterError::TimedOut);
            }
        };
        let stdout = stdout_reader
            .await
            .map_err(|_| GitAdapterError::Failed)?
            .map_err(|_| GitAdapterError::Failed)?;
        let _stderr = stderr_reader
            .await
            .map_err(|_| GitAdapterError::Failed)?
            .map_err(|_| GitAdapterError::Failed)?;
        if stdout.len() > MAX_BRANCH_OUTPUT {
            return Err(GitAdapterError::OutputTooLarge);
        }
        if status.success() {
            Ok(Some(stdout))
        } else if allow_nonzero {
            Ok(None)
        } else {
            Err(GitAdapterError::Failed)
        }
    }
}

async fn read_branch_output<R>(reader: R, maximum: usize) -> Result<Vec<u8>, std::io::Error>
where
    R: AsyncRead + Unpin,
{
    let mut bytes = Vec::new();
    reader
        .take(maximum.saturating_add(1) as u64)
        .read_to_end(&mut bytes)
        .await?;
    Ok(bytes)
}

pub(crate) async fn list_backup_references(
    git_program: &str,
    repository_path: &Path,
    namespace: WorkflowBackupNamespace,
) -> Result<Vec<WorkflowBackupReference>, WorkflowError> {
    let references = match namespace {
        WorkflowBackupNamespace::Rebase => "refs/gitcrest/rebase-backups",
        WorkflowBackupNamespace::Reset => "refs/gitcrest/reset-backups",
    };
    let mut arguments = vec!["for-each-ref".into()];
    if namespace == WorkflowBackupNamespace::Reset {
        arguments.push("--count=1000".into());
    }
    arguments.push("--format=%(refname)%00%(objectname)%00%(subject)".into());
    arguments.push(references.into());
    let output = run_git(git_program, repository_path, &arguments).await?;
    let output = text(&output)?;
    output
        .lines()
        .map(|line| {
            let mut fields = line.splitn(3, '\0');
            Ok(WorkflowBackupReference {
                reference: fields.next().ok_or(WorkflowError::GitFailed)?.to_owned(),
                oid: fields.next().ok_or(WorkflowError::GitFailed)?.to_owned(),
                subject: fields.next().ok_or(WorkflowError::GitFailed)?.to_owned(),
            })
        })
        .collect()
}

pub(crate) async fn compare_remote_branch_delete(
    git_program: &str,
    repository_path: &Path,
    current_head_oid: Option<&str>,
    expected_remote_oid: &str,
) -> Result<WorkflowRemoteBranchComparison, WorkflowError> {
    let mut commits_only_on_remote = 0;
    let mut affected_paths = Vec::new();
    if let Some(head_oid) = current_head_oid {
        let count = run_git(
            git_program,
            repository_path,
            &[
                "rev-list".into(),
                "--count".into(),
                format!("{head_oid}..{expected_remote_oid}").into(),
            ],
        )
        .await?;
        commits_only_on_remote = text(&count)?
            .parse()
            .map_err(|_| WorkflowError::GitFailed)?;
        let paths = run_git(
            git_program,
            repository_path,
            &[
                "diff".into(),
                "--name-only".into(),
                "--no-renames".into(),
                "-z".into(),
                head_oid.into(),
                expected_remote_oid.into(),
            ],
        )
        .await?;
        affected_paths = paths
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
            .map(|path| String::from_utf8_lossy(path).into_owned())
            .collect();
    }
    Ok(WorkflowRemoteBranchComparison {
        commits_only_on_remote,
        affected_paths,
    })
}
