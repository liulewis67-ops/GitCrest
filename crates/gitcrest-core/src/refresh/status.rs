use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use tokio::sync::watch;

use crate::{
    domain::{error::RepositoryError, status::StatusSnapshot},
    ports::{repository::RepositoryPathPort, status::StatusReadPort},
};

use super::snapshots::StatusSnapshotCache;

type FlightResult = Result<Arc<StatusSnapshot>, RepositoryError>;
type FlightReceiver = watch::Receiver<Option<FlightResult>>;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum FlightKey {
    Full {
        repo_id: String,
        version: u64,
    },
    FastFull {
        repo_id: String,
        version: u64,
    },
    Paths {
        repo_id: String,
        version: u64,
        paths: Vec<String>,
    },
}

#[derive(Default)]
struct SingleFlightMap {
    flights: Mutex<HashMap<FlightKey, FlightReceiver>>,
}

struct FlightCleanupGuard {
    map: Arc<SingleFlightMap>,
    key: Option<FlightKey>,
}

impl Drop for FlightCleanupGuard {
    fn drop(&mut self) {
        if let Some(key) = self.key.take() {
            let mut flights = self
                .map
                .flights
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            flights.remove(&key);
        }
    }
}

enum FlightRole {
    Leader(watch::Sender<Option<FlightResult>>, FlightCleanupGuard),
    Follower(FlightReceiver),
}

impl SingleFlightMap {
    fn enter(self: &Arc<Self>, key: FlightKey) -> FlightRole {
        let mut flights = self
            .flights
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(rx) = flights.get(&key) {
            return FlightRole::Follower(rx.clone());
        }
        let (tx, rx) = watch::channel(None);
        flights.insert(key.clone(), rx);
        FlightRole::Leader(
            tx,
            FlightCleanupGuard {
                map: Arc::clone(self),
                key: Some(key),
            },
        )
    }
}

#[derive(Clone)]
pub(crate) struct StatusSnapshotRefreshService<R, G> {
    repository_paths: R,
    git: G,
    cache: StatusSnapshotCache,
    in_flight: Arc<SingleFlightMap>,
}

impl<R: RepositoryPathPort, G: StatusReadPort> StatusSnapshotRefreshService<R, G> {
    pub(crate) fn new(repository_paths: R, git: G) -> Self {
        Self {
            repository_paths,
            git,
            cache: StatusSnapshotCache::default(),
            in_flight: Arc::new(SingleFlightMap::default()),
        }
    }

    pub(crate) fn invalidate(&self, repo_id: &str, paths: &[String]) {
        self.cache.invalidate(repo_id, paths.is_empty(), paths);
    }

    pub(crate) fn has_recent_full_snapshot(
        &self,
        repo_id: &str,
        within: std::time::Duration,
    ) -> bool {
        self.cache.has_recent_full_snapshot(repo_id, within)
    }

    /// Force-refresh fast full status read without scanning gitignored trees (B-01).
    pub(crate) async fn snapshot_fast(
        &self,
        repo_id: &str,
    ) -> Result<StatusSnapshot, RepositoryError> {
        let version = self.cache.version(repo_id);
        let snapshot = self.read_fast_full(repo_id, version).await?;
        Ok((*snapshot).clone())
    }

    /// Cached fast full status read (no ignored files) with single-flight deduplication.
    pub(crate) async fn snapshot_fast_cached(
        &self,
        repo_id: &str,
    ) -> Result<StatusSnapshot, RepositoryError> {
        loop {
            let version = self.cache.version(repo_id);
            if let Some(snapshot) = self.cache.fast_full(repo_id) {
                return Ok((*snapshot).clone());
            }
            let key = FlightKey::FastFull {
                repo_id: repo_id.to_owned(),
                version,
            };
            match self.in_flight.enter(key) {
                FlightRole::Leader(tx, _guard) => {
                    let result = self.read_fast_full(repo_id, version).await;
                    let _ = tx.send(Some(result.clone()));
                    return result.map(|arc| (*arc).clone());
                }
                FlightRole::Follower(mut rx) => {
                    if let Ok(guard) = rx.wait_for(|value| value.is_some()).await {
                        if let Some(result) = guard.as_ref() {
                            return result.clone().map(|arc| (*arc).clone());
                        }
                    }
                }
            }
        }
    }

