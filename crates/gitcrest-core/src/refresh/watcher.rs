use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use notify::{Event, EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use tokio::{
    sync::{mpsc, watch},
    time::Instant,
};

use crate::{
    features::{repositories::RepositoryManager, status::StatusService},
    git::process::apply_git_process_defaults,
    ports::{repository::RepositoryPathPort, status::StatusReadPort},
    EventBus,
};

const EVENT_QUEUE_CAPACITY: usize = 4096;
const MAX_DIRTY_PATHS: usize = 256;
const BATCH_WINDOW: Duration = Duration::from_millis(20);
const RECONCILE_INTERVAL: Duration = Duration::from_secs(3);

const HEAVY_IGNORED_TOP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".next",
    ".nuxt",
    "dist",
    "dist-website",
    "build",
    "out",
    ".gradle",
    ".venv",
    "venv",
    "__pycache__",
    ".cache",
    ".turbo",
    "vendor",
    ".idea",
    ".vs",
];

#[derive(Clone)]
struct WatchInput {
    repo_id: String,
    scope: DirtyScope,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct DirtyScope {
    full: bool,
    paths: BTreeSet<String>,
    repository_updated: bool,
    refs_changed: bool,
    reasons: BTreeSet<String>,
}

impl DirtyScope {
    fn full(&mut self, reason: &str) {
        self.full = true;
        self.paths.clear();
        self.reasons.insert(reason.to_owned());
    }

    fn path(&mut self, path: String) {
        if !self.full {
            self.paths.insert(path);
            if self.paths.len() > MAX_DIRTY_PATHS {
                self.full("dirtyPathLimit");
            }
        }
        self.reasons.insert("workingTree".into());
    }

    fn merge(&mut self, other: Self) {
        self.repository_updated |= other.repository_updated;
        self.refs_changed |= other.refs_changed;
        self.reasons.extend(other.reasons);
        if other.full {
            self.full = true;
            self.paths.clear();
        } else if !self.full {
            self.paths.extend(other.paths);
            if self.paths.len() > MAX_DIRTY_PATHS {
                self.full("dirtyPathLimit");
            }
        }
    }

    fn is_empty(&self) -> bool {
        !self.full && self.paths.is_empty() && !self.repository_updated && !self.refs_changed
    }
}

struct WatchLocation {
    root: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
    ignored_top_dirs: HashSet<String>,
}

struct Registration {
    watcher: notify::RecommendedWatcher,
    root: PathBuf,
    pruned_mode: bool,
    watched_top_dirs: HashSet<String>,
}

struct WatchFailure {
    retry_at: Instant,
    poll_at: Instant,
}

pub async fn run<R, G>(
    repositories: RepositoryManager,
    status: StatusService<R, G>,
    events: EventBus,
    mut shutdown: watch::Receiver<bool>,
) where
    R: RepositoryPathPort + Clone + 'static,
    G: StatusReadPort + Clone + 'static,
{
    let (sender, mut receiver) = mpsc::channel::<WatchInput>(EVENT_QUEUE_CAPACITY);
    let overflowed = Arc::new(AtomicBool::new(false));
    let mut registrations = HashMap::<String, Registration>::new();
    let mut failures = HashMap::<String, WatchFailure>::new();
    let mut pending = HashMap::<String, DirtyScope>::new();
    let mut flush_at: Option<Instant> = None;
    let mut reconcile = tokio::time::interval(RECONCILE_INTERVAL);
    reconcile.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            biased;
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() {
                    break;
                }
            }
            _ = async {
                if let Some(deadline) = flush_at { tokio::time::sleep_until(deadline).await; }
                else { std::future::pending::<()>().await; }
            } => {
                flush_at = None;
                for (id, scope) in &pending {
                    let Some(registration) = registrations.get_mut(id) else { continue };
                    if scope.reasons.contains("ignoreRulesChanged") || scope.reasons.contains("excludeRules") {
                        // Keep the old watch alive until its replacement has the new ignore rules.
                        if let Ok(next) = create_registration(
                            id, registration.root.clone(), status.clone(), &sender, &overflowed,
                        ).await {
                            *registration = next;
                        }
                    } else if registration.pruned_mode && top_level_dirs_changed(registration, scope).await {
                        sync_pruned_top_level_watches(registration).await;
                    }
                }
                publish_pending(&repositories, &status, &events, &mut pending).await;
            }
            _ = async {
                tokio::select! {
                    _ = repositories.repository_opened() => {}
                    _ = reconcile.tick() => {}
                }
            } => {
                let overflow = overflowed.swap(false, Ordering::AcqRel);
                if overflow {
                    for repo_id in registrations.keys() {
                        let scope = pending.entry(repo_id.clone()).or_default();
                        scope.full("watcherQueueOverflow");
                        scope.repository_updated = true;
                        scope.refs_changed = true;
                    }
                }
                reconcile_repositories(
                    &repositories,
                    &status,
                    &sender,
                    &overflowed,
                    &mut registrations,
                    &mut failures,
                    &mut pending,
                ).await;
            }
            Some(input) = receiver.recv() => {
                pending.entry(input.repo_id).or_default().merge(input.scope);
                for _ in 1..MAX_DIRTY_PATHS {
                    let Ok(input) = receiver.try_recv() else { break };
                    pending.entry(input.repo_id).or_default().merge(input.scope);
                }
            }
        }
        // Bound latency from the first edit, even while another repo is constantly writing.
        if !pending.is_empty() && flush_at.is_none() {
            flush_at = Some(Instant::now() + BATCH_WINDOW);
        }
    }
}

