use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};

use sha2::{Digest, Sha256};

use super::dto::{
    CommitFileIntent, CommitFileSource, CommitRequest, CommitSelection, SelectionCommitIntent,
};
use crate::domain::status::StatusSnapshot;

const MAX_COMMIT_MESSAGE_BYTES: usize = 64 * 1024;
const MAX_SELECTION_INTENT_FILES: usize = 10_000;
const MAX_REQUEST_ID_BYTES: usize = 128;
const MAX_RECORDED_COMMIT_REQUESTS: usize = 512;

#[derive(Debug, PartialEq, Eq)]
pub enum CommitError {
    EmptyMessage,
    MessageTooLarge,
    MessageContainsNul,
    NoStagedChanges,
    ConflictsMustBeResolved,
    AmendRequiresHead,
    InvalidSelection,
    StaleSelection,
    EmptySelection,
    InvalidRequestId,
    ConflictingRequestId,
}

pub fn validate_message(message: &str) -> Result<(), CommitError> {
    if message.trim().is_empty() {
        return Err(CommitError::EmptyMessage);
    }
    if message.len() > MAX_COMMIT_MESSAGE_BYTES {
        return Err(CommitError::MessageTooLarge);
    }
    if message.contains('\0') {
        return Err(CommitError::MessageContainsNul);
    }
    Ok(())
}

pub fn validate_snapshot(snapshot: &StatusSnapshot) -> Result<(), CommitError> {
    if snapshot.files.iter().any(|file| file.is_conflicted()) {
        return Err(CommitError::ConflictsMustBeResolved);
    }
    if !snapshot
        .files
        .iter()
        .any(|file| file.has_changes_for_scope(crate::domain::diff::DiffScope::Index))
    {
        return Err(CommitError::NoStagedChanges);
    }
    Ok(())
}

pub fn validate_snapshot_no_conflicts(snapshot: &StatusSnapshot) -> Result<(), CommitError> {
    if snapshot.files.iter().any(|file| file.is_conflicted()) {
        return Err(CommitError::ConflictsMustBeResolved);
    }
    Ok(())
}

pub fn validate_selection_shape(selections: &[CommitSelection]) -> Result<(), CommitError> {
    if selections.len() > 512 {
        return Err(CommitError::InvalidSelection);
    }
    let mut paths = HashSet::new();
    for selection in selections {
        if selection.path.is_empty()
            || selection.revision.is_empty()
            || selection.selections.is_empty()
            || !paths.insert(&selection.path)
        {
            return Err(CommitError::InvalidSelection);
        }
    }
    Ok(())
}

pub fn validate_commit_path(path: &str) -> Result<(), CommitError> {
    if path.is_empty()
        || path.contains('\0')
        || path.contains('\r')
        || path.contains('\n')
        || path.contains('\\')
        || path.starts_with('/')
        || path.ends_with('/')
        || path.starts_with(':')
    {
        return Err(CommitError::InvalidSelection);
    }
    for component in path.split('/') {
        if component.is_empty() || component == "." || component == ".." {
            return Err(CommitError::InvalidSelection);
        }
    }
    Ok(())
}

pub fn validate_selection_intent(
    intent: &SelectionCommitIntent,
    amend: bool,
    legacy_selections: &[CommitSelection],
) -> Result<(), CommitError> {
    if !legacy_selections.is_empty() {
        return Err(CommitError::InvalidSelection);
    }
    if intent.request_id.trim().is_empty()
        || intent.request_id.len() > MAX_REQUEST_ID_BYTES
        || intent
            .request_id
            .chars()
            .any(|ch| ch.is_control() || ch == '\0')
    {
        return Err(CommitError::InvalidRequestId);
    }
    if intent.files.is_empty() && !amend {
        return Err(CommitError::EmptySelection);
    }
    if intent.files.len() > MAX_SELECTION_INTENT_FILES {
        return Err(CommitError::InvalidSelection);
    }
    let mut paths = HashSet::with_capacity(intent.files.len());
    for file in &intent.files {
        validate_commit_path(file.path())?;
        if !paths.insert(file.path()) {
            return Err(CommitError::InvalidSelection);
        }
        match file {
            CommitFileIntent::Whole {
                expected_revision, ..
            } => {
                if let Some(revision) = expected_revision {
                    if revision.trim().is_empty() {
                        return Err(CommitError::InvalidSelection);
                    }
                }
            }
            CommitFileIntent::Hunks {
                revision,
                selections,
                ..
            } => {
                if revision.trim().is_empty() || selections.is_empty() {
                    return Err(CommitError::InvalidSelection);
                }
            }
        }
    }
    Ok(())
}