    /// On-demand ignored file listing for when the user expands the Ignored section.
    pub(crate) async fn snapshot_ignored(
        &self,
        repo_id: &str,
    ) -> Result<StatusSnapshot, RepositoryError> {
        let path = self.repository_paths.read_repository_path(repo_id).await?;
        self.git
            .read_ignored_status(repo_id.to_owned(), &path)
            .await
            .map_err(map_status_error)
    }

    async fn read_fast_full(
        &self,
        repo_id: &str,
        version: u64,
    ) -> Result<Arc<StatusSnapshot>, RepositoryError> {
        let path = self.repository_paths.read_repository_path(repo_id).await?;
        let snapshot = Arc::new(
            self.git
                .read_status_fast(repo_id.to_owned(), &path, &[])
                .await
                .map_err(map_status_error)?,
        );
        self.cache
            .store_fast_full(repo_id, version, Arc::clone(&snapshot));
        Ok(snapshot)
    }

    /// Force-refresh full status read (also used by mutation preflights).
    /// Always runs a fresh Git status and never coalesces with cached reads.
    pub(crate) async fn snapshot(&self, repo_id: &str) -> Result<StatusSnapshot, RepositoryError> {
        let version = self.cache.version(repo_id);
        let snapshot = self.read_full(repo_id, version).await?;
        Ok((*snapshot).clone())
    }

    /// Cached full status read with single-flight deduplication per `(repo_id, version)`.
    pub(crate) async fn snapshot_cached(
        &self,
        repo_id: &str,
    ) -> Result<StatusSnapshot, RepositoryError> {
        loop {
            let version = self.cache.version(repo_id);
            if let Some(snapshot) = self.cache.full(repo_id) {
                return Ok((*snapshot).clone());
            }
            let key = FlightKey::Full {
                repo_id: repo_id.to_owned(),
                version,
            };
            match self.in_flight.enter(key) {
                FlightRole::Leader(tx, _guard) => {
                    let result = self.read_full(repo_id, version).await;
                    let _ = tx.send(Some(result.clone()));
                    return result.map(|arc| (*arc).clone());
                }
                FlightRole::Follower(mut rx) => {
                    if let Ok(guard) = rx.wait_for(|value| value.is_some()).await {
                        if let Some(result) = guard.as_ref() {
                            return result.clone().map(|arc| (*arc).clone());
                        }
                    }
                    // Leader dropped before completing; retry cleanly.
                }
            }
        }
    }

    async fn read_full(
        &self,
        repo_id: &str,
        version: u64,
    ) -> Result<Arc<StatusSnapshot>, RepositoryError> {
        let path = self.repository_paths.read_repository_path(repo_id).await?;
        let snapshot = Arc::new(
            self.git
                .read_status(repo_id.to_owned(), &path, &[])
                .await
                .map_err(map_status_error)?,
        );
        self.cache
            .store_full(repo_id, version, Arc::clone(&snapshot));
        Ok(snapshot)
    }

    /// Force-refresh path-scoped status read.
    pub(crate) async fn snapshot_paths(
        &self,
        repo_id: &str,
        paths: &[String],
    ) -> Result<StatusSnapshot, RepositoryError> {
        let version = self.cache.version(repo_id);
        let snapshot = self.read_paths(repo_id, paths, version).await?;
        Ok((*snapshot).clone())
    }