async fn reconcile_repositories<R, G>(
    repositories: &RepositoryManager,
    status: &StatusService<R, G>,
    sender: &mpsc::Sender<WatchInput>,
    overflowed: &Arc<AtomicBool>,
    registrations: &mut HashMap<String, Registration>,
    failures: &mut HashMap<String, WatchFailure>,
    pending: &mut HashMap<String, DirtyScope>,
) where
    R: RepositoryPathPort + Clone + 'static,
    G: StatusReadPort + Clone + 'static,
{
    let Ok(current) = repositories.list().await else {
        return;
    };
    let current_ids = current
        .iter()
        .filter(|repository| repository.availability == "available")
        .map(|repository| repository.repo_id.clone())
        .collect::<HashSet<_>>();
    registrations.retain(|repo_id, _| current_ids.contains(repo_id));
    failures.retain(|repo_id, _| current_ids.contains(repo_id));
    let now = Instant::now();
    for repository in current
        .into_iter()
        .filter(|repository| repository.availability == "available")
    {
        if let Some(registration) = registrations.get_mut(&repository.repo_id) {
            if registration.pruned_mode {
                sync_pruned_top_level_watches(registration).await;
            }
            continue;
        }
        if let Some(failure) = failures.get_mut(&repository.repo_id) {
            if now >= failure.poll_at {
                let scope = pending.entry(repository.repo_id.clone()).or_default();
                scope.full("watcherPollingFallback");
                scope.repository_updated = true;
                failure.poll_at = now + Duration::from_secs(15);
            }
            if now < failure.retry_at {
                continue;
            }
        }
        match create_registration(
            &repository.repo_id,
            PathBuf::from(repository.path),
            status.clone(),
            sender,
            overflowed,
        )
        .await
        {
            Ok(registration) => {
                failures.remove(&repository.repo_id);
                registrations.insert(repository.repo_id.clone(), registration);
                // A snapshot taken before registration cannot cover the gap, even if recent.
                // Merge the catch-up with the first batch of actual filesystem events.
                let scope = pending.entry(repository.repo_id).or_default();
                scope.full("watcherAttached");
                scope.repository_updated = true;
                scope.refs_changed = true;
            }
            Err(()) => {
                failures
                    .entry(repository.repo_id.clone())
                    .and_modify(|failure| {
                        failure.retry_at = now + Duration::from_secs(30);
                        failure.poll_at = now + Duration::from_secs(15);
                    })
                    .or_insert(WatchFailure {
                        retry_at: now + Duration::from_secs(15),
                        poll_at: now + Duration::from_secs(5),
                    });
                let scope = pending.entry(repository.repo_id).or_default();
                scope.full("watcherUnavailable");
                scope.repository_updated = true;
            }
        }
    }
}