pub fn request_fingerprint(request: &CommitRequest) -> String {
    let mut hasher = Sha256::new();
    hasher.update(request.message.as_bytes());
    hasher.update([
        0u8,
        request.amend as u8,
        request.sign_off as u8,
        request.sign as u8,
    ]);
    if let Some(intent) = &request.intent {
        hasher.update(b"selection\0");
        match &intent.expected_head {
            None => hasher.update(b"head:any\0"),
            Some(None) => hasher.update(b"head:unborn\0"),
            Some(Some(oid)) => {
                hasher.update(b"head:");
                hasher.update(oid.as_bytes());
                hasher.update([0u8]);
            }
        }
        let mut sorted: Vec<&CommitFileIntent> = intent.files.iter().collect();
        sorted.sort_by(|a, b| a.path().cmp(b.path()));
        for file in sorted {
            hasher.update(file.path().as_bytes());
            hasher.update([0u8]);
            hasher.update(match file.source() {
                CommitFileSource::Index => b"index\0".as_slice(),
                CommitFileSource::WorkingTree => b"worktree\0".as_slice(),
            });
            match file {
                CommitFileIntent::Whole {
                    expected_revision, ..
                } => {
                    hasher.update(b"whole\0");
                    if let Some(rev) = expected_revision {
                        hasher.update(rev.as_bytes());
                    }
                    hasher.update([0u8]);
                }
                CommitFileIntent::Hunks {
                    revision,
                    selections,
                    ..
                } => {
                    hasher.update(b"hunks\0");
                    hasher.update(revision.as_bytes());
                    hasher.update([0u8]);
                    for sel in selections {
                        hasher.update(sel.hunk_index.to_le_bytes());
                        hasher.update(sel.row_index.unwrap_or(usize::MAX).to_le_bytes());
                        hasher.update([match sel.side {
                            None => 0u8,
                            Some(crate::domain::diff::DiffRowSide::Old) => 1u8,
                            Some(crate::domain::diff::DiffRowSide::New) => 2u8,
                        }]);
                    }
                }
            }
        }
    }
    format!("{:x}", hasher.finalize())
}

#[derive(Clone, Debug)]
struct RecordedCommitRequest {
    fingerprint: String,
    task_id: String,
}

#[derive(Clone, Default)]
pub(crate) struct CommitRequestRegistry {
    inner: Arc<Mutex<CommitRequestRegistryInner>>,
}

#[derive(Default)]
struct CommitRequestRegistryInner {
    entries: HashMap<(String, String), RecordedCommitRequest>,
    order: VecDeque<(String, String)>,
}

pub(crate) enum RequestDeduplication {
    ExistingTask(String),
    Conflict,
    New,
}

impl CommitRequestRegistry {
    pub(crate) fn check(
        &self,
        repo_id: &str,
        request_id: &str,
        fingerprint: &str,
    ) -> RequestDeduplication {
        let Ok(guard) = self.inner.lock() else {
            return RequestDeduplication::New;
        };
        match guard
            .entries
            .get(&(repo_id.to_owned(), request_id.to_owned()))
        {
            Some(entry) if entry.fingerprint == fingerprint => {
                RequestDeduplication::ExistingTask(entry.task_id.clone())
            }
            Some(_) => RequestDeduplication::Conflict,
            None => RequestDeduplication::New,
        }
    }