    /// Cached path-scoped status read with single-flight deduplication per `(repo_id, version, canonical_paths)`.
    pub(crate) async fn snapshot_paths_cached(
        &self,
        repo_id: &str,
        paths: &[String],
    ) -> Result<StatusSnapshot, RepositoryError> {
        let mut canonical_paths = paths.to_vec();
        canonical_paths.sort();
        canonical_paths.dedup();

        loop {
            let version = self.cache.version(repo_id);
            if let Some(snapshot) = self.cache.paths(repo_id, paths) {
                return Ok(snapshot);
            }
            let key = FlightKey::Paths {
                repo_id: repo_id.to_owned(),
                version,
                paths: canonical_paths.clone(),
            };
            match self.in_flight.enter(key) {
                FlightRole::Leader(tx, _guard) => {
                    let result = self.read_paths(repo_id, &canonical_paths, version).await;
                    let _ = tx.send(Some(result.clone()));
                    return result.map(|arc| (*arc).clone());
                }
                FlightRole::Follower(mut rx) => {
                    if let Ok(guard) = rx.wait_for(|value| value.is_some()).await {
                        if let Some(result) = guard.as_ref() {
                            return result.clone().map(|arc| (*arc).clone());
                        }
                    }
                    // Leader dropped before completing; retry cleanly.
                }
            }
        }
    }

    async fn read_paths(
        &self,
        repo_id: &str,
        paths: &[String],
        version: u64,
    ) -> Result<Arc<StatusSnapshot>, RepositoryError> {
        let path = self.repository_paths.read_repository_path(repo_id).await?;
        let snapshot = Arc::new(
            self.git
                .read_status(repo_id.to_owned(), &path, paths)
                .await
                .map_err(map_status_error)?,
        );
        self.cache.store_paths(repo_id, version, paths, &snapshot);
        Ok(snapshot)
    }
}

fn map_status_error(error: std::io::Error) -> RepositoryError {
    match error.kind() {
        std::io::ErrorKind::InvalidInput => RepositoryError::InvalidPath,
        std::io::ErrorKind::NotFound => RepositoryError::GitUnavailable,
        std::io::ErrorKind::PermissionDenied => RepositoryError::PathPermissionDenied,
        _ => RepositoryError::StatusFailed,
    }
}

#[cfg(test)]
mod tests {
    use std::{
        path::{Path, PathBuf},
        sync::atomic::{AtomicUsize, Ordering},
    };

    use tokio::sync::Notify;

    use super::*;
    use crate::domain::status::{ChangeCategory, ChangeKind, StatusFile};

    #[derive(Clone)]
    struct StubRepoPaths;

    impl RepositoryPathPort for StubRepoPaths {
        async fn read_repository_path(&self, _repo_id: &str) -> Result<PathBuf, RepositoryError> {
            Ok(PathBuf::from("/tmp/repo"))
        }
    }

    #[derive(Clone)]
    struct BlockingStatusGit {
        calls: Arc<AtomicUsize>,
        started: Arc<Notify>,
        release: Arc<Notify>,
        refreshed_at_ms: Arc<AtomicUsize>,
    }

    impl StatusReadPort for BlockingStatusGit {
        async fn read_status(
            &self,
            repo_id: String,
            _path: &Path,
            paths: &[String],
        ) -> Result<StatusSnapshot, std::io::Error> {
            let call_index = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
            self.started.notify_waiters();
            self.release.notified().await;
            let ts = self.refreshed_at_ms.fetch_add(10, Ordering::SeqCst) as i64 + 100;
            Ok(StatusSnapshot {
                repo_id,
                refreshed_at_ms: ts,
                files: vec![StatusFile {
                    path: paths
                        .first()
                        .cloned()
                        .unwrap_or_else(|| format!("file-{call_index}.rs")),
                    original_path: None,
                    index_status: ".".into(),
                    worktree_status: "M".into(),
                    kind: ChangeKind::Modified,
                    categories: vec![ChangeCategory::Unstaged],
                    mode_changed: false,
                }],
            })
        }
    }