async fn create_registration<R, G>(
    repo_id: &str,
    root: PathBuf,
    status: StatusService<R, G>,
    sender: &mpsc::Sender<WatchInput>,
    overflowed: &Arc<AtomicBool>,
) -> Result<Registration, ()>
where
    R: RepositoryPathPort + Clone + 'static,
    G: StatusReadPort + Clone + 'static,
{
    let root = normalize_watch_path(tokio::fs::canonicalize(&root).await.map_err(|_| ())?);
    let path = root.clone();
    let (git_dir, common_dir) = match tokio::task::spawn_blocking(move || {
        git2::Repository::open(path)
            .map(|repo| (repo.path().to_owned(), repo.commondir().to_owned()))
    })
    .await
    {
        Ok(Ok(paths)) => paths,
        _ => tokio::try_join!(
            git_path(&root, "--git-dir"),
            git_path(&root, "--git-common-dir")
        )?,
    };
    let git_dir = absolute_git_path(&root, git_dir);
    let common_dir = absolute_git_path(&root, common_dir);
    let git_dir = normalize_watch_path(tokio::fs::canonicalize(&git_dir).await.unwrap_or(git_dir));
    let common_dir = normalize_watch_path(
        tokio::fs::canonicalize(&common_dir)
            .await
            .unwrap_or(common_dir),
    );
    let (pruned_top_dirs, watched_top_dirs) = classify_top_level_directories(&root).await;
    let pruned_mode = !pruned_top_dirs.is_empty();
    let callback_location = WatchLocation {
        root: root.clone(),
        git_dir: git_dir.clone(),
        common_dir: common_dir.clone(),
        ignored_top_dirs: pruned_top_dirs,
    };
    let repo_id = repo_id.to_owned();
    let sender = sender.clone();
    let status = status.clone();
    let overflowed = Arc::clone(overflowed);
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let scope = match result {
            Ok(event) => classify_event(&event, &callback_location),
            Err(_) => {
                let mut scope = DirtyScope::default();
                scope.full("watcherError");
                scope.repository_updated = true;
                scope.refs_changed = true;
                scope
            }
        };
        if scope.is_empty() {
            return;
        }
        let paths = scope.paths.iter().cloned().collect::<Vec<_>>();
        if scope.full || paths.is_empty() {
            status.invalidate(&repo_id);
        } else {
            status.invalidate_scope(&repo_id, &paths);
        }
        if sender
            .try_send(WatchInput {
                repo_id: repo_id.clone(),
                scope,
            })
            .is_err()
        {
            overflowed.store(true, Ordering::Release);
        }
    })
    .map_err(|_| ())?;

    if pruned_mode {
        // B-04 fix: watch root non-recursively and only recurse into non-ignored top-level
        // directories so heavy ignored build trees (`node_modules`, `target`, `dist`, etc.)
        // never exhaust OS watch handles or overflow the event queue.
        watcher
            .watch(&root, RecursiveMode::NonRecursive)
            .map_err(|_| ())?;
        for dir_name in &watched_top_dirs {
            let dir_path = root.join(dir_name);
            watcher
                .watch(&dir_path, RecursiveMode::Recursive)
                .map_err(|_| ())?;
        }
        watch_git_metadata(&mut watcher, &git_dir).await?;
        if common_dir != git_dir {
            watch_git_metadata(&mut watcher, &common_dir).await?;
        }
    } else {
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(|_| ())?;
        if git_dir != common_dir && !git_dir.starts_with(&root) {
            watcher
                .watch(&git_dir, RecursiveMode::Recursive)
                .map_err(|_| ())?;
        }
        if !common_dir.starts_with(&root) {
            watch_git_metadata(&mut watcher, &common_dir).await?;
        }
    }
    Ok(Registration {
        watcher,
        root,
        pruned_mode,
        watched_top_dirs,
    })
}

async fn watch_git_metadata(
    watcher: &mut notify::RecommendedWatcher,
    metadata_root: &Path,
) -> Result<(), ()> {
    watcher
        .watch(metadata_root, RecursiveMode::NonRecursive)
        .map_err(|_| ())?;
    for child in ["refs", "worktrees", "rebase-merge", "rebase-apply"] {
        let path = metadata_root.join(child);
        if tokio::fs::metadata(&path).await.is_ok() {
            let _ = watcher.watch(&path, RecursiveMode::Recursive);
        }
    }
    let info = metadata_root.join("info");
    if tokio::fs::metadata(&info).await.is_ok() {
        let _ = watcher.watch(&info, RecursiveMode::NonRecursive);
    }
    Ok(())
}