    pub(crate) fn record(
        &self,
        repo_id: String,
        request_id: String,
        fingerprint: String,
        task_id: String,
    ) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        let key = (repo_id, request_id);
        if !guard.entries.contains_key(&key) {
            guard.order.push_back(key.clone());
        }
        guard.entries.insert(
            key,
            RecordedCommitRequest {
                fingerprint,
                task_id,
            },
        );
        while guard.entries.len() > MAX_RECORDED_COMMIT_REQUESTS {
            if let Some(oldest) = guard.order.pop_front() {
                guard.entries.remove(&oldest);
            } else {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_commit_messages_without_trimming_the_message() {
        assert_eq!(validate_message("\n  "), Err(CommitError::EmptyMessage));
        assert_eq!(
            validate_message("subject\0body"),
            Err(CommitError::MessageContainsNul)
        );
        assert_eq!(
            validate_message(&"x".repeat(MAX_COMMIT_MESSAGE_BYTES + 1)),
            Err(CommitError::MessageTooLarge)
        );
        assert_eq!(validate_message("  subject  \n\nbody\n"), Ok(()));
    }

    #[test]
    fn validates_selection_intent_and_paths() {
        use super::super::dto::{CommitDiffSelection, CommitSelectionMode};

        let empty = SelectionCommitIntent {
            mode: CommitSelectionMode::Selection,
            files: vec![],
            expected_head: None,
            request_id: "req-1".into(),
        };
        assert_eq!(
            validate_selection_intent(&empty, false, &[]),
            Err(CommitError::EmptySelection)
        );
        assert_eq!(validate_selection_intent(&empty, true, &[]), Ok(()));

        for bad_path in [
            "",
            "/abs.txt",
            "../escape.txt",
            "a/../b",
            "a\\b.txt",
            ":(top)a",
            "dir/",
        ] {
            assert_eq!(
                validate_commit_path(bad_path),
                Err(CommitError::InvalidSelection),
                "expected invalid path: {bad_path}"
            );
        }
        for ok_path in ["a.txt", "src/foo bar [1].ts", "目录/文件.md", ".env.local"] {
            assert_eq!(
                validate_commit_path(ok_path),
                Ok(()),
                "expected valid path: {ok_path}"
            );
        }

        let dup = SelectionCommitIntent {
            mode: CommitSelectionMode::Selection,
            files: vec![
                CommitFileIntent::Whole {
                    path: "a.txt".into(),
                    source: CommitFileSource::WorkingTree,
                    expected_revision: None,
                },
                CommitFileIntent::Hunks {
                    path: "a.txt".into(),
                    source: CommitFileSource::Index,
                    revision: "rev-1".into(),
                    selections: vec![CommitDiffSelection {
                        hunk_index: 0,
                        row_index: None,
                        side: None,
                    }],
                },
            ],
            expected_head: None,
            request_id: "req-dup".into(),
        };
        assert_eq!(
            validate_selection_intent(&dup, false, &[]),
            Err(CommitError::InvalidSelection)
        );
    }

    #[test]
    fn deduplicates_commit_requests_by_request_id_and_fingerprint() {
        let registry = CommitRequestRegistry::default();
        assert!(matches!(
            registry.check("repo-1", "req-1", "fp-a"),
            RequestDeduplication::New
        ));
        registry.record(
            "repo-1".into(),
            "req-1".into(),
            "fp-a".into(),
            "task-1".into(),
        );
        assert!(matches!(
            registry.check("repo-1", "req-1", "fp-a"),
            RequestDeduplication::ExistingTask(ref id) if id == "task-1"
        ));
        assert!(matches!(
            registry.check("repo-1", "req-1", "fp-b"),
            RequestDeduplication::Conflict
        ));
        assert!(matches!(
            registry.check("repo-2", "req-1", "fp-b"),
            RequestDeduplication::New
        ));
    }
}
