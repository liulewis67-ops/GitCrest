use serde::{Deserialize, Serialize};

use crate::{api::workflow::WorkflowOperationDto, domain::remote::PushTags};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RemoteBranchDeleteQuery {
    pub(super) remote_name: String,
    pub(super) remote_branch: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RemoteBranchDeletePreviewDto {
    pub(super) repo_id: String,
    pub(super) remote_name: String,
    pub(super) remote_branch: String,
    pub(super) target_ref: String,
    pub(super) expected_remote_oid: String,
    pub(super) current_head_oid: Option<String>,
    pub(super) commits_only_on_remote: u32,
    pub(super) affected_paths: Vec<String>,
    pub(super) omitted_path_count: u32,
    pub(super) operation_in_progress: Option<WorkflowOperationDto>,
    pub(super) preview_revision: String,
    pub(super) can_delete: bool,
}

impl From<super::service::RemoteBranchDeletePreview> for RemoteBranchDeletePreviewDto {
    fn from(preview: super::service::RemoteBranchDeletePreview) -> Self {
        Self {
            repo_id: preview.repo_id,
            remote_name: preview.remote_name,
            remote_branch: preview.remote_branch,
            target_ref: preview.target_ref,
            expected_remote_oid: preview.expected_remote_oid,
            current_head_oid: preview.current_head_oid,
            commits_only_on_remote: preview.commits_only_on_remote,
            affected_paths: preview.affected_paths,
            omitted_path_count: preview.omitted_path_count,
            operation_in_progress: preview.operation_in_progress.map(Into::into),
            preview_revision: preview.preview_revision,
            can_delete: preview.can_delete,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RemoteBranchDeleteRequest {
    pub(super) remote_name: String,
    pub(super) remote_branch: String,
    pub(super) expected_remote_oid: String,
    pub(super) preview_revision: String,
    pub(super) confirm_delete: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RemoteRequest {
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RemoteNameRequest {
    pub(crate) name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DefaultRemoteRequest {
    pub(crate) name: RequiredNullableRemoteName,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum RequiredNullableRemoteName {
    Value(String),
    Null(()),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BranchUpstreamRequest {
    pub(super) local_branch: String,
    pub(super) remote_name: String,
    pub(super) remote_branch: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FetchRequest {
    pub(crate) prune: bool,
    #[serde(default)]
    pub(crate) all: bool,
    /// A scheduled fetch the user did not ask for: it is refused while another task of the
    /// repository is queued or running, so it never delays work the user started.
    #[serde(default)]
    pub(crate) background: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PullRequest {
    pub(crate) expected_local_oid: String,
    pub(crate) expected_tracking_oid: String,
    pub(crate) strategy: crate::features::remotes::pull::PullStrategy,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PushTargetQuery {
    #[serde(rename = "remoteName")]
    pub(super) remote_name: Option<String>,
    #[serde(rename = "remoteBranch")]
    pub(super) remote_branch: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PushRequest {
    pub(crate) expected_local_oid: String,
    pub(crate) expected_remote_oid: String,
    pub(crate) force_with_lease: bool,
    pub(crate) remote_name: String,
    pub(crate) remote_branch: String,
    /// Tags to push along with the branch; none unless chosen.
    #[serde(default)]
    pub(crate) tags: PushTags,
}