async fn classify_top_level_directories(root: &Path) -> (HashSet<String>, HashSet<String>) {
    let root = root.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let mut ignored = HashSet::new();
        let mut watched = HashSet::new();
        let Ok(entries) = std::fs::read_dir(&root) else {
            return (ignored, watched);
        };
        let repo = git2::Repository::open(&root).ok();
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == ".git" {
                continue;
            }
            let is_heavy = HEAVY_IGNORED_TOP_DIRS
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(&name));
            let is_git_ignored = repo
                .as_ref()
                .and_then(|r| r.is_path_ignored(Path::new(&name)).ok())
                .unwrap_or(false);
            if is_git_ignored || is_heavy {
                if is_git_ignored {
                    ignored.insert(name);
                } else {
                    watched.insert(name);
                }
            } else {
                watched.insert(name);
            }
        }
        (ignored, watched)
    })
    .await
    .unwrap_or_default()
}

async fn top_level_dirs_changed(registration: &mut Registration, scope: &DirtyScope) -> bool {
    if scope.full {
        return scope.reasons.contains("workingTree");
    }
    for path in scope.paths.iter().filter(|path| !path.contains('/')) {
        if registration.watched_top_dirs.contains(path)
            || tokio::fs::metadata(registration.root.join(path))
                .await
                .is_ok_and(|m| m.is_dir())
        {
            return true;
        }
    }
    false
}

async fn sync_pruned_top_level_watches(registration: &mut Registration) {
    let (_, current_watched) = classify_top_level_directories(&registration.root).await;
    registration.watched_top_dirs.retain(|name| {
        if current_watched.contains(name) {
            return true;
        }
        let _ = registration.watcher.unwatch(&registration.root.join(name));
        false
    });
    for dir_name in current_watched {
        if !registration.watched_top_dirs.contains(&dir_name) {
            let dir_path = registration.root.join(&dir_name);
            if registration
                .watcher
                .watch(&dir_path, RecursiveMode::Recursive)
                .is_ok()
            {
                registration.watched_top_dirs.insert(dir_name);
            }
        }
    }
}

async fn git_path(root: &Path, argument: &str) -> Result<PathBuf, ()> {
    let mut command = tokio::process::Command::new("git");
    apply_git_process_defaults(&mut command);
    let output = command
        .arg("-C")
        .arg(root)
        .args(["rev-parse", argument])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|_| ())?;
    if !output.status.success() {
        return Err(());
    }
    Ok(PathBuf::from(
        String::from_utf8_lossy(&output.stdout).trim(),
    ))
}

fn normalize_watch_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            let bytes = stripped.as_bytes();
            if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
                return PathBuf::from(stripped);
            }
        }
    }
    path
}

fn normalized_slash_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = if cfg!(windows) {
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            let bytes = rest.as_bytes();
            if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
                rest
            } else {
                raw.as_ref()
            }
        } else {
            raw.as_ref()
        }
    } else {
        raw.as_ref()
    };
    stripped.replace('\\', "/").trim_end_matches('/').to_owned()
}

fn strip_watch_prefix(path: &Path, prefix: &Path) -> Option<String> {
    let path_str = normalized_slash_path(path);
    let prefix_str = normalized_slash_path(prefix);
    if prefix_str.is_empty() {
        return None;
    }
    let rest = if cfg!(windows) {
        let path_lower = path_str.to_ascii_lowercase();
        let prefix_lower = prefix_str.to_ascii_lowercase();
        if path_lower == prefix_lower {
            ""
        } else if path_lower.starts_with(&prefix_lower)
            && path_str.as_bytes().get(prefix_str.len()) == Some(&b'/')
        {
            &path_str[prefix_str.len() + 1..]
        } else {
            return None;
        }
    } else if path_str == prefix_str {
        ""
    } else if let Some(rest) = path_str.strip_prefix(&prefix_str) {
        rest.strip_prefix('/')?
    } else {
        return None;
    };
    Some(rest.to_owned())
}

