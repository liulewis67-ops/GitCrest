#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RepositoryError {
    InvalidPath,
    PathNotFound,
    PathPermissionDenied,
    NotRepository,
    AlreadyRepository,
    InitializationFailed,
    GitUnavailable,
    StorageUnavailable,
    RepositoryNotFound,
    StatusFailed,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DiffError {
    InvalidPath,
    PathNotFound,
    PermissionDenied,
    TooLarge,
    TimedOut,
    GitUnavailable,
    GitFailed,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ConflictError {
    InvalidPath,
    NotConflicted,
    FileNotFound,
    TooLarge,
    Binary,
    GitUnavailable,
    GitFailed,
    TimedOut,
    Io,
    StaleRevision,
    UnresolvedMarkers,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum WorkflowError {
    InvalidTarget,
    CommitNotFound,
    NoActiveOperation,
    GitUnavailable,
    TimedOut,
    TooLarge,
    GitFailed,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum GitAdapterError {
    Unavailable,
    TimedOut,
    OutputTooLarge,
    Failed,
    ReferenceAlreadyExists,
}
