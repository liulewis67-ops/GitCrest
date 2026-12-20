use std::{future::Future, path::Path, pin::Pin};

use crate::domain::{branch::BranchReference, error::GitAdapterError};

pub(crate) trait BranchGitPort: Send + Sync {
    fn reference_activity<'a>(
        &'a self,
        _repository_path: &'a Path,
    ) -> BranchGitFuture<'a, std::collections::HashMap<String, i64>> {
        Box::pin(async { Ok(std::collections::HashMap::new()) })
    }
    fn paths_changed_between_oids<'a>(
        &'a self,
        repository_path: &'a Path,
        current_oid: &'a str,
        target_oid: &'a str,
    ) -> BranchGitFuture<'a, Vec<String>>;
    fn validate_name<'a>(
        &'a self,
        repository_path: &'a Path,
        name: &'a str,
    ) -> BranchGitFuture<'a, bool>;

    fn list_references<'a>(
        &'a self,
        repository_path: &'a Path,
    ) -> BranchGitFuture<'a, Vec<BranchReference>>;

    /// Fast first-paint branch listing (B-03): reads all refs and committer timestamps in one
    /// `for-each-ref` call, computing `upstream:track` only for `current_branch` so repositories
    /// with thousands of branches open in milliseconds.
    fn list_references_fast<'a>(
        &'a self,
        repository_path: &'a Path,
        _current_branch: Option<&'a str>,
    ) -> BranchGitFuture<'a, Vec<BranchReference>> {
        self.list_references(repository_path)
    }

    fn unmerged_commit_count<'a>(
        &'a self,
        repository_path: &'a Path,
        current: &'a str,
        branch: &'a str,
    ) -> BranchGitFuture<'a, u32>;

    fn paths_changed_between<'a>(
        &'a self,
        repository_path: &'a Path,
        current: &'a str,
        target: &'a str,
    ) -> BranchGitFuture<'a, Vec<String>>;
}

pub(crate) type BranchGitFuture<'a, T> =
    Pin<Box<dyn Future<Output = Result<T, GitAdapterError>> + Send + 'a>>;