fn absolute_git_path(root: &Path, path: PathBuf) -> PathBuf {
    if path.is_absolute() {
        path
    } else {
        root.join(path)
    }
}

fn classify_event(event: &Event, location: &WatchLocation) -> DirtyScope {
    if matches!(event.kind, EventKind::Access(_)) {
        return DirtyScope::default();
    }
    let named_change = matches!(
        event.kind,
        EventKind::Modify(notify::event::ModifyKind::Name(_))
    );
    if named_change && !event.paths.is_empty() {
        let mut scope = DirtyScope::default();
        for path in &event.paths {
            scope.merge(classify_path(path, location));
        }
        // Editors often replace the file via rename. Only Git metadata changes need
        // branch/history reads. Ignore standalone echoes for temporary Git locks.
        return scope;
    }
    if matches!(event.kind, EventKind::Other | EventKind::Any) || event.paths.len() != 1 {
        let mut scope = DirtyScope::default();
        scope.full(if event.paths.len() > 1 {
            "renameOrMultiPath"
        } else {
            "watcherRescan"
        });
        scope.repository_updated = true;
        scope.refs_changed = true;
        return scope;
    }
    classify_path(&event.paths[0], location)
}

fn classify_path(path: &Path, location: &WatchLocation) -> DirtyScope {
    let mut scope = DirtyScope::default();
    if let Some(relative) = strip_watch_prefix(path, &location.git_dir)
        .or_else(|| strip_watch_prefix(path, &location.common_dir))
    {
        let normalized = relative.trim_start_matches('/');
        let lower = normalized.to_ascii_lowercase();
        if lower == "config" || lower == "config.worktree" || lower == "info/exclude" {
            scope.full(if lower == "info/exclude" {
                "excludeRules"
            } else {
                "gitConfig"
            });
            scope.repository_updated = true;
            return scope;
        }
        if lower == "head" {
            scope.full("headChanged");
            scope.repository_updated = true;
            scope.refs_changed = true;
            return scope;
        }
        if lower == "index" {
            scope.full("indexChanged");
            return scope;
        }
        if lower.ends_with(".lock") {
            return scope;
        }
        if lower == "packed-refs" || lower.starts_with("refs/") || lower.starts_with("logs/refs/") {
            scope.refs_changed = true;
            scope.repository_updated = true;
            scope.reasons.insert("refsChanged".into());
            return scope;
        }
        if lower.contains("rebase-")
            || lower == "merge_head"
            || lower == "cherry_pick_head"
            || lower == "revert_head"
            || lower == "sequencer"
            || lower == "bisect_log"
        {
            scope.full("gitOperationState");
            scope.repository_updated = true;
            scope.refs_changed = true;
        }
        return scope;
    }
    let Some(path_string) = strip_watch_prefix(path, &location.root) else {
        return scope;
    };
    if let Some(top_segment) = path_string.split('/').next() {
        let ignored = if cfg!(windows) {
            location
                .ignored_top_dirs
                .iter()
                .any(|dir| dir.eq_ignore_ascii_case(top_segment))
        } else {
            location.ignored_top_dirs.contains(top_segment)
        };
        if ignored {
            return scope;
        }
    }
    if path_string == ".git" {
        scope.full("gitDirectoryChanged");
        scope.repository_updated = true;
        scope.refs_changed = true;
    } else if path_string
        .rsplit('/')
        .next()
        .is_some_and(|name| name == ".gitignore")
    {
        scope.full("ignoreRulesChanged");
    } else if !path_string.is_empty() {
        scope.path(path_string);
    }
    scope
}

