use std::{io, path::Path};

use crate::domain::status::StatusSnapshot;

pub(crate) trait StatusReadPort: Send + Sync {
    async fn read_status(
        &self,
        repo_id: String,
        repository_path: &Path,
        paths: &[String],
    ) -> Result<StatusSnapshot, io::Error>;

    async fn read_status_fast(
        &self,
        repo_id: String,
        repository_path: &Path,
        paths: &[String],
    ) -> Result<StatusSnapshot, io::Error> {
        self.read_status(repo_id, repository_path, paths).await
    }

    async fn read_ignored_status(
        &self,
        repo_id: String,
        repository_path: &Path,
    ) -> Result<StatusSnapshot, io::Error> {
        let mut snapshot = self.read_status(repo_id, repository_path, &[]).await?;
        snapshot.files.retain(|file| file.is_ignored());
        Ok(snapshot)
    }
}