    #[tokio::test]
    async fn concurrent_cached_full_reads_coalesce_into_single_git_call() {
        let git = BlockingStatusGit {
            calls: Arc::new(AtomicUsize::new(0)),
            started: Arc::new(Notify::new()),
            release: Arc::new(Notify::new()),
            refreshed_at_ms: Arc::new(AtomicUsize::new(0)),
        };
        let service = StatusSnapshotRefreshService::new(StubRepoPaths, git.clone());

        let s1 = service.clone();
        let s2 = service.clone();
        let s3 = service.clone();
        let started_fut = git.started.notified();
        let t1 = tokio::spawn(async move { s1.snapshot_cached("repo-1").await });
        started_fut.await;
        let t2 = tokio::spawn(async move { s2.snapshot_cached("repo-1").await });
        let t3 = tokio::spawn(async move { s3.snapshot_cached("repo-1").await });
        tokio::task::yield_now().await;
        git.release.notify_waiters();

        let (r1, r2, r3) = tokio::join!(t1, t2, t3);
        let snap1 = r1.unwrap().unwrap();
        let snap2 = r2.unwrap().unwrap();
        let snap3 = r3.unwrap().unwrap();
        assert_eq!(git.calls.load(Ordering::SeqCst), 1);
        assert_eq!(snap1, snap2);
        assert_eq!(snap2, snap3);
    }

    #[tokio::test]
    async fn concurrent_cached_path_reads_coalesce_regardless_of_path_order() {
        let git = BlockingStatusGit {
            calls: Arc::new(AtomicUsize::new(0)),
            started: Arc::new(Notify::new()),
            release: Arc::new(Notify::new()),
            refreshed_at_ms: Arc::new(AtomicUsize::new(0)),
        };
        let service = StatusSnapshotRefreshService::new(StubRepoPaths, git.clone());

        let s1 = service.clone();
        let s2 = service.clone();
        let started_fut = git.started.notified();
        let t1 = tokio::spawn(async move {
            s1.snapshot_paths_cached("repo-1", &["b.rs".into(), "a.rs".into()])
                .await
        });
        started_fut.await;
        let t2 = tokio::spawn(async move {
            s2.snapshot_paths_cached("repo-1", &["a.rs".into(), "b.rs".into()])
                .await
        });
        tokio::task::yield_now().await;
        git.release.notify_waiters();

        let (r1, r2) = tokio::join!(t1, t2);
        assert_eq!(r1.unwrap().unwrap(), r2.unwrap().unwrap());
        assert_eq!(git.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn invalidation_during_in_flight_prevents_stale_cache_pollution_and_force_refresh_bypasses(
    ) {
        let git = BlockingStatusGit {
            calls: Arc::new(AtomicUsize::new(0)),
            started: Arc::new(Notify::new()),
            release: Arc::new(Notify::new()),
            refreshed_at_ms: Arc::new(AtomicUsize::new(0)),
        };
        let service = StatusSnapshotRefreshService::new(StubRepoPaths, git.clone());

        let s1 = service.clone();
        let started_fut = git.started.notified();
        let stale_task = tokio::spawn(async move { s1.snapshot_cached("repo-1").await });
        started_fut.await;

        // Invalidate while the first flight is still running.
        service.invalidate("repo-1", &[]);
        git.release.notify_one();
        let stale = stale_task.await.unwrap().unwrap();
        assert_eq!(stale.files[0].path, "file-1.rs");

        // Stale result must NOT have been stored into the new cache version.
        let s2 = service.clone();
        let started_fut2 = git.started.notified();
        let fresh_task = tokio::spawn(async move { s2.snapshot_cached("repo-1").await });
        started_fut2.await;
        git.release.notify_one();
        let fresh = fresh_task.await.unwrap().unwrap();
        assert_eq!(fresh.files[0].path, "file-2.rs");
        assert_eq!(git.calls.load(Ordering::SeqCst), 2);

        // Explicit force-refresh `snapshot()` must bypass cache and execute a fresh read.
        let s3 = service.clone();
        let started_fut3 = git.started.notified();
        let forced_task = tokio::spawn(async move { s3.snapshot("repo-1").await });
        started_fut3.await;
        git.release.notify_one();
        let forced = forced_task.await.unwrap().unwrap();
        assert_eq!(forced.files[0].path, "file-3.rs");
        assert_eq!(git.calls.load(Ordering::SeqCst), 3);
    }
}