async fn publish_pending<R: RepositoryPathPort, G: StatusReadPort>(
    repositories: &RepositoryManager,
    status: &StatusService<R, G>,
    events: &EventBus,
    pending: &mut HashMap<String, DirtyScope>,
) {
    for (repo_id, scope) in pending.drain() {
        let paths = scope.paths.iter().cloned().collect::<Vec<_>>();
        if scope.full || paths.is_empty() {
            status.invalidate(&repo_id);
        } else {
            status.invalidate_scope(&repo_id, &paths);
        }
        if scope.full || !scope.paths.is_empty() {
            events.publish(
                Some(repo_id.clone()),
                "status.changed",
                serde_json::to_value(&scope)
                    .unwrap_or_else(|_| serde_json::json!({ "full": true })),
            );
        }
        if scope.repository_updated {
            let _ = repositories.refresh_metadata(&repo_id).await;
            events.publish(
                Some(repo_id.clone()),
                "repository.updated",
                serde_json::json!({ "reasons": scope.reasons }),
            );
        }
        if scope.refs_changed {
            events.publish(
                Some(repo_id),
                "log.refsChanged",
                serde_json::json!({ "reasons": scope.reasons }),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EventBus;
    use std::process::Command;

    fn location(root: &Path) -> WatchLocation {
        WatchLocation {
            root: root.to_path_buf(),
            git_dir: root.join(".git"),
            common_dir: root.join(".git"),
            ignored_top_dirs: HashSet::new(),
        }
    }

    #[test]
    fn coalesces_paths_and_upgrades_large_or_global_changes_to_full_refresh() {
        let mut scope = DirtyScope::default();
        scope.path("src/a.ts".into());
        scope.path("src/b.ts".into());
        let mut refs = DirtyScope {
            refs_changed: true,
            repository_updated: true,
            ..DirtyScope::default()
        };
        refs.reasons.insert("refsChanged".into());
        scope.merge(refs);
        assert_eq!(scope.paths.len(), 2);
        assert!(scope.refs_changed);

        let mut overflow = DirtyScope::default();
        for index in 0..=MAX_DIRTY_PATHS {
            overflow.path(format!("file-{index}.txt"));
        }
        assert!(overflow.full);
        assert!(overflow.paths.is_empty());
    }

    #[test]
    fn classifies_worktree_paths_and_git_metadata_into_scopes() {
        let root = PathBuf::from("C:/fixture");
        let location = location(&root);
        assert_eq!(
            classify_path(&root.join("src/a.ts"), &location).paths,
            BTreeSet::from(["src/a.ts".into()])
        );
        assert!(classify_path(&root.join(".gitignore"), &location).full);

        let head = classify_path(&root.join(".git/HEAD"), &location);
        assert!(head.full && head.repository_updated && head.refs_changed);
        assert!(classify_path(&root.join(".git/index"), &location).full);
        let refs = classify_path(&root.join(".git/refs/heads/main"), &location);
        assert!(refs.refs_changed && refs.repository_updated && !refs.full);
        assert!(classify_path(&root.join(".git/info/exclude"), &location).full);
    }

    #[test]
    fn atomic_save_tracks_both_paths_without_refreshing_refs() {
        let event = Event::new(EventKind::Modify(notify::event::ModifyKind::Name(
            notify::event::RenameMode::Both,
        )))
        .add_path(PathBuf::from("/fixture/src/old.txt"))
        .add_path(PathBuf::from("/fixture/src/new.txt"));
        let scope = classify_event(&event, &location(Path::new("/fixture")));
        assert!(!scope.repository_updated && !scope.refs_changed && !scope.full);
        assert_eq!(
            scope.paths,
            BTreeSet::from(["src/old.txt".into(), "src/new.txt".into()])
        );
    }

    #[tokio::test]
    async fn watches_external_worktree_edits_and_emits_a_mergeable_status_scope() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("watched-repo");
        std::fs::create_dir(&root).unwrap();
        let git = |arguments: &[&str]| {
            let output = Command::new("git")
                .arg("-C")
                .arg(&root)
                .args(arguments)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        git(&["init", "--quiet"]);
        git(&["config", "user.name", "Watcher Test"]);
        git(&["config", "user.email", "watcher@example.invalid"]);
        std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "--quiet", "-m", "initial"]);

        let repositories = RepositoryManager::default();
        let repository = repositories
            .open_path(root.to_str().unwrap())
            .await
            .unwrap();
        let status = StatusService::new(repositories.clone());
        let events = EventBus::default();
        let mut receiver = events.subscribe();
        let (shutdown_sender, shutdown_receiver) = watch::channel(false);
        let watcher = tokio::spawn(run(
            repositories.clone(),
            status.clone(),
            events,
            shutdown_receiver,
        ));

        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "status.changed"
                    && event.payload["full"] == true
                {
                    break;
                }
            }
        })
        .await
        .expect("initial watcher registration should request a full snapshot");

        std::fs::write(root.join("tracked.txt"), "externally edited\n").unwrap();
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "status.changed"
                    && event.payload["full"] == false
                    && event.payload["paths"]
                        .as_array()
                        .is_some_and(|paths| paths.iter().any(|path| path == "tracked.txt"))
                {
                    break;
                }
            }
        })
        .await
        .expect("external file edit should emit a path-scoped refresh");

        let partial = status
            .snapshot_paths(&repository.repo_id, &["tracked.txt".into()])
            .await
            .unwrap();
        assert_eq!(partial.files.len(), 1);
        assert_eq!(partial.files[0].path, "tracked.txt");

        git(&["add", "tracked.txt"]);
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "status.changed"
                    && event.payload["full"] == true
                    && event.payload["reasons"].as_array().is_some_and(|reasons| {
                        reasons.iter().any(|reason| reason == "indexChanged")
                    })
                {
                    break;
                }
            }
        })
        .await
        .expect("external index change should request a full snapshot");
        let indexed = status.snapshot(&repository.repo_id).await.unwrap();
        assert!(indexed.files[0]
            .categories
            .contains(&crate::domain::status::ChangeCategory::Staged));

        std::fs::write(root.join(".gitignore"), "ignored.tmp\n").unwrap();
        std::fs::write(root.join("ignored.tmp"), "ignored\n").unwrap();
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "status.changed"
                    && event.payload["full"] == true
                    && event.payload["reasons"].as_array().is_some_and(|reasons| {
                        reasons.iter().any(|reason| reason == "ignoreRulesChanged")
                    })
                {
                    break;
                }
            }
        })
        .await
        .expect("ignore rule changes should request a full snapshot");

        git(&["config", "user.name", "Updated Watcher Test"]);
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "repository.updated"
                    && event.payload["reasons"]
                        .as_array()
                        .is_some_and(|reasons| reasons.iter().any(|reason| reason == "gitConfig"))
                {
                    break;
                }
            }
        })
        .await
        .expect("Git config changes should refresh repository metadata");

        git(&["commit", "--quiet", "-m", "external commit"]);
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "log.refsChanged"
                {
                    break;
                }
            }
        })
        .await
        .expect("external ref updates should refresh branch and history views");
        let _ = shutdown_sender.send(true);
        watcher.await.unwrap();
    }

    #[test]
    fn prunes_heavy_ignored_top_level_directories_from_watch_events() {
        let root = PathBuf::from("C:/fixture");
        let location = WatchLocation {
            root: root.clone(),
            git_dir: root.join(".git"),
            common_dir: root.join(".git"),
            ignored_top_dirs: HashSet::from(["node_modules".into(), "target".into()]),
        };
        assert!(classify_path(&root.join("node_modules/pkg/index.js"), &location).is_empty());
        assert!(classify_path(&root.join("target/debug/app.exe"), &location).is_empty());
        assert_eq!(
            classify_path(&root.join("src/main.rs"), &location).paths,
            BTreeSet::from(["src/main.rs".into()])
        );
    }

    #[tokio::test]
    async fn catches_edits_between_first_snapshot_and_watcher_registration() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("recent-snap-repo");
        std::fs::create_dir(&root).unwrap();
        let git = |arguments: &[&str]| {
            let mut command = Command::new("git");
            crate::git::process::apply_std_git_process_defaults(&mut command);
            let output = command
                .arg("-C")
                .arg(&root)
                .args(arguments)
                .output()
                .unwrap();
            assert!(output.status.success());
        };
        git(&["init", "--quiet"]);
        git(&["config", "user.name", "Watcher Test"]);
        git(&["config", "user.email", "watcher@example.invalid"]);
        std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "--quiet", "-m", "initial"]);

        let repositories = RepositoryManager::default();
        let repository = repositories
            .open_path(root.to_str().unwrap())
            .await
            .unwrap();
        let status = StatusService::new(repositories.clone());
        // Complete an initial fast snapshot right before starting the watcher.
        let _ = status
            .snapshot_fast_cached(&repository.repo_id)
            .await
            .unwrap();
        std::fs::write(root.join("tracked.txt"), "edited during startup\n").unwrap();

        let events = EventBus::default();
        let mut receiver = events.subscribe();
        let (shutdown_sender, shutdown_receiver) = watch::channel(false);
        let watcher = tokio::spawn(run(
            repositories.clone(),
            status.clone(),
            events,
            shutdown_receiver,
        ));

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "status.changed"
                {
                    break;
                }
            }
        })
        .await
        .expect("registration must cover edits before the watch was live");
        let current = status
            .snapshot_fast_cached(&repository.repo_id)
            .await
            .unwrap();
        assert_eq!(current.files.len(), 1);
        assert_eq!(current.files[0].path, "tracked.txt");
        let _ = shutdown_sender.send(true);
        watcher.await.unwrap();
    }

    #[tokio::test]
    async fn watches_nested_edits_when_pruned_mode_skips_ignored_top_dirs() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("pruned-watched-repo");
        std::fs::create_dir_all(root.join("src/nested")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        let git = |arguments: &[&str]| {
            let mut command = Command::new("git");
            crate::git::process::apply_std_git_process_defaults(&mut command);
            let output = command
                .arg("-C")
                .arg(&root)
                .args(arguments)
                .output()
                .unwrap();
            assert!(output.status.success());
        };
        git(&["init", "--quiet"]);
        git(&["config", "user.name", "Watcher Test"]);
        git(&["config", "user.email", "watcher@example.invalid"]);
        std::fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
        std::fs::write(root.join("src/nested/app.js"), "console.log(1);\n").unwrap();
        std::fs::write(root.join("node_modules/pkg/index.js"), "ignored\n").unwrap();
        git(&["add", ".gitignore", "src/nested/app.js"]);
        git(&["commit", "--quiet", "-m", "initial"]);

        let repositories = RepositoryManager::default();
        let repository = repositories
            .open_path(root.to_str().unwrap())
            .await
            .unwrap();
        let status = StatusService::new(repositories.clone());
        let events = EventBus::default();
        let mut receiver = events.subscribe();
        let (shutdown_sender, shutdown_receiver) = watch::channel(false);
        let watcher = tokio::spawn(run(
            repositories.clone(),
            status.clone(),
            events,
            shutdown_receiver,
        ));

        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "status.changed"
                    && event.payload["full"] == true
                {
                    break;
                }
            }
        })
        .await
        .expect("watcher should attach in pruned mode");

        std::fs::write(root.join("src/nested/app.js"), "console.log(2);\n").unwrap();
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.repo_id.as_deref() == Some(&repository.repo_id)
                    && event.event_type == "status.changed"
                    && (event.payload["full"] == true
                        || event.payload["paths"]
                            .as_array()
                            .is_some_and(|paths| paths.iter().any(|p| p == "src/nested/app.js")))
                {
                    break;
                }
            }
        })
        .await
        .expect("nested edit in pruned mode should emit status.changed");

        // A newly created directory needs its recursive watch before reporting creation.
        std::fs::create_dir(root.join("fresh")).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let event = receiver.recv().await.unwrap();
                if event.event_type == "status.changed"
                    && event.payload["paths"]
                        .as_array()
                        .is_some_and(|paths| paths.iter().any(|p| p == "fresh"))
                {
                    break;
                }
            }
        })
        .await
        .expect("new directory should be watched immediately");

        // Simulate autosave / a build writing more frequently than the batching window.
        // If every write resets the timer, the event will never arrive during this loop.
        tokio::time::timeout(Duration::from_secs(1), async {
            let mut saves = tokio::time::interval(Duration::from_millis(15));
            loop {
                tokio::select! {
                    _ = saves.tick() => {
                        std::fs::write(root.join("fresh/live.txt"), "saving\n").unwrap();
                    }
                    event = receiver.recv() => {
                        let event = event.unwrap();
                        if event.event_type == "status.changed"
                            && event.payload["paths"].as_array().is_some_and(|paths| paths.iter().any(|p| p == "fresh/live.txt"))
                        {
                            break;
                        }
                    }
                }
            }
        }).await.expect("publish before the writer goes quiet");

        let _ = shutdown_sender.send(true);
        watcher.await.unwrap();
    }
}
