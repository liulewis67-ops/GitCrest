use axum::{
    body::{to_bytes, Body},
    http::{
        header::{
            AUTHORIZATION, CONNECTION, CONTENT_TYPE, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_VERSION,
            UPGRADE,
        },
        Method, Request, StatusCode,
    },
    response::{IntoResponse, Response},
    Router,
};
#[path = "branch_sync_tests.rs"]
mod branch_sync_tests;
#[path = "operation_query_api_tests.rs"]
mod operation_query_api_tests;
#[path = "push_publish_tests.rs"]
mod push_publish_tests;
#[path = "submodule_write_access_tests.rs"]
mod submodule_write_access_tests;
mod worktree_write_access_tests;
#[path = "write_access_api_tests.rs"]
mod write_access_api_tests;
use futures_util::{SinkExt, StreamExt};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        client::IntoClientRequest, http::header::SEC_WEBSOCKET_PROTOCOL, Message as ClientMessage,
    },
};
use tower::ServiceExt;

use crate::api::error::ApiError;
use crate::api::{
    middleware::{auth::conflict_capability_allows, version::API_VERSION},
    router::app_router,
};
use crate::features::repositories::cloning::CloneService;
use crate::features::repositories::repository::RepositoryManager;
use crate::features::tasks::TaskService;
use crate::git::command::GitCommandService;

use super::*;

const WRITE_TOKEN: &str = "test-write-token";
const READ_ONLY_TOKEN: &str = "test-read-only-token";
const CONFLICT_TOKEN: &str = "test-conflict-token";

#[test]
fn maps_pull_waiting_tasks_to_their_git_recovery_operations() {
    assert_eq!(
        features::workflows::recovery::workflow_operation_for_task("pullMerge"),
        Some(crate::domain::workflow::WorkflowOperation::Merge)
    );
    assert_eq!(
        features::workflows::recovery::workflow_operation_for_task("pullRebase"),
        Some(crate::domain::workflow::WorkflowOperation::Rebase)
    );
    assert_eq!(
        features::workflows::recovery::workflow_operation_for_task("fetch"),
        None
    );
}

fn test_credentials() -> features::credentials::CredentialManager {
    features::credentials::CredentialManager::with_store(Arc::new(
        features::credentials::MemoryCredentialStore::default(),
    ))
}

/// Accepts `valid-token` as the GitHub/GitLab user `octocat`; every other token is rejected.
struct TestProfiles;

impl features::accounts::providers::HostingProviderClient for TestProfiles {
    fn fetch_profile<'a>(
        &'a self,
        _provider: crate::domain::account::HostingProvider,
        _api_base_url: &'a str,
        token: &'a str,
    ) -> features::accounts::providers::ProfileFuture<'a> {
        let result = if token == "valid-token" {
            Ok(features::accounts::providers::HostingProfile {
                remote_user_id: "1".into(),
                login: "octocat".into(),
                display_name: Some("The Octocat".into()),
                avatar_url: None,
                scopes: Some(vec!["repo".into()]),
                token_expires_at_ms: None,
            })
        } else {
            Err(features::accounts::providers::ProfileError::TokenRejected)
        };
        Box::pin(async move { result })
    }
}

fn test_accounts() -> features::accounts::AccountService {
    features::accounts::AccountService::new(
        Arc::new(crate::storage::RepositoryStore::default()),
        Arc::new(crate::credentials::MemoryAccountSecretStore::default()),
        Arc::new(TestProfiles),
        crate::credentials::AccountSelections::default(),
    )
}

fn test_state() -> AppState {
    let repositories = RepositoryManager::default();
    let status = features::status::StatusService::new(repositories.clone());
    let task_status = status.clone();
    let tasks = TaskService::with_status_invalidator(move |repo_id| {
        task_status.invalidate(repo_id);
    });
    let git_commands = GitCommandService::default();
    AppState {
        read_write_token: Arc::new(WRITE_TOKEN.to_string()),
        read_only_token: Some(Arc::new(READ_ONLY_TOKEN.to_string())),
        conflict_token: Some(Arc::new(CONFLICT_TOKEN.to_string())),
        credentials: test_credentials(),
        accounts: test_accounts(),
        commit_requests: crate::features::commits::CommitRequestRegistry::default(),
        events: EventBus::default(),
        shelf_store: Arc::new(repositories.store()),
        operation_creation: None,
        operation_queries: crate::features::operations::query::OperationQueryService {
            store: Arc::new(repositories.store()),
        },
        operation_actions: crate::features::operations::actions::OperationActionService::assemble(
            repositories.store(),
            repositories.target_reader(),
            GitCommandService::default(),
        ),
        shelf_patch_checker: Arc::new(GitCommandService::default()),
        conflict_worktree: Arc::new(crate::storage::conflicts::ConflictWorktreeAdapter),
        diff_worktree: Arc::new(crate::storage::diff::DiffWorktreeAdapter),
        undo_store: Arc::new(repositories.store()),
        branch_favorites: Arc::new(repositories.store()),
        pipeline_store: Arc::new(repositories.store()),
        pipelines: test_pipelines(&repositories),
        ai_providers: Arc::new(crate::storage::settings::MemoryAiProviderStore::default()),
        history_search_index: Arc::new(repositories.store()),
        clones: CloneService::new(
            tasks.clone(),
            git_commands.clone(),
            repositories.clone(),
            Arc::new(crate::storage::cloning::CloneFilesystemAdapter),
        ),
        repository_targets: repositories.target_reader(),
        repositories,
        status,
        tasks,
        tag_git: Arc::new(crate::git::tags::GitTagAdapter),
        branch_git: Arc::new(crate::git::refs::GitBranchAdapter),
        remote_git: Arc::new(crate::git::remote::GitRemoteAdapter),
        remote_commands: Arc::new(git_commands.clone()),
        remote_preflight_read: Arc::new(git_commands.clone()),
        remote_pull_recovery: Arc::new(git_commands.clone()),
        git_commands,
    }
}

fn test_app(cors_origin: Option<&str>) -> Router {
    app_router(
        test_state(),
        cors_origin.map(|origin| origin.parse().unwrap()),
    )
}

fn request(uri: &str, token: Option<&str>) -> Request<Body> {
    let mut builder = Request::builder()
        .uri(uri)
        .header("X-GitCrest-API-Version", API_VERSION);
    if let Some(token) = token {
        builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
    }
    builder.body(Body::empty()).unwrap()
}

fn json_request(method: Method, uri: &str, body: &str) -> Request<Body> {
    json_request_with_token(method, uri, body, WRITE_TOKEN)
}

fn json_request_with_token(method: Method, uri: &str, body: &str, token: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("X-GitCrest-API-Version", API_VERSION)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .header(CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap()
}

async fn error_code(response: Response) -> (StatusCode, String) {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    (status, value["error"]["code"].as_str().unwrap().to_string())
}

async fn wait_for_task(router: &Router, task_id: &str) -> serde_json::Value {
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            let response = router
                .clone()
                .oneshot(request("/api/v1/tasks", Some(WRITE_TOKEN)))
                .await
                .unwrap();
            let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let tasks: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            if let Some(task) = tasks
                .as_array()
                .unwrap()
                .iter()
                .find(|task| task["taskId"] == task_id)
            {
                if matches!(
                    task["status"].as_str(),
                    Some("succeeded" | "failed" | "cancelled")
                ) {
                    return task.clone();
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("staging task should reach a terminal state")
}

async fn wait_for_task_status(
    router: &Router,
    task_id: &str,
    expected_status: &str,
) -> serde_json::Value {
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            let response = router
                .clone()
                .oneshot(request("/api/v1/tasks", Some(WRITE_TOKEN)))
                .await
                .unwrap();
            let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let tasks: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            if let Some(task) = tasks
                .as_array()
                .unwrap()
                .iter()
                .find(|task| task["taskId"] == task_id)
            {
                if task["status"] == expected_status {
                    return task.clone();
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("task should reach its expected status")
}

#[tokio::test]
async fn remote_api_manages_remotes_defaults_and_branch_upstream_without_logging_urls() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(repository_path.join("seed.txt"), "seed\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "seed"]);
    let branch = git(&["symbolic-ref", "--short", "HEAD"]);

    let repositories = RepositoryManager::default();
    let repository = repositories
        .open_path(repository_path.to_str().unwrap())
        .await
        .unwrap();
    let tasks = TaskService::default();
    let commands = GitCommandService::default();
    let app = app_router(
        AppState {
            read_write_token: Arc::new(WRITE_TOKEN.to_string()),
            read_only_token: Some(Arc::new(READ_ONLY_TOKEN.to_string())),
            conflict_token: None,
            credentials: test_credentials(),
            accounts: test_accounts(),
            commit_requests: crate::features::commits::CommitRequestRegistry::default(),
            events: EventBus::default(),
            shelf_store: Arc::new(repositories.store()),
            operation_creation: None,
            operation_queries: crate::features::operations::query::OperationQueryService {
                store: Arc::new(repositories.store()),
            },
            operation_actions:
                crate::features::operations::actions::OperationActionService::assemble(
                    repositories.store(),
                    repositories.target_reader(),
                    GitCommandService::default(),
                ),
            shelf_patch_checker: Arc::new(GitCommandService::default()),
            conflict_worktree: Arc::new(crate::storage::conflicts::ConflictWorktreeAdapter),
            diff_worktree: Arc::new(crate::storage::diff::DiffWorktreeAdapter),
            undo_store: Arc::new(repositories.store()),
            branch_favorites: Arc::new(repositories.store()),
            pipeline_store: Arc::new(repositories.store()),
            pipelines: test_pipelines(&repositories),
            ai_providers: Arc::new(crate::storage::settings::MemoryAiProviderStore::default()),
            history_search_index: Arc::new(repositories.store()),
            repositories: repositories.clone(),
            repository_targets: repositories.target_reader(),
            status: features::status::StatusService::new(repositories.clone()),
            tasks: tasks.clone(),
            tag_git: Arc::new(crate::git::tags::GitTagAdapter),
            branch_git: Arc::new(crate::git::refs::GitBranchAdapter),
            remote_git: Arc::new(crate::git::remote::GitRemoteAdapter),
            remote_commands: Arc::new(commands.clone()),
            remote_preflight_read: Arc::new(commands.clone()),
            remote_pull_recovery: Arc::new(commands.clone()),
            git_commands: commands.clone(),
            clones: CloneService::new(
                tasks.clone(),
                commands,
                RepositoryManager::default(),
                Arc::new(crate::storage::cloning::CloneFilesystemAdapter),
            ),
        },
        None,
    );
    let path = format!("/api/v1/repositories/{}/remotes", repository.repo_id);
    let missing_default = app
        .clone()
        .oneshot(json_request(Method::PUT, &format!("{path}/default"), "{}"))
        .await
        .unwrap();
    assert_eq!(missing_default.status(), StatusCode::BAD_REQUEST);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &path,
            r#"{"name":"team","url":"https://example.test/org/repo.git"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    assert!(completed["logs"]
        .as_array()
        .unwrap()
        .iter()
        .all(|line| !line.as_str().unwrap().contains("example.test")));

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &format!("{path}/default"),
            r#"{"name":"team"}"#,
        ))
        .await
        .unwrap();
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );

    git(&["update-ref", &format!("refs/remotes/team/{branch}"), "HEAD"]);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &format!("{path}/upstream"),
            &format!(
                r#"{{"localBranch":"{branch}","remoteName":"team","remoteBranch":"{branch}"}}"#
            ),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );

    let snapshot = app
        .clone()
        .oneshot(request(&path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let body = to_bytes(snapshot.into_body(), usize::MAX).await.unwrap();
    let snapshot: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(snapshot["defaultRemote"], "team");
    assert_eq!(snapshot["remotes"][0]["name"], "team");
    let branches = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{}/branches", repository.repo_id),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(branches.into_body(), usize::MAX).await.unwrap();
    let branches: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let current_branch = branches["branches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["kind"] == "local" && candidate["isCurrent"] == true)
        .expect("the current local branch is present");
    assert_eq!(current_branch["upstream"], format!("team/{branch}"));

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &format!("{path}/url"),
            r#"{"name":"team","url":"ssh://example.test/org/updated.git"}"#,
        ))
        .await
        .unwrap();
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("{path}/delete"),
            r#"{"name":"team"}"#,
        ))
        .await
        .unwrap();
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let snapshot = app
        .clone()
        .oneshot(request(&path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let body = to_bytes(snapshot.into_body(), usize::MAX).await.unwrap();
    let snapshot: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(snapshot["remotes"].as_array().unwrap().is_empty());
    assert_eq!(snapshot["defaultRemote"], serde_json::Value::Null);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &format!("{path}/default"),
            r#"{"name":null}"#,
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
}

#[tokio::test]
async fn credential_api_returns_metadata_only_and_removes_credentials_idempotently() {
    let app = test_app(None);
    let stored = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            "/api/v1/credentials",
            r#"{"host":"GitHub.COM","username":"lewis","token":"test-personal-access-token"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(stored.status(), StatusCode::OK);
    let body = to_bytes(stored.into_body(), usize::MAX).await.unwrap();
    let status: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(status["host"], "github.com");
    assert_eq!(status["username"], "lewis");
    assert_eq!(status["isConfigured"], true);
    assert!(status.get("token").is_none());
    assert!(!String::from_utf8_lossy(&body).contains("test-personal-access-token"));

    let status = app
        .clone()
        .oneshot(request(
            "/api/v1/credentials?host=github.com",
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(status.into_body(), usize::MAX).await.unwrap();
    let status: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(status["isConfigured"], true);

    let deleted = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri("/api/v1/credentials?host=github.com")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
    let status = app
        .oneshot(request(
            "/api/v1/credentials?host=github.com",
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(status.into_body(), usize::MAX).await.unwrap();
    let status: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(status["username"], serde_json::Value::Null);
    assert_eq!(status["isConfigured"], false);
}

#[tokio::test]
async fn account_api_signs_in_switches_and_signs_out_without_returning_tokens() {
    let app = test_app(None);
    let rejected = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/accounts/tokens",
            r#"{"provider":"github","host":"github.com","token":"expired-token"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(rejected).await,
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            "ACCOUNT_TOKEN_REJECTED".into()
        )
    );
    let invalid = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/accounts/tokens",
            r#"{"provider":"bitbucket","host":"bitbucket.org","token":"valid-token"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(invalid).await,
        (StatusCode::BAD_REQUEST, "ACCOUNT_INPUT_INVALID".into())
    );
    let read_only = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            "/api/v1/accounts/tokens",
            r#"{"provider":"github","host":"github.com","token":"valid-token"}"#,
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(read_only.status(), StatusCode::FORBIDDEN);

    let signed_in = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/accounts/tokens",
            r#"{"provider":"github","host":"GitHub.com","token":"valid-token"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(signed_in.status(), StatusCode::OK);
    let body = to_bytes(signed_in.into_body(), usize::MAX).await.unwrap();
    assert!(!String::from_utf8_lossy(&body).contains("valid-token"));
    let account: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(account["provider"], "github");
    assert_eq!(account["host"], "github.com");
    assert_eq!(account["login"], "octocat");
    assert_eq!(account["authKind"], "token");
    assert_eq!(account["state"], "active");
    assert_eq!(account["selected"], true);
    let account_id = account["accountId"].as_str().unwrap().to_owned();

    let listed = app
        .clone()
        .oneshot(request("/api/v1/accounts", Some(READ_ONLY_TOKEN)))
        .await
        .unwrap();
    assert_eq!(listed.status(), StatusCode::OK);
    let body = to_bytes(listed.into_body(), usize::MAX).await.unwrap();
    assert!(!String::from_utf8_lossy(&body).contains("valid-token"));
    let listed: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(listed["accounts"][0]["accountId"], account_id.as_str());

    let selected = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/accounts/{account_id}/select"),
            "",
        ))
        .await
        .unwrap();
    assert_eq!(selected.status(), StatusCode::OK);
    let validated = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/accounts/{account_id}/validate"),
            "",
        ))
        .await
        .unwrap();
    assert_eq!(validated.status(), StatusCode::OK);

    let signed_out = app
        .clone()
        .oneshot(json_request(
            Method::DELETE,
            &format!("/api/v1/accounts/{account_id}"),
            "",
        ))
        .await
        .unwrap();
    assert_eq!(signed_out.status(), StatusCode::NO_CONTENT);
    let missing = app
        .clone()
        .oneshot(json_request(
            Method::DELETE,
            &format!("/api/v1/accounts/{account_id}"),
            "",
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(missing).await,
        (StatusCode::NOT_FOUND, "ACCOUNT_NOT_FOUND".into())
    );
    let malformed = app
        .oneshot(json_request(Method::POST, "/api/v1/accounts/../select", ""))
        .await
        .unwrap();
    assert_eq!(malformed.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn device_flow_api_refuses_unconfigured_hosts_unknown_flows_and_read_only_callers() {
    let app = test_app(None);
    let listed = app
        .clone()
        .oneshot(request("/api/v1/accounts", Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let body = to_bytes(listed.into_body(), usize::MAX).await.unwrap();
    let listed: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(listed["browserSignIn"], serde_json::json!([]));

    let unconfigured = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/accounts/device-flows",
            r#"{"provider":"github","host":"github.com"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(unconfigured).await,
        (
            StatusCode::CONFLICT,
            "ACCOUNT_PROVIDER_NOT_CONFIGURED".into()
        )
    );
    let extra_field = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/accounts/device-flows",
            r#"{"provider":"github","host":"github.com","clientId":"x"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(extra_field).await,
        (StatusCode::BAD_REQUEST, "ACCOUNT_INPUT_INVALID".into())
    );
    let read_only = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            "/api/v1/accounts/device-flows",
            r#"{"provider":"github","host":"github.com"}"#,
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(read_only.status(), StatusCode::FORBIDDEN);

    let unknown = format!("/api/v1/accounts/device-flows/flow_{}", "0".repeat(32));
    let missing = app
        .clone()
        .oneshot(request(&unknown, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    assert_eq!(
        error_code(missing).await,
        (StatusCode::NOT_FOUND, "ACCOUNT_FLOW_NOT_FOUND".into())
    );
    let cancel_missing = app
        .clone()
        .oneshot(json_request(Method::DELETE, &unknown, ""))
        .await
        .unwrap();
    assert_eq!(cancel_missing.status(), StatusCode::NOT_FOUND);
    let malformed = app
        .oneshot(request(
            "/api/v1/accounts/device-flows/not-a-flow",
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(malformed).await,
        (StatusCode::NOT_FOUND, "ACCOUNT_FLOW_NOT_FOUND".into())
    );
}

#[tokio::test]
async fn ai_settings_keep_api_keys_in_the_core_and_never_return_them() {
    let app = test_app(None);
    let read_settings = |app: Router| async move {
        let response = app
            .oneshot(request("/api/v1/ai/settings", Some(WRITE_TOKEN)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        String::from_utf8(body.to_vec()).unwrap()
    };
    let empty: serde_json::Value = serde_json::from_str(&read_settings(app.clone()).await).unwrap();
    assert_eq!(empty["activeProviderId"], serde_json::Value::Null);
    assert_eq!(empty["providers"].as_array().unwrap().len(), 0);

    let saved = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            "/api/v1/ai/settings",
            &serde_json::json!({
                "activeProviderId": "claude",
                "providers": [
                    { "id": "claude", "name": "Claude", "apiFormat": "anthropicMessages", "baseUrl": "https://api.anthropic.com/v1", "model": "claude-model", "apiKey": "secret-ai-token", "maxOutputTokens": 8000 },
                    { "id": "local", "name": "Local", "apiFormat": "openAiChatCompletions", "baseUrl": "http://127.0.0.1:11434/v1", "model": "qwen" }
                ]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    let body = to_bytes(saved.into_body(), usize::MAX).await.unwrap();
    let text = String::from_utf8(body.to_vec()).unwrap();
    assert!(!text.contains("secret-ai-token"));
    let saved: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(saved["activeProviderId"], "claude");
    assert_eq!(saved["providers"][0]["hasApiKey"], true);
    assert_eq!(saved["providers"][0]["isLocal"], false);
    assert_eq!(saved["providers"][0]["maxOutputTokens"], 8000);
    assert_eq!(saved["providers"][1]["hasApiKey"], false);
    assert_eq!(saved["providers"][1]["isLocal"], true);

    // Saving again without `apiKey` keeps the stored key; an empty string removes it.
    let kept = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            "/api/v1/ai/settings",
            &serde_json::json!({
                "activeProviderId": "claude",
                "providers": [{ "id": "claude", "name": "Claude renamed", "apiFormat": "anthropicMessages", "baseUrl": "https://api.anthropic.com/v1", "model": "claude-model" }]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(kept.status(), StatusCode::OK);
    let text = read_settings(app.clone()).await;
    assert!(!text.contains("secret-ai-token"));
    let kept: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(kept["providers"].as_array().unwrap().len(), 1);
    assert_eq!(kept["providers"][0]["name"], "Claude renamed");
    assert_eq!(kept["providers"][0]["hasApiKey"], true);

    let cleared = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            "/api/v1/ai/settings",
            &serde_json::json!({
                "activeProviderId": null,
                "providers": [{ "id": "claude", "name": "Claude", "apiFormat": "anthropicMessages", "baseUrl": "https://api.anthropic.com/v1", "model": "claude-model", "apiKey": "" }]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(cleared.status(), StatusCode::OK);
    let cleared: serde_json::Value =
        serde_json::from_str(&read_settings(app.clone()).await).unwrap();
    assert_eq!(cleared["activeProviderId"], serde_json::Value::Null);
    assert_eq!(cleared["providers"][0]["hasApiKey"], false);

    for invalid in [
        serde_json::json!({ "activeProviderId": "missing", "providers": [] }),
        serde_json::json!({ "providers": [{ "id": "p", "name": "Cleartext", "apiFormat": "openAiResponses", "baseUrl": "http://api.example.test/v1", "model": "m" }] }),
        serde_json::json!({ "providers": [{ "id": "p", "name": "Unknown", "apiFormat": "gemini", "baseUrl": "https://api.example.test/v1", "model": "m" }] }),
    ] {
        let rejected = app
            .clone()
            .oneshot(json_request(
                Method::PUT,
                "/api/v1/ai/settings",
                &invalid.to_string(),
            ))
            .await
            .unwrap();
        assert_eq!(
            error_code(rejected).await,
            (StatusCode::BAD_REQUEST, "REQUEST_INVALID".into())
        );
    }

    let no_provider = app
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories/repo_missing/ai/request",
            r#"{"prompt":"hi","files":[{"path":"a.txt","scope":"index","revision":"r"}]}"#,
        ))
        .await
        .unwrap();
    assert_ne!(no_provider.status(), StatusCode::OK);
}

#[tokio::test]
async fn ai_request_sends_only_reviewed_current_file_scopes_and_rejects_stale_revisions() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("ai-review-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest AI Test"]);
    git(&["config", "user.email", "ai-test@example.invalid"]);
    std::fs::write(
        repository_path.join("selected.txt"),
        "base content\nbase second line\n",
    )
    .unwrap();
    std::fs::write(repository_path.join("unselected-secret.txt"), "safe base\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "seed"]);
    std::fs::write(
        repository_path.join("selected.txt"),
        "selected review content\nUNSELECTED_LINE_SECRET\n",
    )
    .unwrap();
    std::fs::write(
        repository_path.join("unselected-secret.txt"),
        "UNSELECTED_SECRET_NEVER_SEND\n",
    )
    .unwrap();

    let repositories = RepositoryManager::default();
    let repository = repositories
        .open_path(repository_path.to_str().unwrap())
        .await
        .unwrap();
    let snapshot = features::status::StatusService::new(repositories.clone())
        .snapshot(&repository.repo_id)
        .await
        .unwrap();
    let selected_file = snapshot
        .files
        .iter()
        .find(|file| file.path == "selected.txt")
        .unwrap();
    let preview = features::diff::read_with_context(
        &crate::git::command::GitCommandService::default(),
        &crate::storage::diff::DiffWorktreeAdapter,
        repository.repo_id.clone(),
        &repository_path,
        selected_file,
        domain::diff::DiffScope::WorkingTree,
        domain::diff::DiffContext::Hunks,
    )
    .await
    .unwrap();
    let selected_row = preview.hunks[0]
        .rows
        .iter()
        .position(|row| row.new_text.as_deref() == Some("selected review content"))
        .unwrap();

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let ai_providers = Arc::new(crate::storage::settings::MemoryAiProviderStore::default());
    crate::ports::settings::AiProviderConfigPort::save_ai_provider_config(
        ai_providers.as_ref(),
        &crate::domain::ai::AiProviderConfig {
            version: crate::domain::ai::AiProviderConfig::VERSION,
            active_provider_id: Some("local".into()),
            providers: vec![crate::domain::ai::AiProviderRecord {
                id: "local".into(),
                name: "Local model".into(),
                api_format: crate::domain::ai::AiApiFormat::OpenAiChatCompletions,
                base_url: format!("{endpoint}/v1"),
                model: "mock-local-model".into(),
                api_key: None,
                max_output_tokens: None,
            }],
        },
    )
    .unwrap();
    let captured_request = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        let mut chunk = [0_u8; 4096];
        let (header_end, content_length) = loop {
            let read = stream.read(&mut chunk).await.unwrap();
            assert!(read > 0);
            bytes.extend_from_slice(&chunk[..read]);
            if let Some(header_end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&bytes[..header_end]);
                let content_length = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap();
                if bytes.len() >= header_end + 4 + content_length {
                    break (header_end, content_length);
                }
            }
        };
        let body_start = header_end + 4;
        let body =
            String::from_utf8(bytes[body_start..body_start + content_length].to_vec()).unwrap();
        let response =
            r#"{"choices":[{"message":{"content":"Only the chosen diff was reviewed."}}]}"#;
        stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).as_bytes()).await.unwrap();
        (
            String::from_utf8_lossy(&bytes[..header_end]).to_string(),
            body,
        )
    });

    let tasks = TaskService::default();
    let commands = GitCommandService::default();
    let app = app_router(
        AppState {
            read_write_token: Arc::new(WRITE_TOKEN.to_string()),
            read_only_token: Some(Arc::new(READ_ONLY_TOKEN.to_string())),
            conflict_token: None,
            repositories: repositories.clone(),
            shelf_store: Arc::new(repositories.store()),
            operation_creation: None,
            operation_queries: crate::features::operations::query::OperationQueryService {
                store: Arc::new(repositories.store()),
            },
            operation_actions:
                crate::features::operations::actions::OperationActionService::assemble(
                    repositories.store(),
                    repositories.target_reader(),
                    GitCommandService::default(),
                ),
            shelf_patch_checker: Arc::new(GitCommandService::default()),
            conflict_worktree: Arc::new(crate::storage::conflicts::ConflictWorktreeAdapter),
            diff_worktree: Arc::new(crate::storage::diff::DiffWorktreeAdapter),
            undo_store: Arc::new(repositories.store()),
            branch_favorites: Arc::new(repositories.store()),
            pipeline_store: Arc::new(repositories.store()),
            pipelines: test_pipelines(&repositories),
            ai_providers,
            history_search_index: Arc::new(repositories.store()),
            repository_targets: repositories.target_reader(),
            status: features::status::StatusService::new(repositories.clone()),
            tasks: tasks.clone(),
            tag_git: Arc::new(crate::git::tags::GitTagAdapter),
            branch_git: Arc::new(crate::git::refs::GitBranchAdapter),
            remote_git: Arc::new(crate::git::remote::GitRemoteAdapter),
            remote_commands: Arc::new(commands.clone()),
            remote_preflight_read: Arc::new(commands.clone()),
            remote_pull_recovery: Arc::new(commands.clone()),
            git_commands: commands.clone(),
            clones: CloneService::new(
                tasks,
                commands,
                repositories.clone(),
                Arc::new(crate::storage::cloning::CloneFilesystemAdapter),
            ),
            credentials: test_credentials(),
            accounts: test_accounts(),
            commit_requests: crate::features::commits::CommitRequestRegistry::default(),
            events: EventBus::default(),
        },
        None,
    );
    let payload = serde_json::json!({
        "prompt": "Summarize only the selected change.",
        "files": [{ "path": "selected.txt", "scope": "workingTree", "revision": preview.revision, "selections": [{ "hunkIndex": 0, "rowIndex": selected_row }] }]
    });
    let response = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{}/ai/request", repository.repo_id),
            &payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response_body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let result: serde_json::Value = serde_json::from_slice(&response_body).unwrap();
    assert_eq!(result["response"], "Only the chosen diff was reviewed.");
    assert_eq!(result["provider"], "Local model");
    assert_eq!(result["apiFormat"], "openAiChatCompletions");
    assert_eq!(result["files"].as_array().unwrap().len(), 1);

    let (headers, body) = captured_request.await.unwrap();
    assert!(headers.starts_with("POST /v1/chat/completions HTTP/1.1"));
    assert!(!headers.to_ascii_lowercase().contains("authorization:"));
    assert!(body.contains("selected review content"));
    assert!(!body.contains("UNSELECTED_LINE_SECRET"));
    assert!(!body.contains("UNSELECTED_SECRET_NEVER_SEND"));

    std::fs::write(
        repository_path.join("selected.txt"),
        "changed after review\n",
    )
    .unwrap();
    let stale = app
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{}/ai/request", repository.repo_id),
            &payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let (status, code) = error_code(stale).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "RESOURCE_VERSION_STALE");
}

#[tokio::test]
async fn version_requires_auth_and_returns_version_header() {
    let unauthenticated = Request::builder()
        .uri("/api/version")
        .body(Body::empty())
        .unwrap();
    let response = test_app(None).oneshot(unauthenticated).await.unwrap();
    assert_eq!(response.headers()["X-GitCrest-API-Version"], "1");
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(code, "AUTH_UNAUTHORIZED");

    let authenticated = Request::builder()
        .uri("/api/version")
        .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
        .body(Body::empty())
        .unwrap();
    let response = test_app(None).oneshot(authenticated).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["X-GitCrest-API-Version"], "1");
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let version: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(version["apiVersion"], 1);
}

#[tokio::test]
async fn health_is_public_empty_and_does_not_return_session_data() {
    let response = test_app(None)
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert!(to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn unknown_repository_and_api_route_use_stable_error_envelopes() {
    let response = test_app(None)
        .oneshot(request(
            "/api/v1/repositories/repo_missing",
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(code, "REPOSITORY_NOT_FOUND");

    let response = test_app(None)
        .oneshot(request("/api/v1/not-a-route", Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(code, "API_ROUTE_NOT_FOUND");

    let response = test_app(None)
        .oneshot(request("/api/v1/not-a-route", None))
        .await
        .unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(code, "AUTH_UNAUTHORIZED");
}

#[tokio::test]
async fn opens_a_selected_repository_and_subsequent_reads_use_repo_id() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("project");
    std::fs::create_dir(&repository_path).unwrap();
    let init = std::process::Command::new("git")
        .arg("-C")
        .arg(&repository_path)
        .args(["init", "--quiet"])
        .output()
        .unwrap();
    assert!(init.status.success());

    let app = test_app(None);
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repositories")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "path": repository_path }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    assert!(repo_id.starts_with("repo_"));
    assert_eq!(
        std::path::PathBuf::from(repository["path"].as_str().unwrap()),
        crate::storage::repository_paths::canonical_test_path(&repository_path)
    );
    assert!(repository["head"].is_null());
    assert!(repository["branch"].is_string());
    assert_eq!(repository["detached"], false);

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let fetched: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(fetched["repoId"], repo_id);

    let missing_path = directory.path().join("missing");
    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repositories")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "path": missing_path }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(code, "REPOSITORY_PATH_NOT_FOUND");
}

#[tokio::test]
async fn status_api_refreshes_a_repository_by_opaque_id() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("status-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
    std::fs::write(root.join(".gitignore"), "ignored.log\nignored.bin\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "initial"]);
    std::fs::write(root.join("tracked.txt"), "modified\n").unwrap();
    std::fs::write(root.join("new file.txt"), "untracked\n").unwrap();
    std::fs::write(root.join("ignored.log"), "ignored file content\n").unwrap();
    std::fs::write(root.join("ignored.bin"), [0, 1, 2]).unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repositories")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "path": root }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/status"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["X-GitCrest-API-Version"], "1");
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let snapshot: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(snapshot["repoId"], repo_id);
    assert_eq!(snapshot["files"].as_array().unwrap().len(), 4);
    assert!(snapshot["files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|file| file["path"] == "tracked.txt"
            && file["categories"] == serde_json::json!(["unstaged"])));
    assert!(snapshot["files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|file| file["path"] == "new file.txt"
            && file["categories"] == serde_json::json!(["untracked"])));

    let partial = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/status?paths=new%20file.txt"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    if partial.status() != StatusCode::OK {
        let status = partial.status();
        let body = to_bytes(partial.into_body(), usize::MAX).await.unwrap();
        panic!(
            "unexpected partial status response {status}: {}",
            String::from_utf8_lossy(&body)
        );
    }
    let body = to_bytes(partial.into_body(), usize::MAX).await.unwrap();
    let partial: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(partial["files"].as_array().unwrap().len(), 1);
    assert_eq!(partial["files"][0]["path"], "new file.txt");

    for (path, expected_status) in [("ignored.log", "text"), ("ignored.bin", "binary")] {
        for context in ["hunks", "full"] {
            let response = app
                .clone()
                .oneshot(request(
                    &format!("/api/v1/repositories/{repo_id}/diff?path={path}&scope=workingTree&context={context}"),
                    Some(WRITE_TOKEN),
                ))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(diff["changeKind"], "ignored");
            assert_eq!(diff["status"], expected_status);
            if expected_status == "text" {
                assert_eq!(
                    diff["hunks"][0]["rows"][0]["newText"],
                    "ignored file content"
                );
            }
        }
    }

    let untracked_diff = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=new%20file.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(untracked_diff.status(), StatusCode::OK);
    let body = to_bytes(untracked_diff.into_body(), usize::MAX)
        .await
        .unwrap();
    let untracked_diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(untracked_diff["hunks"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["newText"] == "untracked"));

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=tracked.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(diff["path"], "tracked.txt");
    assert_eq!(diff["scope"], "workingTree");
    assert_eq!(diff["status"], "text");
    assert!(diff["hunks"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["newText"] == "modified"));

    let accepted = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/staging"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({"action":"stageFile", "path":"tracked.txt"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let task_id = task["taskId"].as_str().unwrap();
    let completed = wait_for_task(&app, task_id).await;
    assert_eq!(completed["status"], "succeeded");
    std::fs::write(root.join("tracked.txt"), "working after stage\n").unwrap();

    let accepted = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/staging"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({"action":"unstageFile", "path":"tracked.txt"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    let snapshot = features::status::read(repo_id.into(), &root).await.unwrap();
    let tracked = snapshot
        .files
        .iter()
        .find(|file| file.path == "tracked.txt")
        .unwrap();
    assert!(tracked
        .categories
        .contains(&crate::domain::status::ChangeCategory::Unstaged));
    assert!(!tracked
        .categories
        .contains(&crate::domain::status::ChangeCategory::Staged));

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=tracked.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let revision = diff["revision"].as_str().unwrap().to_owned();
    let partial_request = serde_json::json!({
        "action":"stage",
        "path":"tracked.txt",
        "scope":"workingTree",
        "revision":revision,
        "selections":[{"hunkIndex":0,"rowIndex":0}]
    });
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/staging/patch"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(partial_request.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=tracked.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let stale_diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    std::fs::write(root.join("tracked.txt"), "new external edit\n").unwrap();
    let cached_before_stale = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["diff", "--cached", "--", "tracked.txt"])
        .output()
        .unwrap();
    assert!(cached_before_stale.status.success());
    let stale_request = serde_json::json!({
        "action":"stage",
        "path":"tracked.txt",
        "scope":"workingTree",
        "revision":stale_diff["revision"],
        "selections":[{"hunkIndex":0}]
    });
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/staging/patch"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(stale_request.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status_code, code) = error_code(response).await;
    assert_eq!(status_code, StatusCode::CONFLICT);
    assert_eq!(code, "RESOURCE_VERSION_STALE");
    let cached_after_stale = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["diff", "--cached", "--", "tracked.txt"])
        .output()
        .unwrap();
    assert!(cached_after_stale.status.success());
    assert_eq!(cached_after_stale.stdout, cached_before_stale.stdout);
}

#[tokio::test]
async fn staging_undo_api_reverses_latest_stage_without_losing_later_index_changes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("staging-undo-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("seed.txt"), "initial\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "seed"]);
    std::fs::write(root.join("pre-staged.txt"), "keep staged\n").unwrap();
    git(&["add", "pre-staged.txt"]);
    std::fs::write(root.join("seed.txt"), "staged by GitCrest\n").unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();

    let no_undo = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(no_undo.status(), StatusCode::CONFLICT);

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging"),
            &serde_json::json!({"action":"stageFile", "path":"seed.txt"}).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let staging_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let staged = wait_for_task(&app, staging_task["taskId"].as_str().unwrap()).await;
    assert_eq!(staged["status"], "succeeded");

    std::fs::write(root.join("later.txt"), "keep later staging\n").unwrap();
    git(&["add", "later.txt"]);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let undo_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let undone = wait_for_task(&app, undo_task["taskId"].as_str().unwrap()).await;
    assert_eq!(undone["status"], "succeeded");
    assert_eq!(
        git(&["diff", "--cached", "--name-only"])
            .lines()
            .collect::<Vec<_>>(),
        ["later.txt", "pre-staged.txt"]
    );
    assert_eq!(git(&["diff", "--name-only"]), "seed.txt");

    std::fs::write(root.join("stage-all.txt"), "stage all then undo\n").unwrap();
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging"),
            &serde_json::json!({"action":"stageAll"}).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let staging_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let staged = wait_for_task(&app, staging_task["taskId"].as_str().unwrap()).await;
    assert_eq!(staged["status"], "succeeded");
    assert!(git(&["diff", "--cached", "--name-only"])
        .lines()
        .any(|path| path == "stage-all.txt"));
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let undo_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let undone = wait_for_task(&app, undo_task["taskId"].as_str().unwrap()).await;
    assert_eq!(undone["status"], "succeeded");
    assert!(!git(&["diff", "--cached", "--name-only"])
        .lines()
        .any(|path| path == "stage-all.txt"));

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging"),
            &serde_json::json!({"action":"stageFile", "path":"seed.txt"}).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let staging_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let staged = wait_for_task(&app, staging_task["taskId"].as_str().unwrap()).await;
    assert_eq!(staged["status"], "succeeded");

    std::fs::write(root.join("seed.txt"), "external staged edit\n").unwrap();
    git(&["add", "seed.txt"]);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let undo_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let rejected = wait_for_task(&app, undo_task["taskId"].as_str().unwrap()).await;
    assert_eq!(rejected["status"], "failed");
    assert_eq!(git(&["show", ":seed.txt"]), "external staged edit");
}

#[tokio::test]
async fn discard_api_reverts_only_reviewed_changes_and_rejects_stale_diff() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("discard-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |arguments: &[&str]| {
        let output = std::process::Command::new("git")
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
    git(&["config", "user.name", "Discard API Test"]);
    git(&["config", "user.email", "discard@example.invalid"]);
    let original = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
    std::fs::write(root.join("tracked.txt"), original).unwrap();
    git(&["add", "tracked.txt"]);
    git(&["commit", "--quiet", "-m", "seed"]);
    let changed = "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n";
    std::fs::write(root.join("tracked.txt"), changed).unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=tracked.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(diff["hunks"].as_array().unwrap().len(), 2);

    let unconfirmed = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging/discard"),
            &serde_json::json!({
                "path": "tracked.txt",
                "revision": diff["revision"],
                "selections": [{"hunkIndex": 0}],
                "confirmDiscard": false,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(unconfirmed.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        std::fs::read_to_string(root.join("tracked.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        changed
    );

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging/discard"),
            &serde_json::json!({
                "path": "tracked.txt",
                "revision": diff["revision"],
                "selections": [{"hunkIndex": 0}],
                "confirmDiscard": true,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded", "{completed}");
    let after_partial_discard = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n";
    assert_eq!(
        std::fs::read_to_string(root.join("tracked.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        after_partial_discard
    );

    let external_after_discard = after_partial_discard.replace("two\n", "external edit\n");
    std::fs::write(root.join("tracked.txt"), &external_after_discard).unwrap();
    let rejected_undo = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    let bytes = to_bytes(rejected_undo.into_body(), usize::MAX)
        .await
        .unwrap();
    let rejected_undo: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, rejected_undo["taskId"].as_str().unwrap()).await["status"],
        "failed"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("tracked.txt")).unwrap(),
        external_after_discard
    );
    std::fs::write(root.join("tracked.txt"), after_partial_discard).unwrap();
    let retry_undo = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    let bytes = to_bytes(retry_undo.into_body(), usize::MAX).await.unwrap();
    let retry_undo: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, retry_undo["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("tracked.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        changed
    );

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=tracked.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let fresh_diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let external = "one\nexternal edit\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n";
    std::fs::write(root.join("tracked.txt"), external).unwrap();
    let stale = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging/discard"),
            &serde_json::json!({
                "path": "tracked.txt",
                "revision": fresh_diff["revision"],
                "selections": [{"hunkIndex": 0}],
                "confirmDiscard": true,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    assert_eq!(
        std::fs::read_to_string(root.join("tracked.txt")).unwrap(),
        external
    );
}

#[tokio::test]
async fn discard_git_apply_failure_preserves_the_working_file() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("discard-failure-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |arguments: &[&str]| {
        let output = std::process::Command::new("git")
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
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "Discard Failure Test"]);
    git(&["config", "user.email", "discard-failure@example.invalid"]);
    let original = "trailing space \n";
    std::fs::write(root.join("tracked.txt"), original).unwrap();
    git(&["add", "tracked.txt"]);
    git(&["commit", "--quiet", "-m", "seed"]);
    let changed = "working edit\n";
    std::fs::write(root.join("tracked.txt"), changed).unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=tracked.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    git(&["config", "apply.whitespace", "error"]);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging/discard"),
            &serde_json::json!({
                "path": "tracked.txt",
                "revision": diff["revision"],
                "selections": [{"hunkIndex": 0}],
                "confirmDiscard": true,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "failed", "{completed}");
    assert_eq!(
        std::fs::read_to_string(root.join("tracked.txt")).unwrap(),
        changed
    );
}

#[tokio::test]
async fn queued_discard_cancellation_does_not_change_the_working_tree() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("discard-cancel-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |arguments: &[&str]| {
        let output = std::process::Command::new("git")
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
    git(&["config", "user.name", "Discard Cancel Test"]);
    git(&["config", "user.email", "discard-cancel@example.invalid"]);
    let original = "base line\n";
    let changed = "working edit\n";
    std::fs::write(root.join("tracked.txt"), original).unwrap();
    git(&["add", "tracked.txt"]);
    git(&["commit", "--quiet", "-m", "seed"]);
    std::fs::write(root.join("tracked.txt"), changed).unwrap();

    let repositories = RepositoryManager::default();
    let tasks = TaskService::default();
    let git_commands = GitCommandService::default();
    let app = app_router(
        AppState {
            read_write_token: Arc::new(WRITE_TOKEN.to_string()),
            read_only_token: Some(Arc::new(READ_ONLY_TOKEN.to_string())),
            conflict_token: Some(Arc::new(CONFLICT_TOKEN.to_string())),
            credentials: test_credentials(),
            accounts: test_accounts(),
            commit_requests: crate::features::commits::CommitRequestRegistry::default(),
            events: EventBus::default(),
            shelf_store: Arc::new(repositories.store()),
            operation_creation: None,
            operation_queries: crate::features::operations::query::OperationQueryService {
                store: Arc::new(repositories.store()),
            },
            operation_actions:
                crate::features::operations::actions::OperationActionService::assemble(
                    repositories.store(),
                    repositories.target_reader(),
                    GitCommandService::default(),
                ),
            shelf_patch_checker: Arc::new(GitCommandService::default()),
            conflict_worktree: Arc::new(crate::storage::conflicts::ConflictWorktreeAdapter),
            diff_worktree: Arc::new(crate::storage::diff::DiffWorktreeAdapter),
            undo_store: Arc::new(repositories.store()),
            branch_favorites: Arc::new(repositories.store()),
            pipeline_store: Arc::new(repositories.store()),
            pipelines: test_pipelines(&repositories),
            ai_providers: Arc::new(crate::storage::settings::MemoryAiProviderStore::default()),
            history_search_index: Arc::new(repositories.store()),
            clones: CloneService::new(
                tasks.clone(),
                git_commands.clone(),
                repositories.clone(),
                Arc::new(crate::storage::cloning::CloneFilesystemAdapter),
            ),
            repositories: repositories.clone(),
            repository_targets: repositories.target_reader(),
            status: features::status::StatusService::new(repositories.clone()),
            tasks: tasks.clone(),
            tag_git: Arc::new(crate::git::tags::GitTagAdapter),
            branch_git: Arc::new(crate::git::refs::GitBranchAdapter),
            remote_git: Arc::new(crate::git::remote::GitRemoteAdapter),
            remote_commands: Arc::new(git_commands.clone()),
            remote_preflight_read: Arc::new(git_commands.clone()),
            remote_pull_recovery: Arc::new(git_commands.clone()),
            git_commands,
        },
        None,
    );
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap().to_owned();
    let resource_key = repositories
        .target_reader()
        .task_target(&repo_id)
        .await
        .unwrap()
        .resource_key;

    let (started_sender, started_receiver) = tokio::sync::oneshot::channel();
    let (release_sender, release_receiver) = tokio::sync::oneshot::channel();
    let blocker = tasks
        .submit(
            Some(repo_id.clone()),
            None,
            resource_key,
            "testRepositoryLock",
            move |_context| async move {
                let _ = started_sender.send(());
                let _ = release_receiver.await;
                Ok(None)
            },
        )
        .await
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(1), started_receiver)
        .await
        .unwrap()
        .unwrap();

    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=tracked.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/staging/discard"),
            &serde_json::json!({
                "path": "tracked.txt",
                "revision": diff["revision"],
                "selections": [{"hunkIndex": 0}],
                "confirmDiscard": true,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let discard: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let cancelled = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v1/tasks/{}/cancel",
                    discard["taskId"].as_str().unwrap()
                ))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cancelled.status(), StatusCode::OK);
    release_sender.send(()).unwrap();
    assert_eq!(
        wait_for_task(&app, blocker.task_id.as_str()).await["status"],
        "succeeded"
    );
    assert_eq!(
        wait_for_task(&app, discard["taskId"].as_str().unwrap()).await["status"],
        "cancelled"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("tracked.txt")).unwrap(),
        changed
    );
}

#[tokio::test]
async fn shelf_api_persists_a_selected_hunk_and_preserves_unselected_working_changes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("shelf-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |arguments: &[&str]| {
        let output = std::process::Command::new("git")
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
    git(&["config", "user.name", "Shelf Test"]);
    git(&["config", "user.email", "shelf-test@example.invalid"]);
    let original = (1..=12)
        .map(|number| format!("line{number}\n"))
        .collect::<String>();
    std::fs::write(root.join("notes.txt"), &original).unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "base"]);
    let modified = original
        .replace("line2\n", "changed2\n")
        .replace("line11\n", "changed11\n");
    std::fs::write(root.join("notes.txt"), &modified).unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let diff_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=notes.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(diff_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let reviewed_diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(reviewed_diff["hunks"].as_array().unwrap().len(), 2);
    let stale_request = serde_json::json!({
        "name": "first hunk",
        "description": "Keep the later edit in the working tree",
        "expectedHeadOid": repository["head"],
        "items": [{
            "path": "notes.txt",
            "scope": "workingTree",
            "revision": reviewed_diff["revision"],
            "selections": [{ "hunkIndex": 0 }]
        }]
    });
    std::fs::write(root.join("notes.txt"), format!("{modified}external edit\n")).unwrap();
    let stale = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            &stale_request.to_string(),
        ))
        .await
        .unwrap();
    let (stale_status, stale_code) = error_code(stale).await;
    assert_eq!(stale_status, StatusCode::CONFLICT);
    assert_eq!(stale_code, "RESOURCE_VERSION_STALE");
    let refreshed = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=notes.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(refreshed.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let request_body = serde_json::json!({
        "name": "first hunk",
        "description": "Keep the later edit in the working tree",
        "expectedHeadOid": repository["head"],
        "items": [{
            "path": "notes.txt",
            "scope": "workingTree",
            "revision": diff["revision"],
            "selections": [{ "hunkIndex": 0 }]
        }]
    });
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            &request_body.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let content = std::fs::read_to_string(root.join("notes.txt")).unwrap();
    assert!(content.lines().any(|line| line == "line2"), "{content}");
    assert!(content.lines().any(|line| line == "changed11"));
    assert!(content.lines().any(|line| line == "external edit"));
    assert!(!content.lines().any(|line| line == "changed2"));

    let shelves_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(shelves_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let shelf_list: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(shelf_list.as_array().unwrap().len(), 1);
    let shelf_id = shelf_list[0]["shelfId"].as_str().unwrap();
    assert_eq!(shelf_list[0]["paths"], serde_json::json!(["notes.txt"]));
    let detail = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(detail.into_body(), usize::MAX).await.unwrap();
    let detail: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(detail["patch"].as_str().unwrap().contains("changed2"));
    assert!(detail["patch"].as_str().unwrap().contains("line2"));
    let preview = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply-preview"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    let bytes = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(preview["canApplyCleanly"], true);
    let applied = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply"),
            &serde_json::json!({
                "expectedHeadOid": preview["expectedHeadOid"],
                "previewRevision": preview["previewRevision"]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(applied.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(applied.into_body(), usize::MAX).await.unwrap();
    let apply_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, apply_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let applied_content = std::fs::read_to_string(root.join("notes.txt")).unwrap();
    assert!(applied_content.lines().any(|line| line == "changed2"));
    assert!(applied_content.lines().any(|line| line == "changed11"));
    assert!(applied_content.lines().any(|line| line == "external edit"));
    let undo = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(undo.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(undo.into_body(), usize::MAX).await.unwrap();
    let undo_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, undo_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let undone_content = std::fs::read_to_string(root.join("notes.txt")).unwrap();
    assert!(undone_content.lines().any(|line| line == "line2"));
    assert!(undone_content.lines().any(|line| line == "changed11"));
    assert!(undone_content.lines().any(|line| line == "external edit"));
    let restored_shelves = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(restored_shelves.into_body(), usize::MAX)
        .await
        .unwrap();
    let restored_shelves: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(restored_shelves.as_array().unwrap().len(), 1);
    assert_eq!(restored_shelves[0]["shelfId"], shelf_id);
    assert!(restored_shelves[0]["name"] == "first hunk");
    let retry_preview = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply-preview"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(retry_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let retry_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let reapplied = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply"),
            &serde_json::json!({
                "expectedHeadOid": retry_preview["expectedHeadOid"],
                "previewRevision": retry_preview["previewRevision"]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(reapplied.into_body(), usize::MAX).await.unwrap();
    let reapplied_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, reapplied_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let external_edit = applied_content.replace("changed2", "external replacement");
    std::fs::write(root.join("notes.txt"), &external_edit).unwrap();
    let unsafe_undo = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    let bytes = to_bytes(unsafe_undo.into_body(), usize::MAX).await.unwrap();
    let unsafe_undo_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, unsafe_undo_task["taskId"].as_str().unwrap()).await["status"],
        "failed"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("notes.txt")).unwrap(),
        external_edit
    );
    std::fs::write(root.join("notes.txt"), &applied_content).unwrap();
    let retry_undo = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    let bytes = to_bytes(retry_undo.into_body(), usize::MAX).await.unwrap();
    let retry_undo_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, retry_undo_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("notes.txt")).unwrap(),
        undone_content
    );
    let deleted = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn shelf_api_removes_reviewed_index_changes_without_losing_unstaged_edits() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("shelf-index-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |arguments: &[&str]| {
        let output = std::process::Command::new("git")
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
    let git_output = |arguments: &[&str]| {
        std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(arguments)
            .output()
            .unwrap()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "Shelf Test"]);
    git(&["config", "user.email", "shelf-test@example.invalid"]);
    let original = (1..=8)
        .map(|number| format!("line{number}\n"))
        .collect::<String>();
    std::fs::write(root.join("notes.txt"), &original).unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "base"]);
    std::fs::write(
        root.join("notes.txt"),
        original.replace("line2\n", "staged2\n"),
    )
    .unwrap();
    git(&["add", "notes.txt"]);
    std::fs::write(
        root.join("notes.txt"),
        original
            .replace("line2\n", "staged2\n")
            .replace("line8\n", "unstaged8\n"),
    )
    .unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let diff_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=notes.txt&scope=index"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(diff_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let accepted = app
            .clone()
            .oneshot(json_request(Method::POST, &format!("/api/v1/repositories/{repo_id}/shelves"), &serde_json::json!({
                "name": "staged edit",
                "description": "keep the unstaged edit",
                "expectedHeadOid": repository["head"],
                "items": [{ "path": "notes.txt", "scope": "index", "revision": diff["revision"], "selections": [] }]
            }).to_string()))
            .await
            .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );

    let content = std::fs::read_to_string(root.join("notes.txt")).unwrap();
    assert!(content.lines().any(|line| line == "line2"));
    assert!(content.lines().any(|line| line == "unstaged8"));
    let cached = git_output(&["diff", "--cached", "--", "notes.txt"]);
    assert!(cached.status.success());
    assert!(
        cached.stdout.is_empty(),
        "{}",
        String::from_utf8_lossy(&cached.stdout)
    );
    let remaining = git_output(&["diff", "--", "notes.txt"]);
    assert!(remaining.status.success());
    let remaining = String::from_utf8_lossy(&remaining.stdout);
    assert!(remaining.contains("unstaged8"));
    assert!(!remaining.contains("staged2"));
}

#[tokio::test]
async fn shelf_apply_restores_locally_modified_file_deleted_on_target_for_conflict_review() {
    assert_shelf_restore_on_changed_target("workingTree", true).await;
}

#[tokio::test]
async fn shelf_apply_keeps_staged_file_deleted_on_target_through_conflict_resolution() {
    assert_shelf_restore_on_changed_target("index", true).await;
}

#[tokio::test]
async fn shelf_apply_auto_merges_worktree_edits_without_changing_the_index() {
    assert_shelf_restore_on_changed_target("workingTree", false).await;
}

#[tokio::test]
async fn shelf_apply_auto_merges_index_edits_and_keeps_them_staged() {
    assert_shelf_restore_on_changed_target("index", false).await;
}

async fn assert_shelf_restore_on_changed_target(scope: &str, deleted: bool) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("shelf-conflict-repo");
    std::fs::create_dir(&root).unwrap();
    let git_output = |arguments: &[&str]| {
        std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(arguments)
            .output()
            .unwrap()
    };
    let git = |arguments: &[&str]| {
        let output = git_output(arguments);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "Shelf Conflict Test"]);
    git(&["config", "user.email", "shelf-conflict@example.invalid"]);
    std::fs::write(
        root.join("notes.txt"),
        "base value\ncontext 1\ncontext 2\nother line\n",
    )
    .unwrap();
    std::fs::write(root.join("unrelated.txt"), "unrelated base\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "base"]);
    let base_head = git_output(&["rev-parse", "HEAD"]);
    assert!(base_head.status.success());

    std::fs::write(
        root.join("notes.txt"),
        "shelf value\ncontext 1\ncontext 2\nother line\n",
    )
    .unwrap();
    if scope == "index" {
        git(&["add", "notes.txt"]);
    }
    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let diff = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=notes.txt&scope={scope}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(diff.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let created = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            &serde_json::json!({
                "name": "shelf branch edit",
                "description": "Restore on another branch",
                "expectedHeadOid": repository["head"],
                "items": [{
                    "path": "notes.txt",
                    "scope": scope,
                    "revision": diff["revision"],
                    "selections": []
                }]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(created.into_body(), usize::MAX).await.unwrap();
    let create_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, create_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let shelves = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(shelves.into_body(), usize::MAX).await.unwrap();
    let shelves: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let shelf_id = shelves[0]["shelfId"].as_str().unwrap().to_owned();

    git(&["checkout", "--quiet", "-b", "feature"]);
    if deleted {
        git(&["rm", "-f", "notes.txt"]);
    } else {
        std::fs::write(
            root.join("notes.txt"),
            "base value\ncontext 1\ncontext 2\nbranch tail\n",
        )
        .unwrap();
        git(&["add", "notes.txt"]);
    }
    git(&["commit", "--quiet", "-m", "target changes file"]);
    std::fs::write(root.join("unrelated.txt"), "unrelated staged\n").unwrap();
    git(&["add", "unrelated.txt"]);
    std::fs::write(root.join("unrelated.txt"), "unrelated unstaged\n").unwrap();
    if !deleted && scope == "workingTree" {
        std::fs::write(
            root.join("notes.txt"),
            "base value\ncontext 1\nstaged context\nbranch tail\n",
        )
        .unwrap();
        git(&["add", "notes.txt"]);
    }
    let before_cached = git_output(&["diff", "--cached", "--", "notes.txt"]).stdout;
    let unrelated_cached = git_output(&["diff", "--cached", "--", "unrelated.txt"]).stdout;
    let unrelated_worktree = git_output(&["diff", "--", "unrelated.txt"]).stdout;
    let target_head = String::from_utf8(git_output(&["rev-parse", "HEAD"]).stdout)
        .unwrap()
        .trim()
        .to_owned();
    let preview_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply-preview"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(preview_response.status(), StatusCode::OK);
    let bytes = to_bytes(preview_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(preview["expectedHeadOid"], target_head);
    assert_eq!(preview["canApplyCleanly"], false);
    assert_eq!(preview["canApplyWithConflicts"], true);

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply"),
            &serde_json::json!({
                "expectedHeadOid": preview["expectedHeadOid"],
                "previewRevision": preview["previewRevision"]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let apply_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    if !deleted {
        let done = wait_for_task(&app, apply_task["taskId"].as_str().unwrap()).await;
        assert_eq!(done["status"], "succeeded", "{done}");
        assert_eq!(
            std::fs::read_to_string(root.join("notes.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            if scope == "workingTree" {
                "shelf value\ncontext 1\nstaged context\nbranch tail\n"
            } else {
                "shelf value\ncontext 1\ncontext 2\nbranch tail\n"
            }
        );
        let cached = git_output(&["diff", "--cached", "--", "notes.txt"]);
        if scope == "workingTree" {
            assert_eq!(cached.stdout, before_cached);
        } else {
            assert!(!cached.stdout.is_empty());
        }
        assert_eq!(
            git_output(&["diff", "--cached", "--", "unrelated.txt"]).stdout,
            unrelated_cached
        );
        assert_eq!(
            git_output(&["diff", "--", "unrelated.txt"]).stdout,
            unrelated_worktree
        );
        return;
    }
    let waiting = wait_for_task_status(
        &app,
        apply_task["taskId"].as_str().unwrap(),
        "waitingForInput",
    )
    .await;
    assert!(waiting["operation"]
        .as_str()
        .unwrap()
        .starts_with("shelfApply:"));
    assert_eq!(waiting["failureCode"], "RESTORE_CONFLICT");
    assert!(waiting["commandExitCode"]
        .as_i64()
        .is_some_and(|code| code != 0));

    let recovery_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={}",
        waiting["taskId"].as_str().unwrap()
    );
    let recovery = app
        .clone()
        .oneshot(request(&recovery_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["operation"], "shelfApply");
    assert_eq!(
        recovery["conflictedPaths"],
        serde_json::json!(["notes.txt"])
    );
    assert!(!recovery["canContinue"].as_bool().unwrap());

    let conflict_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/conflicts/file?taskId={}&path=notes.txt",
        waiting["taskId"].as_str().unwrap()
    );
    let conflict = app
        .clone()
        .oneshot(request(&conflict_path, Some(CONFLICT_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(conflict.into_body(), usize::MAX).await.unwrap();
    let conflict: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(conflict["operation"], "shelfApply");
    assert_eq!(
        conflict["baseContent"],
        "base value\ncontext 1\ncontext 2\nother line\n"
    );
    assert!(conflict["oursContent"].is_null());
    assert_eq!(
        conflict["theirsContent"],
        "shelf value\ncontext 1\ncontext 2\nother line\n"
    );

    assert!(std::fs::read_to_string(root.join("notes.txt"))
        .unwrap()
        .contains("shelf value"));
    let retained = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(retained.status(), StatusCode::OK);
    // A modify/delete conflict already contains the local file. Resolve it
    // through the same routes as the resolver window, then verify its scope.
    let marked = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/resolved"),
            &serde_json::json!({
                "taskId": waiting["taskId"], "path": "notes.txt",
                "expectedOperation": "shelfApply", "expectedHeadOid": target_head,
                "expectedResultRevision": conflict["resultRevision"]
            })
            .to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(marked.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(marked.into_body(), usize::MAX).await.unwrap();
    let marked: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, marked["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let continued = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": waiting["taskId"], "action": "continue",
                "expectedOperation": "shelfApply", "expectedHeadOid": target_head,
                "expectedConflictedPaths": []
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(continued.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(continued.into_body(), usize::MAX).await.unwrap();
    let continued: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let done = wait_for_task(&app, continued["taskId"].as_str().unwrap()).await;
    assert_eq!(done["status"], "succeeded", "{done}");
    assert!(std::fs::read_to_string(root.join("notes.txt"))
        .unwrap()
        .contains("shelf value"));
    assert_eq!(
        git_output(&["diff", "--cached", "--", "notes.txt"])
            .stdout
            .is_empty(),
        scope == "workingTree"
    );
    assert_eq!(
        git_output(&["diff", "--cached", "--", "unrelated.txt"]).stdout,
        unrelated_cached
    );
    assert_eq!(
        git_output(&["diff", "--", "unrelated.txt"]).stdout,
        unrelated_worktree
    );
}

#[tokio::test]
async fn shelf_apply_conflicts_route_through_resolver_and_keep_worktree_scope_unstaged() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("shelf-conflict-repo");
    std::fs::create_dir(&root).unwrap();
    let git_output = |arguments: &[&str]| {
        std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(arguments)
            .output()
            .unwrap()
    };
    let git = |arguments: &[&str]| {
        let output = git_output(arguments);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "Shelf Conflict Test"]);
    git(&["config", "user.email", "shelf-conflict@example.invalid"]);
    std::fs::write(root.join("notes.txt"), "base value\nother line\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "base"]);
    let base_head = git_output(&["rev-parse", "HEAD"]);
    assert!(base_head.status.success());

    std::fs::write(root.join("notes.txt"), "shelf value\nother line\n").unwrap();
    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let diff = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=notes.txt&scope=workingTree"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(diff.into_body(), usize::MAX).await.unwrap();
    let diff: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let created = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            &serde_json::json!({
                "name": "shelf branch edit",
                "description": "Restore on another branch",
                "expectedHeadOid": repository["head"],
                "items": [{
                    "path": "notes.txt",
                    "scope": "workingTree",
                    "revision": diff["revision"],
                    "selections": []
                }]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(created.into_body(), usize::MAX).await.unwrap();
    let create_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, create_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let shelves = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(shelves.into_body(), usize::MAX).await.unwrap();
    let shelves: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let shelf_id = shelves[0]["shelfId"].as_str().unwrap().to_owned();

    git(&["checkout", "--quiet", "-b", "feature"]);
    std::fs::write(root.join("notes.txt"), "branch value\nother line\n").unwrap();
    git(&["commit", "--quiet", "-am", "branch edit"]);
    let target_head = String::from_utf8(git_output(&["rev-parse", "HEAD"]).stdout)
        .unwrap()
        .trim()
        .to_owned();
    let preview_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply-preview"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(preview_response.status(), StatusCode::OK);
    let bytes = to_bytes(preview_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(preview["expectedHeadOid"], target_head);
    assert_eq!(preview["canApplyCleanly"], false);
    assert_eq!(preview["canApplyWithConflicts"], true);

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/shelves/{shelf_id}/apply"),
            &serde_json::json!({
                "expectedHeadOid": preview["expectedHeadOid"],
                "previewRevision": preview["previewRevision"]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let apply_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let waiting = wait_for_task_status(
        &app,
        apply_task["taskId"].as_str().unwrap(),
        "waitingForInput",
    )
    .await;
    assert!(waiting["operation"]
        .as_str()
        .unwrap()
        .starts_with("shelfApply:"));

    let recovery_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={}",
        waiting["taskId"].as_str().unwrap()
    );
    let recovery = app
        .clone()
        .oneshot(request(&recovery_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["operation"], "shelfApply");
    assert_eq!(
        recovery["conflictedPaths"],
        serde_json::json!(["notes.txt"])
    );
    assert!(!recovery["canContinue"].as_bool().unwrap());

    let conflict_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/conflicts/file?taskId={}&path=notes.txt",
        waiting["taskId"].as_str().unwrap()
    );
    let conflict = app
        .clone()
        .oneshot(request(&conflict_path, Some(CONFLICT_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(conflict.into_body(), usize::MAX).await.unwrap();
    let conflict: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(conflict["operation"], "shelfApply");
    assert_eq!(conflict["baseContent"], "base value\nother line\n");
    assert_eq!(conflict["oursContent"], "branch value\nother line\n");
    assert_eq!(conflict["theirsContent"], "shelf value\nother line\n");

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let provider = app
            .clone()
            .oneshot(json_request(
                Method::PUT,
                "/api/v1/ai/settings",
                &serde_json::json!({ "activeProviderId": "local", "providers": [{ "id": "local", "name": "Local Anthropic", "apiFormat": "anthropicMessages", "baseUrl": format!("{endpoint}/v1"), "model": "mock-conflict-model" }] }).to_string(),
            ))
            .await
            .unwrap();
    assert_eq!(provider.status(), StatusCode::OK);
    let captured_request = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        let mut chunk = [0_u8; 4096];
        let (header_end, content_length) = loop {
            let read = stream.read(&mut chunk).await.unwrap();
            assert!(read > 0);
            bytes.extend_from_slice(&chunk[..read]);
            if let Some(header_end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&bytes[..header_end]);
                let content_length = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap();
                if bytes.len() >= header_end + 4 + content_length {
                    break (header_end, content_length);
                }
            }
        };
        let body =
            String::from_utf8(bytes[header_end + 4..header_end + 4 + content_length].to_vec())
                .unwrap();
        let response =
            r#"{"content":[{"type":"text","text":"```text\nsuggested merged result\n```"}]}"#;
        stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).as_bytes()).await.unwrap();
        body
    });
    let suggestion_request = serde_json::json!({
        "taskId": waiting["taskId"],
        "path": "notes.txt",
        "expectedOperation": conflict["operation"],
        "expectedHeadOid": conflict["headOid"],
        "expectedResultRevision": conflict["resultRevision"]
    });
    let suggestion = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/suggestion"),
            &suggestion_request.to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(suggestion.status(), StatusCode::OK);
    let bytes = to_bytes(suggestion.into_body(), usize::MAX).await.unwrap();
    let suggestion: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    // The proposal takes the working file's line endings (CRLF where Git checks files out so).
    let working_eol = if conflict["resultContent"].as_str().unwrap().contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    assert_eq!(
        suggestion["response"],
        format!("suggested merged result{working_eol}")
    );
    assert_eq!(suggestion["provider"], "Local Anthropic");
    assert_eq!(
        suggestion["files"],
        serde_json::json!(["notes.txt [base/ours/theirs/result]"])
    );
    let provider_prompt = captured_request.await.unwrap();
    assert!(provider_prompt.contains("BASE ("));
    assert!(provider_prompt.contains("OURS ("));
    assert!(provider_prompt.contains("THEIRS ("));
    assert!(provider_prompt.contains("CURRENT RESULT ("));
    // The conflict window previews exactly the instructions the provider receives.
    let ai_settings = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/ai-settings"),
            Some(CONFLICT_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(ai_settings.status(), StatusCode::OK);
    let bytes = to_bytes(ai_settings.into_body(), usize::MAX).await.unwrap();
    let ai_settings: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(ai_settings["activeProviderId"], "local");
    let instructions = ai_settings["promptInstructions"].as_str().unwrap();
    let sent: serde_json::Value = serde_json::from_str(&provider_prompt).unwrap();
    assert!(sent["messages"][0]["content"]
        .as_str()
        .unwrap()
        .starts_with(&format!("{instructions}\n\nOperation: ")));
    assert!(std::fs::read_to_string(root.join("notes.txt"))
        .unwrap()
        .contains("<<<<<<<"));

    let mutation = serde_json::json!({
        "taskId": waiting["taskId"],
        "path": "notes.txt",
        "expectedOperation": "shelfApply",
        "expectedHeadOid": target_head,
        "expectedResultRevision": conflict["resultRevision"]
    });
    let saved = app
        .clone()
        .oneshot(json_request_with_token(
            Method::PUT,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/file"),
            &serde_json::json!({
                "taskId": mutation["taskId"],
                "path": mutation["path"],
                "expectedOperation": mutation["expectedOperation"],
                "expectedHeadOid": mutation["expectedHeadOid"],
                "expectedResultRevision": mutation["expectedResultRevision"],
                "content": "resolved shelf value\nother line\n"
            })
            .to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    let bytes = to_bytes(saved.into_body(), usize::MAX).await.unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, saved["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let resolved_file = app
        .clone()
        .oneshot(request(&conflict_path, Some(CONFLICT_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(resolved_file.into_body(), usize::MAX)
        .await
        .unwrap();
    let resolved_file: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let marked = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/resolved"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "path": "notes.txt",
                "expectedOperation": "shelfApply",
                "expectedHeadOid": target_head,
                "expectedResultRevision": resolved_file["resultRevision"]
            })
            .to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    let bytes = to_bytes(marked.into_body(), usize::MAX).await.unwrap();
    let marked: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, marked["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );

    let recovery = app
        .clone()
        .oneshot(request(&recovery_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["conflictedPaths"], serde_json::json!([]));
    assert_eq!(recovery["canContinue"], true);
    let continued = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "action": "continue",
                "expectedOperation": "shelfApply",
                "expectedHeadOid": recovery["headOid"],
                "expectedConflictedPaths": []
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(continued.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(continued.into_body(), usize::MAX).await.unwrap();
    let continued: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, continued["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        wait_for_task(&app, waiting["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let content = std::fs::read_to_string(root.join("notes.txt")).unwrap();
    assert_eq!(content, "resolved shelf value\nother line\n");
    assert!(git_output(&["diff", "--cached", "--", "notes.txt"])
        .stdout
        .is_empty());
    assert!(
        String::from_utf8_lossy(&git_output(&["diff", "--", "notes.txt"]).stdout)
            .contains("resolved shelf value")
    );
    let shelves = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(shelves.into_body(), usize::MAX).await.unwrap();
    let shelves: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(shelves.as_array().unwrap().is_empty());

    let undo = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/undo"),
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(undo.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(undo.into_body(), usize::MAX).await.unwrap();
    let undo: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, undo["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("notes.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "branch value\nother line\n"
    );
    let shelves = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(shelves.into_body(), usize::MAX).await.unwrap();
    let shelves: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(shelves.as_array().unwrap().len(), 1);
    assert_eq!(shelves[0]["shelfId"], shelf_id);
}

#[tokio::test]
async fn task_history_settings_validate_persist_and_require_write_access() {
    let mut state = test_state();
    let store = crate::storage::RepositoryStore::default();
    state.tasks = TaskService::with_store(store.clone()).unwrap();
    let app = app_router(state, None);
    let response = app
        .clone()
        .oneshot(request("/api/v1/settings/tasks", Some(WRITE_TOKEN)))
        .await
        .unwrap();
    assert_eq!(json_body(response).await["retentionDays"], 15);
    for body in [
        "{\"retentionDays\":0}",
        "{\"retentionDays\":3651}",
        "{\"retentionDays\":1.5}",
        "{}",
    ] {
        let response = app
            .clone()
            .oneshot(json_request(Method::PUT, "/api/v1/settings/tasks", body))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PUT)
                .uri("/api/v1/settings/tasks")
                .header(AUTHORIZATION, format!("Bearer {READ_ONLY_TOKEN}"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from("{\"retentionDays\":7}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let response = app
        .oneshot(json_request(
            Method::PUT,
            "/api/v1/settings/tasks",
            "{\"retentionDays\":7}",
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json_body(response).await["retentionDays"], 7);
    assert_eq!(TaskService::with_store(store).unwrap().retention_days(), 7);
}

#[tokio::test]
async fn task_api_lists_progress_and_cancels_with_write_capability() {
    let tasks = TaskService::default();
    let task = tasks
        .submit(
            Some("repo-opaque".into()),
            None,
            "common-dir",
            "test-operation",
            |mut context| async move {
                context
                    .progress("Waiting for a safe stop point", Some(35))
                    .await;
                context.cancelled().await;
                Err(features::tasks::TaskFailure::Cancelled)
            },
        )
        .await
        .unwrap();
    let repositories = RepositoryManager::default();
    let app = app_router(
        AppState {
            read_write_token: Arc::new(WRITE_TOKEN.to_string()),
            read_only_token: Some(Arc::new(READ_ONLY_TOKEN.to_string())),
            conflict_token: None,
            credentials: test_credentials(),
            accounts: test_accounts(),
            commit_requests: crate::features::commits::CommitRequestRegistry::default(),
            events: EventBus::default(),
            shelf_store: Arc::new(repositories.store()),
            operation_creation: None,
            operation_queries: crate::features::operations::query::OperationQueryService {
                store: Arc::new(repositories.store()),
            },
            operation_actions:
                crate::features::operations::actions::OperationActionService::assemble(
                    repositories.store(),
                    repositories.target_reader(),
                    GitCommandService::default(),
                ),
            shelf_patch_checker: Arc::new(GitCommandService::default()),
            conflict_worktree: Arc::new(crate::storage::conflicts::ConflictWorktreeAdapter),
            diff_worktree: Arc::new(crate::storage::diff::DiffWorktreeAdapter),
            undo_store: Arc::new(repositories.store()),
            branch_favorites: Arc::new(repositories.store()),
            pipeline_store: Arc::new(repositories.store()),
            pipelines: test_pipelines(&repositories),
            ai_providers: Arc::new(crate::storage::settings::MemoryAiProviderStore::default()),
            history_search_index: Arc::new(repositories.store()),
            repositories: repositories.clone(),
            repository_targets: repositories.target_reader(),
            status: features::status::StatusService::new(repositories.clone()),
            tasks: tasks.clone(),
            tag_git: Arc::new(crate::git::tags::GitTagAdapter),
            branch_git: Arc::new(crate::git::refs::GitBranchAdapter),
            remote_git: Arc::new(crate::git::remote::GitRemoteAdapter),
            remote_commands: Arc::new(GitCommandService::default()),
            remote_preflight_read: Arc::new(GitCommandService::default()),
            remote_pull_recovery: Arc::new(GitCommandService::default()),
            git_commands: GitCommandService::default(),
            clones: CloneService::new(
                tasks.clone(),
                GitCommandService::default(),
                RepositoryManager::default(),
                Arc::new(crate::storage::cloning::CloneFilesystemAdapter),
            ),
        },
        None,
    );

    let listed = app
        .clone()
        .oneshot(request("/api/v1/tasks", Some(WRITE_TOKEN)))
        .await
        .unwrap();
    assert_eq!(listed.status(), StatusCode::OK);
    let bytes = to_bytes(listed.into_body(), usize::MAX).await.unwrap();
    let tasks_body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(tasks_body[0]["taskId"], task.task_id);

    let readonly_cancel = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/tasks/{}/cancel", task.task_id))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {READ_ONLY_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(readonly_cancel.status(), StatusCode::FORBIDDEN);

    let cancel = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/tasks/{}/cancel", task.task_id))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cancel.status(), StatusCode::OK);
    let bytes = to_bytes(cancel.into_body(), usize::MAX).await.unwrap();
    let cancelled: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(cancelled["status"] == "queued" || cancelled["status"] == "running");
    assert_eq!(cancelled["cancelRequested"], true);

    tokio::time::timeout(std::time::Duration::from_secs(1), async {
        loop {
            if tasks.get(&task.task_id).await.unwrap().status
                == features::tasks::TaskStatus::Cancelled
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn fetch_api_accepts_a_task_and_runs_git_against_the_registered_repository() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("repo");
    let bare_path = directory.path().join("remote.git");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |path: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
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
    };
    git(&repository_path, &["init", "--quiet"]);
    git(&repository_path, &["config", "user.name", "GitCrest Test"]);
    git(
        &repository_path,
        &["config", "user.email", "gitcrest-test@example.invalid"],
    );
    std::fs::write(repository_path.join("seed.txt"), "seed\n").unwrap();
    git(&repository_path, &["add", "."]);
    git(&repository_path, &["commit", "--quiet", "-m", "seed"]);
    let bare = std::process::Command::new("git")
        .args(["init", "--bare", "--quiet"])
        .arg(&bare_path)
        .output()
        .unwrap();
    assert!(bare.status.success());
    git(
        &repository_path,
        &["remote", "add", "origin", bare_path.to_str().unwrap()],
    );
    git(
        &repository_path,
        &["push", "--quiet", "-u", "origin", "HEAD"],
    );

    let repositories = RepositoryManager::default();
    let repository = repositories
        .open_path(repository_path.to_str().unwrap())
        .await
        .unwrap();
    let tasks = TaskService::default();
    let app = app_router(
        AppState {
            read_write_token: Arc::new(WRITE_TOKEN.to_string()),
            read_only_token: Some(Arc::new(READ_ONLY_TOKEN.to_string())),
            conflict_token: None,
            credentials: test_credentials(),
            accounts: test_accounts(),
            commit_requests: crate::features::commits::CommitRequestRegistry::default(),
            events: EventBus::default(),
            shelf_store: Arc::new(repositories.store()),
            operation_creation: None,
            operation_queries: crate::features::operations::query::OperationQueryService {
                store: Arc::new(repositories.store()),
            },
            operation_actions:
                crate::features::operations::actions::OperationActionService::assemble(
                    repositories.store(),
                    repositories.target_reader(),
                    GitCommandService::default(),
                ),
            shelf_patch_checker: Arc::new(GitCommandService::default()),
            conflict_worktree: Arc::new(crate::storage::conflicts::ConflictWorktreeAdapter),
            diff_worktree: Arc::new(crate::storage::diff::DiffWorktreeAdapter),
            undo_store: Arc::new(repositories.store()),
            branch_favorites: Arc::new(repositories.store()),
            pipeline_store: Arc::new(repositories.store()),
            pipelines: test_pipelines(&repositories),
            ai_providers: Arc::new(crate::storage::settings::MemoryAiProviderStore::default()),
            history_search_index: Arc::new(repositories.store()),
            repositories: repositories.clone(),
            repository_targets: repositories.target_reader(),
            status: features::status::StatusService::new(repositories.clone()),
            tasks: tasks.clone(),
            tag_git: Arc::new(crate::git::tags::GitTagAdapter),
            branch_git: Arc::new(crate::git::refs::GitBranchAdapter),
            remote_git: Arc::new(crate::git::remote::GitRemoteAdapter),
            remote_commands: Arc::new(GitCommandService::default()),
            remote_preflight_read: Arc::new(GitCommandService::default()),
            remote_pull_recovery: Arc::new(GitCommandService::default()),
            git_commands: GitCommandService::default(),
            clones: CloneService::new(
                tasks.clone(),
                GitCommandService::default(),
                RepositoryManager::default(),
                Arc::new(crate::storage::cloning::CloneFilesystemAdapter),
            ),
        },
        None,
    );
    let accepted = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{}/fetch", repository.repo_id))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"prune":false}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let task_id = task["taskId"].as_str().unwrap();

    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if tasks
                .get(task_id)
                .await
                .is_some_and(|task| task.status == features::tasks::TaskStatus::Succeeded)
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let completed = tasks.get(task_id).await.unwrap();
    assert_eq!(completed.status, features::tasks::TaskStatus::Succeeded);
    assert!(completed
        .logs
        .iter()
        .any(|line| line == "git fetch --progress"));
}

#[tokio::test]
async fn switching_to_a_remote_branch_fetches_and_tracks_it() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("repo");
    let writer_path = directory.path().join("writer");
    let bare_path = directory.path().join("remote.git");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |path: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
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
    };
    git(&repository_path, &["init", "--quiet", "-b", "main"]);
    git(
        &repository_path,
        &["config", "user.name", "Remote Switch Test"],
    );
    git(
        &repository_path,
        &["config", "user.email", "remote-switch@example.invalid"],
    );
    std::fs::write(repository_path.join("seed.txt"), "seed\n").unwrap();
    git(&repository_path, &["add", "seed.txt"]);
    git(&repository_path, &["commit", "--quiet", "-m", "seed"]);
    let bare = std::process::Command::new("git")
        .args(["init", "--bare", "--quiet"])
        .arg(&bare_path)
        .output()
        .unwrap();
    assert!(bare.status.success());
    git(
        &repository_path,
        &["remote", "add", "origin", bare_path.to_str().unwrap()],
    );
    git(
        &repository_path,
        &["push", "--quiet", "-u", "origin", "main"],
    );
    let clone = std::process::Command::new("git")
        .args(["clone", "--quiet"])
        .arg(&bare_path)
        .arg(&writer_path)
        .output()
        .unwrap();
    assert!(clone.status.success());
    git(&writer_path, &["config", "user.name", "Remote Writer"]);
    git(
        &writer_path,
        &["config", "user.email", "remote-writer@example.invalid"],
    );
    git(&writer_path, &["switch", "--quiet", "-c", "feature/remote"]);
    std::fs::write(writer_path.join("feature.txt"), "first\n").unwrap();
    git(&writer_path, &["add", "feature.txt"]);
    git(&writer_path, &["commit", "--quiet", "-m", "feature"]);
    git(
        &writer_path,
        &["push", "--quiet", "origin", "feature/remote"],
    );
    git(&repository_path, &["fetch", "--quiet", "origin"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap().to_owned();

    let preflight = |app: Router, repo_id: String| async move {
        let response = app
            .oneshot(request(
                &format!("/api/v1/repositories/{repo_id}/branches/switch-preflight?name=origin%2Ffeature%2Fremote&remote=true"),
                Some(READ_ONLY_TOKEN),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()
    };
    let switch = |app: Router, repo_id: String| async move {
        let response = app
            .clone()
            .oneshot(json_request(
                Method::POST,
                &format!("/api/v1/repositories/{repo_id}/branches/switch"),
                &serde_json::json!({ "name": "origin/feature/remote", "remote": true }).to_string(),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await
    };

    // No local branch tracks it yet: one is created, named after the remote branch.
    let first = preflight(app.clone(), repo_id.clone()).await;
    assert_eq!(first["localBranch"], "feature/remote");
    assert_eq!(first["createsLocalBranch"], true);
    assert_eq!(first["isClean"], true);
    assert_eq!(
        switch(app.clone(), repo_id.clone()).await["status"],
        "succeeded"
    );
    assert_eq!(
        git(&repository_path, &["branch", "--show-current"]),
        "feature/remote"
    );
    assert_eq!(
        git(
            &repository_path,
            &["rev-parse", "--abbrev-ref", "@{upstream}"]
        ),
        "origin/feature/remote"
    );
    assert!(repository_path.join("feature.txt").exists());

    // Switching to the remote branch it already tracks is a pull, not a switch.
    let current = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/branches/switch"),
            &serde_json::json!({ "name": "origin/feature/remote", "remote": true }).to_string(),
        ))
        .await
        .unwrap();
    let (status, code) = error_code(current).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "BRANCH_CURRENT");

    // A newer remote commit is fetched by the switch itself and fast-forwards the tracking branch.
    git(&repository_path, &["switch", "--quiet", "main"]);
    std::fs::write(writer_path.join("feature.txt"), "second\n").unwrap();
    git(&writer_path, &["commit", "--quiet", "-am", "newer feature"]);
    git(
        &writer_path,
        &["push", "--quiet", "origin", "feature/remote"],
    );
    let second = preflight(app.clone(), repo_id.clone()).await;
    assert_eq!(second["localBranch"], "feature/remote");
    assert_eq!(second["createsLocalBranch"], false);
    assert_eq!(
        switch(app.clone(), repo_id.clone()).await["status"],
        "succeeded"
    );
    assert_eq!(
        git(&repository_path, &["branch", "--show-current"]),
        "feature/remote"
    );
    assert_eq!(
        std::fs::read_to_string(repository_path.join("feature.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "second\n"
    );
    assert_eq!(
        git(&repository_path, &["rev-parse", "HEAD"]),
        git(&writer_path, &["rev-parse", "HEAD"])
    );

    // A local branch of the same name that tracks something else is never taken over.
    git(&repository_path, &["switch", "--quiet", "main"]);
    git(
        &repository_path,
        &["branch", "--quiet", "--unset-upstream", "feature/remote"],
    );
    let (status, code) = error_code(
        app.clone()
            .oneshot(request(
                &format!("/api/v1/repositories/{repo_id}/branches/switch-preflight?name=origin%2Ffeature%2Fremote&remote=true"),
                Some(READ_ONLY_TOKEN),
            ))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "BRANCH_ALREADY_EXISTS");
}

#[tokio::test]
async fn pull_api_preserves_only_overlapping_or_staged_edits_and_validates_strategy() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("repo");
    let writer_path = directory.path().join("writer");
    let bare_path = directory.path().join("remote.git");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |path: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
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
    };
    git(&repository_path, &["init", "--quiet"]);
    git(&repository_path, &["config", "user.name", "Pull API Test"]);
    git(
        &repository_path,
        &["config", "user.email", "pull-api@example.invalid"],
    );
    std::fs::write(repository_path.join("seed.txt"), "seed\n").unwrap();
    git(&repository_path, &["add", "seed.txt"]);
    git(&repository_path, &["commit", "--quiet", "-m", "seed"]);
    let bare = std::process::Command::new("git")
        .arg("init")
        .arg("--bare")
        .arg("--quiet")
        .arg(&bare_path)
        .output()
        .unwrap();
    assert!(bare.status.success());
    git(
        &repository_path,
        &["remote", "add", "origin", bare_path.to_str().unwrap()],
    );
    git(
        &repository_path,
        &["push", "--quiet", "-u", "origin", "HEAD"],
    );
    let clone = std::process::Command::new("git")
        .args(["clone", "--quiet"])
        .arg(&bare_path)
        .arg(&writer_path)
        .output()
        .unwrap();
    assert!(clone.status.success());
    git(&writer_path, &["config", "user.name", "Pull Writer"]);
    git(
        &writer_path,
        &["config", "user.email", "pull-writer@example.invalid"],
    );
    std::fs::write(writer_path.join("remote.txt"), "remote change\n").unwrap();
    git(&writer_path, &["add", "remote.txt"]);
    git(&writer_path, &["commit", "--quiet", "-m", "remote change"]);
    git(&writer_path, &["push", "--quiet", "origin", "HEAD"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();

    let preview = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/pull-preflight"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    let body = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["isClean"], true);
    assert_eq!(preview["behind"], 0);
    assert_eq!(preview["remoteName"], "origin");

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/pull"),
            &serde_json::json!({
                "expectedLocalOid": preview["localOid"],
                "expectedTrackingOid": preview["trackingOid"],
                "strategy": "merge",
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    assert!(repository_path.join("remote.txt").exists());

    std::fs::write(repository_path.join("local.txt"), "local edit\n").unwrap();
    let dirty = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/pull-preflight"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(dirty.into_body(), usize::MAX).await.unwrap();
    let dirty: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(dirty["isClean"], false);
    assert_eq!(dirty["dirtyPaths"][0], "local.txt");
    assert_eq!(dirty["mergeRequiresPreservation"], false);
    // A real merge pull keeps unrelated tracked, untracked and binary edits in place.
    std::fs::write(repository_path.join("seed.txt"), "local seed edit\n").unwrap();
    std::fs::write(repository_path.join("draft.bin"), [0_u8, 1, 2, 0, 255]).unwrap();
    std::fs::write(writer_path.join("remote.txt"), "new remote change\n").unwrap();
    git(
        &writer_path,
        &["commit", "--quiet", "-am", "second remote change"],
    );
    git(&writer_path, &["push", "--quiet", "origin", "HEAD"]);
    git(&repository_path, &["fetch", "--quiet"]);
    let read_preview = || {
        request(
            &format!("/api/v1/repositories/{repo_id}/pull-preflight"),
            Some(WRITE_TOKEN),
        )
    };
    let response = app.clone().oneshot(read_preview()).await.unwrap();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let safe: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(safe["mergeRequiresPreservation"], false);
    let accepted = app.clone().oneshot(json_request(Method::POST,
        &format!("/api/v1/repositories/{repo_id}/pull"),
        &serde_json::json!({"expectedLocalOid": safe["localOid"], "expectedTrackingOid": safe["trackingOid"], "strategy": "merge"}).to_string()
    )).await.unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let done = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(done["status"], "succeeded", "{done}");
    assert_eq!(
        std::fs::read_to_string(repository_path.join("seed.txt")).unwrap(),
        "local seed edit\n"
    );
    assert_eq!(
        std::fs::read(repository_path.join("draft.bin")).unwrap(),
        [0_u8, 1, 2, 0, 255]
    );
    // Staged changes need preservation even when they do not overlap upstream.
    git(&repository_path, &["add", "seed.txt"]);
    let response = app.clone().oneshot(read_preview()).await.unwrap();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let staged: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(staged["mergeRequiresPreservation"], true);
    let rejected = app.clone().oneshot(json_request(Method::POST,
        &format!("/api/v1/repositories/{repo_id}/pull"),
        &serde_json::json!({"expectedLocalOid": staged["localOid"], "expectedTrackingOid": staged["trackingOid"], "strategy": "merge"}).to_string()
    )).await.unwrap();
    assert_eq!(error_code(rejected).await.1, "PULL_REQUIRES_CLEAN");
    git(
        &repository_path,
        &["reset", "--quiet", "HEAD", "--", "seed.txt"],
    );
    // Overlapping paths require preservation before execution.
    std::fs::write(writer_path.join("seed.txt"), "upstream seed edit\n").unwrap();
    git(
        &writer_path,
        &["commit", "--quiet", "-am", "overlapping remote edit"],
    );
    git(&writer_path, &["push", "--quiet", "origin", "HEAD"]);
    git(&repository_path, &["fetch", "--quiet"]);
    let response = app.clone().oneshot(read_preview()).await.unwrap();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let dirty: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(dirty["mergeRequiresPreservation"], true);
    let rejected = app
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/pull"),
            &serde_json::json!({
                "expectedLocalOid": dirty["localOid"],
                "expectedTrackingOid": dirty["trackingOid"],
                "strategy": "rebase",
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(rejected).await,
        (StatusCode::CONFLICT, "PULL_REQUIRES_CLEAN".into())
    );
    assert_eq!(
        std::fs::read_to_string(repository_path.join("local.txt")).unwrap(),
        "local edit\n"
    );
}

#[tokio::test]
async fn rebase_preview_lists_ordered_commits_and_disables_dirty_worktrees() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("rebase-preview-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Rebase Preview Test"]);
    git(&["config", "user.email", "rebase-preview@example.invalid"]);
    std::fs::write(repository_path.join("base.txt"), "base\n").unwrap();
    git(&["add", "base.txt"]);
    git(&["commit", "--quiet", "-m", "base"]);
    let onto_oid = String::from_utf8(git(&["rev-parse", "HEAD"]))
        .unwrap()
        .trim()
        .to_owned();
    for (name, content) in [("first", "first\n"), ("second", "second\n")] {
        std::fs::write(repository_path.join("change.txt"), content).unwrap();
        git(&["add", "change.txt"]);
        git(&["commit", "--quiet", "-m", name]);
    }

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let direct_preview = features::workflows::rebase::read_preview(
        &GitCommandService::default(),
        repo_id.to_owned(),
        &repository_path,
        &onto_oid,
    )
    .await
    .unwrap();
    assert_eq!(direct_preview.commits.len(), 2);
    let preview_path =
        format!("/api/v1/repositories/{repo_id}/workflows/rebase-preview?ontoOid={onto_oid}");
    let response = app
        .clone()
        .oneshot(request(&preview_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&bytes)
    );
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(preview["ontoOid"], onto_oid);
    assert_eq!(preview["currentBranch"], "main");
    assert_eq!(preview["commits"].as_array().unwrap().len(), 2);
    assert_eq!(preview["commits"][0]["subject"], "first");
    assert_eq!(preview["commits"][1]["subject"], "second");
    assert_eq!(preview["canStart"], true);
    assert!(preview["previewRevision"]
        .as_str()
        .unwrap()
        .starts_with("sha256:"));

    std::fs::write(repository_path.join("dirty.txt"), "uncommitted\n").unwrap();
    let dirty = app
        .oneshot(request(&preview_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(dirty.into_body(), usize::MAX).await.unwrap();
    let dirty: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(dirty["canStart"], false);
    assert_eq!(dirty["dirtyPaths"], serde_json::json!(["dirty.txt"]));
}

#[tokio::test]
async fn interactive_rebase_applies_edit_squash_drop_and_keeps_backup() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("rebase-task-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Rebase Task Test"]);
    git(&["config", "user.email", "rebase-task@example.invalid"]);
    std::fs::write(repository_path.join("base.txt"), "base\n").unwrap();
    git(&["add", "base.txt"]);
    git(&["commit", "--quiet", "-m", "base"]);
    git(&["checkout", "--quiet", "-b", "feature"]);
    std::fs::write(repository_path.join("first.txt"), "first\n").unwrap();
    git(&["add", "first.txt"]);
    git(&["commit", "--quiet", "-m", "first feature"]);
    std::fs::write(repository_path.join("second.txt"), "second\n").unwrap();
    git(&["add", "second.txt"]);
    git(&["commit", "--quiet", "-m", "second feature"]);
    std::fs::write(repository_path.join("third.txt"), "third\n").unwrap();
    git(&["add", "third.txt"]);
    git(&["commit", "--quiet", "-m", "third feature"]);
    let old_head = git(&["rev-parse", "HEAD"]);
    git(&["update-ref", "refs/remotes/origin/feature", &old_head]);
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(repository_path.join("target.txt"), "target\n").unwrap();
    git(&["add", "target.txt"]);
    git(&["commit", "--quiet", "-m", "onto target"]);
    let onto_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "feature"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let preview_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-preview?ontoOid={onto_oid}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(preview_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let mut todo = preview["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(
            |commit| serde_json::json!({ "oid": commit["oid"], "action": "pick", "message": null }),
        )
        .collect::<Vec<_>>();
    todo[0]["action"] = serde_json::json!("edit");
    todo[1]["action"] = serde_json::json!("squash");
    todo[2]["action"] = serde_json::json!("drop");
    assert_eq!(preview["canStart"], true);
    assert_eq!(preview["commits"].as_array().unwrap().len(), 3);
    assert_eq!(preview["publishedCommitOids"].as_array().unwrap().len(), 3);
    let missing_confirmation = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-preview"),
            &serde_json::json!({
                "expectedHeadOid": old_head,
                "expectedOntoOid": onto_oid,
                "previewRevision": preview["previewRevision"],
                "todo": todo,
                "confirmDrop": true,
                "confirmPublishedRewrite": false
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(missing_confirmation.status(), StatusCode::BAD_REQUEST);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-preview"),
            &serde_json::json!({
                "expectedHeadOid": old_head,
                "expectedOntoOid": onto_oid,
                "previewRevision": preview["previewRevision"],
                "todo": todo,
                "confirmDrop": true,
                "confirmPublishedRewrite": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let accepted: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let waiting = wait_for_task_status(
        &app,
        accepted["taskId"].as_str().unwrap(),
        "waitingForInput",
    )
    .await;
    git(&["commit", "--amend", "--quiet", "-m", "Edited feature"]);
    let recovery_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={}",
        waiting["taskId"].as_str().unwrap()
    );
    let recovery_response = app
        .clone()
        .oneshot(request(&recovery_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(recovery_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["operation"], "rebase");
    assert_eq!(recovery["canContinue"], true);
    let continued = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "action": "continue",
                "expectedOperation": "rebase",
                "expectedHeadOid": recovery["headOid"],
                "expectedConflictedPaths": []
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(continued.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(continued.into_body(), usize::MAX).await.unwrap();
    let continued: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, continued["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let completed = wait_for_task(&app, waiting["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    let log = completed["logs"].to_string();
    assert!(log.contains("refs/gitcrest/rebase-backups/"));
    assert_eq!(git(&["rev-parse", "HEAD~1"]), onto_oid);
    assert_eq!(
        git(&["rev-list", "--count", &format!("{onto_oid}..HEAD")]),
        "1"
    );
    assert_eq!(git(&["log", "-1", "--format=%s"]), "Edited feature");
    assert!(repository_path.join("first.txt").exists());
    assert!(repository_path.join("second.txt").exists());
    assert!(!repository_path.join("third.txt").exists());
    assert_eq!(
        git(&[
            "rev-parse",
            &format!(
                "refs/gitcrest/rebase-backups/{}",
                accepted["taskId"].as_str().unwrap()
            )
        ]),
        old_head
    );
    assert_eq!(git(&["rev-parse", "--abbrev-ref", "HEAD"]), "feature");

    let backups_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-backups"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(backups_response.status(), StatusCode::OK);
    let bytes = to_bytes(backups_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let backups: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(backups["canRollback"], true);
    let backup_reference = format!(
        "refs/gitcrest/rebase-backups/{}",
        accepted["taskId"].as_str().unwrap()
    );
    let missing_confirmation = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-rollback"),
            &serde_json::json!({
                "expectedHeadOid": git(&["rev-parse", "HEAD"]),
                "backupReference": backup_reference,
                "backupOid": old_head,
                "confirmRollback": false
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(missing_confirmation.status(), StatusCode::BAD_REQUEST);
    let invalid_reference = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-rollback"),
            &serde_json::json!({
                "expectedHeadOid": git(&["rev-parse", "HEAD"]),
                "backupReference": "refs/heads/main",
                "backupOid": old_head,
                "confirmRollback": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(invalid_reference.status(), StatusCode::BAD_REQUEST);
    let rollback = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-rollback"),
            &serde_json::json!({
                "expectedHeadOid": git(&["rev-parse", "HEAD"]),
                "backupReference": backup_reference,
                "backupOid": old_head,
                "confirmRollback": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(rollback.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(rollback.into_body(), usize::MAX).await.unwrap();
    let rollback: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let restored = wait_for_task(&app, rollback["taskId"].as_str().unwrap()).await;
    assert_eq!(restored["status"], "succeeded");
    assert_eq!(git(&["rev-parse", "HEAD"]), old_head);
    assert_eq!(git(&["log", "-1", "--format=%s"]), "third feature");
    assert!(restored["logs"].to_string().contains("before-rollback"));
}

#[tokio::test]
async fn rebase_conflict_uses_workflow_resolver_and_continues() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("rebase-conflict-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Rebase Conflict Test"]);
    git(&["config", "user.email", "rebase-conflict@example.invalid"]);
    std::fs::write(repository_path.join("notes.txt"), "base line\nkeep line\n").unwrap();
    git(&["add", "notes.txt"]);
    git(&["commit", "--quiet", "-m", "base"]);
    git(&["checkout", "--quiet", "-b", "feature"]);
    std::fs::write(
        repository_path.join("notes.txt"),
        "feature line\nkeep line\n",
    )
    .unwrap();
    git(&["commit", "--quiet", "-am", "feature edit"]);
    let original_head = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(
        repository_path.join("notes.txt"),
        "target line\nkeep line\n",
    )
    .unwrap();
    git(&["commit", "--quiet", "-am", "target edit"]);
    let onto_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "feature"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let preview_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-preview?ontoOid={onto_oid}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(preview_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let todo = preview["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(
            |commit| serde_json::json!({ "oid": commit["oid"], "action": "pick", "message": null }),
        )
        .collect::<Vec<_>>();
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-preview"),
            &serde_json::json!({
                "expectedHeadOid": original_head,
                "expectedOntoOid": onto_oid,
                "previewRevision": preview["previewRevision"],
                "todo": todo,
                "confirmDrop": false,
                "confirmPublishedRewrite": false
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let accepted: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let waiting = wait_for_task_status(
        &app,
        accepted["taskId"].as_str().unwrap(),
        "waitingForInput",
    )
    .await;
    let recovery_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={}",
        waiting["taskId"].as_str().unwrap()
    );
    let recovery_response = app
        .clone()
        .oneshot(request(&recovery_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(recovery_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["operation"], "rebase");
    assert_eq!(
        recovery["conflictedPaths"],
        serde_json::json!(["notes.txt"])
    );
    assert!(recovery["canAbort"].as_bool().unwrap());

    let conflict_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/conflicts/file?taskId={}&path=notes.txt",
        waiting["taskId"].as_str().unwrap()
    );
    let conflict_response = app
        .clone()
        .oneshot(request(&conflict_path, Some(CONFLICT_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(conflict_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let conflict: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(conflict["operation"], "rebase");
    let save_response = app
        .clone()
        .oneshot(json_request_with_token(
            Method::PUT,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/file"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "path": "notes.txt",
                "expectedOperation": "rebase",
                "expectedHeadOid": conflict["headOid"],
                "expectedResultRevision": conflict["resultRevision"],
                "content": "resolved feature line\nkeep line\n"
            })
            .to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    let bytes = to_bytes(save_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, saved["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let fresh_conflict = app
        .clone()
        .oneshot(request(&conflict_path, Some(CONFLICT_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(fresh_conflict.into_body(), usize::MAX)
        .await
        .unwrap();
    let fresh_conflict: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let resolved = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/resolved"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "path": "notes.txt",
                "expectedOperation": "rebase",
                "expectedHeadOid": fresh_conflict["headOid"],
                "expectedResultRevision": fresh_conflict["resultRevision"]
            })
            .to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    let bytes = to_bytes(resolved.into_body(), usize::MAX).await.unwrap();
    let resolved: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, resolved["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let refreshed = app
        .clone()
        .oneshot(request(&recovery_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(refreshed.into_body(), usize::MAX).await.unwrap();
    let refreshed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(refreshed["canContinue"], true);
    let continued = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "action": "continue",
                "expectedOperation": "rebase",
                "expectedHeadOid": refreshed["headOid"],
                "expectedConflictedPaths": []
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(continued.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(continued.into_body(), usize::MAX).await.unwrap();
    let continued: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, continued["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        wait_for_task(&app, waiting["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(git(&["rev-parse", "HEAD~1"]), onto_oid);
    assert_eq!(
        std::fs::read_to_string(repository_path.join("notes.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "resolved feature line\nkeep line\n"
    );

    let pre_abort_head = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(
        repository_path.join("notes.txt"),
        "new target line\nkeep line\n",
    )
    .unwrap();
    git(&["commit", "--quiet", "-am", "new target edit"]);
    let abort_onto_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "feature"]);
    let abort_preview_response = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/rebase-preview?ontoOid={abort_onto_oid}"
            ),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(abort_preview_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let abort_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let abort_todo = abort_preview["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(
            |commit| serde_json::json!({ "oid": commit["oid"], "action": "pick", "message": null }),
        )
        .collect::<Vec<_>>();
    let abort_accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/rebase-preview"),
            &serde_json::json!({
                "expectedHeadOid": pre_abort_head,
                "expectedOntoOid": abort_onto_oid,
                "previewRevision": abort_preview["previewRevision"],
                "todo": abort_todo,
                "confirmDrop": false,
                "confirmPublishedRewrite": false
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(abort_accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(abort_accepted.into_body(), usize::MAX)
        .await
        .unwrap();
    let abort_accepted: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let abort_waiting = wait_for_task_status(
        &app,
        abort_accepted["taskId"].as_str().unwrap(),
        "waitingForInput",
    )
    .await;
    let abort_recovery_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={}",
        abort_waiting["taskId"].as_str().unwrap()
    );
    let abort_recovery_response = app
        .clone()
        .oneshot(request(&abort_recovery_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(abort_recovery_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let abort_recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(abort_recovery["canAbort"], true);
    let aborted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": abort_waiting["taskId"],
                "action": "abort",
                "expectedOperation": "rebase",
                "expectedHeadOid": abort_recovery["headOid"],
                "expectedConflictedPaths": abort_recovery["conflictedPaths"]
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(aborted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(aborted.into_body(), usize::MAX).await.unwrap();
    let aborted: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, aborted["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        wait_for_task(&app, abort_waiting["taskId"].as_str().unwrap()).await["status"],
        "cancelled"
    );
    assert_eq!(git(&["rev-parse", "HEAD"]), pre_abort_head);
    assert_eq!(
        std::fs::read_to_string(repository_path.join("notes.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "resolved feature line\nkeep line\n"
    );
}

#[tokio::test]
async fn reset_requires_review_confirmation_and_keeps_a_recovery_reference() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("reset-workflow-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Reset Workflow Test"]);
    git(&["config", "user.email", "reset-workflow@example.invalid"]);
    std::fs::write(repository_path.join("base.txt"), "base\n").unwrap();
    git(&["add", "base.txt"]);
    git(&["commit", "--quiet", "-m", "base"]);
    let target_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "-b", "feature"]);
    std::fs::write(repository_path.join("feature.txt"), "feature\n").unwrap();
    git(&["add", "feature.txt"]);
    git(&["commit", "--quiet", "-m", "feature commit"]);
    let old_head = git(&["rev-parse", "HEAD"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let preview_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/reset-preview?targetOid={target_oid}&mode=mixed"
    );
    let preview_response = app
        .clone()
        .oneshot(request(&preview_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    assert_eq!(preview_response.status(), StatusCode::OK);
    let bytes = to_bytes(preview_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(preview["commitsRemoved"], 1);
    assert_eq!(preview["commitsAdded"], 0);
    assert_eq!(preview["affectedPaths"], serde_json::json!(["feature.txt"]));
    assert_eq!(preview["canStart"], true);

    let missing_confirmation = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/reset-preview"),
            &serde_json::json!({
                "expectedHeadOid": old_head,
                "targetOid": target_oid,
                "mode": "mixed",
                "previewRevision": preview["previewRevision"],
                "confirmReset": false
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(missing_confirmation.status(), StatusCode::BAD_REQUEST);
    assert_eq!(git(&["rev-parse", "HEAD"]), old_head);
    let stale_review = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/reset-preview"),
            &serde_json::json!({
                "expectedHeadOid": old_head,
                "targetOid": target_oid,
                "mode": "mixed",
                "previewRevision": format!("sha256:{}", "0".repeat(64)),
                "confirmReset": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(stale_review.status(), StatusCode::PRECONDITION_FAILED);
    assert_eq!(git(&["rev-parse", "HEAD"]), old_head);

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/reset-preview"),
            &serde_json::json!({
                "expectedHeadOid": old_head,
                "targetOid": target_oid,
                "mode": "mixed",
                "previewRevision": preview["previewRevision"],
                "confirmReset": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let accepted: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let completed = wait_for_task(&app, accepted["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded", "{completed}");
    assert_eq!(git(&["rev-parse", "HEAD"]), target_oid);
    assert!(completed["logs"]
        .to_string()
        .contains("refs/gitcrest/reset-backups/"));
    assert_eq!(
        git(&[
            "rev-parse",
            &format!(
                "refs/gitcrest/reset-backups/{}",
                accepted["taskId"].as_str().unwrap()
            )
        ]),
        old_head
    );
    assert_eq!(
        std::fs::read_to_string(repository_path.join("feature.txt")).unwrap(),
        "feature\n"
    );
    git(&["clean", "-f"]);
    let backups_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/workflows/reset-backups"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(backups_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let backups: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(backups["canRestore"], true);
    let backup_reference = format!(
        "refs/gitcrest/reset-backups/{}",
        accepted["taskId"].as_str().unwrap()
    );
    let missing_restore_confirmation = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/reset-restore"),
            &serde_json::json!({
                "expectedHeadOid": target_oid,
                "backupReference": backup_reference,
                "backupOid": old_head,
                "confirmRestore": false
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(
        missing_restore_confirmation.status(),
        StatusCode::BAD_REQUEST
    );
    let restore = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/reset-restore"),
            &serde_json::json!({
                "expectedHeadOid": target_oid,
                "backupReference": backup_reference,
                "backupOid": old_head,
                "confirmRestore": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(restore.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(restore.into_body(), usize::MAX).await.unwrap();
    let restore: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let restored = wait_for_task(&app, restore["taskId"].as_str().unwrap()).await;
    assert_eq!(restored["status"], "succeeded");
    assert_eq!(git(&["rev-parse", "HEAD"]), old_head);
    assert!(restored["logs"].to_string().contains("before-restore"));
    assert!(repository_path.join("feature.txt").exists());

    std::fs::write(repository_path.join("base.txt"), "local edit\n").unwrap();
    let hard_preview_path = format!(
        "/api/v1/repositories/{repo_id}/workflows/reset-preview?targetOid={target_oid}&mode=hard"
    );
    let hard_preview = app
        .clone()
        .oneshot(request(&hard_preview_path, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(hard_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let hard_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(hard_preview["canStart"], false);
    let hard_reset = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/reset-preview"),
            &serde_json::json!({
                "expectedHeadOid": hard_preview["expectedHeadOid"],
                "targetOid": target_oid,
                "mode": "hard",
                "previewRevision": hard_preview["previewRevision"],
                "confirmReset": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(hard_reset.status(), StatusCode::CONFLICT);
    assert_eq!(
        std::fs::read_to_string(repository_path.join("base.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "local edit\n"
    );
}

#[tokio::test]
async fn workflow_preflight_resolves_commit_targets_and_lists_conflicts() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("workflow-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Workflow API Test"]);
    git(&["config", "user.email", "workflow-api@example.invalid"]);
    std::fs::write(repository_path.join("base.txt"), "base\n").unwrap();
    git(&["add", "base.txt"]);
    git(&["commit", "--quiet", "-m", "base"]);
    git(&["checkout", "--quiet", "-b", "side"]);
    std::fs::write(repository_path.join("base.txt"), "side\n").unwrap();
    git(&["commit", "--quiet", "-am", "side change"]);
    let side_oid = String::from_utf8(git(&["rev-parse", "HEAD"]))
        .unwrap()
        .trim()
        .to_owned();
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(repository_path.join("base.txt"), "main\n").unwrap();
    git(&["commit", "--quiet", "-am", "main change"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let uri = format!(
        "/api/v1/repositories/{repo_id}/workflows/preflight?action=merge&targetOid={side_oid}"
    );
    let clean = app
        .clone()
        .oneshot(request(&uri, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    assert_eq!(clean.status(), StatusCode::OK);
    let bytes = to_bytes(clean.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let head_oid = String::from_utf8(git(&["rev-parse", "main"]))
        .unwrap()
        .trim()
        .to_owned();
    assert_eq!(preview["headOid"], head_oid);
    assert_eq!(preview["targetOid"], side_oid);
    assert_eq!(preview["targetSubject"], "side change");
    assert_eq!(preview["isClean"], true);
    assert_eq!(preview["canStart"], true);

    std::fs::write(repository_path.join("local.txt"), "local edit\n").unwrap();
    let dirty = app
        .clone()
        .oneshot(request(&uri, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(dirty.into_body(), usize::MAX).await.unwrap();
    let dirty: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(dirty["canStart"], true);
    assert_eq!(dirty["dirtyPaths"][0], "local.txt");

    std::fs::remove_file(repository_path.join("local.txt")).unwrap();
    let conflict = std::process::Command::new("git")
        .arg("-C")
        .arg(&repository_path)
        .args(["merge", "side"])
        .output()
        .unwrap();
    assert!(!conflict.status.success());
    let active = app
        .clone()
        .oneshot(request(&uri, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(active.into_body(), usize::MAX).await.unwrap();
    let active: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(active["operationInProgress"], "merge");
    assert_eq!(active["conflictedPaths"][0], "base.txt");
    assert_eq!(active["canStart"], false);
    let invalid = app
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/preflight?action=revert&targetOid={}",
                "f".repeat(40)
            ),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn workflow_tasks_complete_merge_cherry_pick_revert_and_wait_on_conflicts() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("workflow-task-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Workflow Task Test"]);
    git(&["config", "user.email", "workflow-task@example.invalid"]);
    std::fs::write(repository_path.join("base.txt"), "base\n").unwrap();
    git(&["add", "base.txt"]);
    git(&["commit", "--quiet", "-m", "base"]);
    git(&["checkout", "--quiet", "-b", "feature"]);
    std::fs::write(repository_path.join("feature.txt"), "feature\n").unwrap();
    git(&["add", "feature.txt"]);
    git(&["commit", "--quiet", "-m", "feature"]);
    let feature_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "main"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let start = |action: &str, target_oid: &str, expected_head_oid: &str| {
        json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows"),
            &serde_json::json!({
                "action": action,
                "targetOid": target_oid,
                "expectedHeadOid": expected_head_oid,
            })
            .to_string(),
        )
    };
    let preview = |action: &str, target_oid: &str| {
        request(
                &format!(
                    "/api/v1/repositories/{repo_id}/workflows/preflight?action={action}&targetOid={target_oid}"
                ),
                Some(WRITE_TOKEN),
            )
    };
    let recovery_preview = |task_id: &str| {
        request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={task_id}"
            ),
            Some(WRITE_TOKEN),
        )
    };
    let recover = |request_body: serde_json::Value| {
        json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &request_body.to_string(),
        )
    };

    let merge_preview = app
        .clone()
        .oneshot(preview("merge", &feature_oid))
        .await
        .unwrap();
    let bytes = to_bytes(merge_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let merge_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let accepted = app
        .clone()
        .oneshot(start(
            "merge",
            merge_preview["targetOid"].as_str().unwrap(),
            merge_preview["headOid"].as_str().unwrap(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let merge_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let merge_task = wait_for_task(&app, merge_task["taskId"].as_str().unwrap()).await;
    assert_eq!(merge_task["status"], "succeeded");
    assert_eq!(git(&["rev-parse", "HEAD"]), feature_oid);

    git(&["checkout", "--quiet", "-b", "cherry-source"]);
    std::fs::write(repository_path.join("cherry.txt"), "cherry\n").unwrap();
    git(&["add", "cherry.txt"]);
    git(&["commit", "--quiet", "-m", "cherry source"]);
    let cherry_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "main"]);
    let cherry_preview = app
        .clone()
        .oneshot(preview("cherryPick", &cherry_oid))
        .await
        .unwrap();
    let bytes = to_bytes(cherry_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let cherry_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let accepted = app
        .clone()
        .oneshot(start(
            "cherryPick",
            cherry_preview["targetOid"].as_str().unwrap(),
            cherry_preview["headOid"].as_str().unwrap(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let cherry_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let cherry_task = wait_for_task(&app, cherry_task["taskId"].as_str().unwrap()).await;
    assert_eq!(cherry_task["status"], "succeeded");
    assert_eq!(
        std::fs::read_to_string(repository_path.join("cherry.txt"))
            .unwrap()
            .trim_end(),
        "cherry"
    );
    let cherry_commit = git(&["rev-parse", "HEAD"]);

    let revert_preview = app
        .clone()
        .oneshot(preview("revert", &cherry_commit))
        .await
        .unwrap();
    let bytes = to_bytes(revert_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let revert_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let accepted = app
        .clone()
        .oneshot(start(
            "revert",
            revert_preview["targetOid"].as_str().unwrap(),
            revert_preview["headOid"].as_str().unwrap(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let revert_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let revert_task = wait_for_task(&app, revert_task["taskId"].as_str().unwrap()).await;
    assert_eq!(revert_task["status"], "succeeded");
    assert!(!repository_path.join("cherry.txt").exists());

    git(&["checkout", "--quiet", "-b", "conflict-source"]);
    std::fs::write(repository_path.join("shared.txt"), "source\n").unwrap();
    git(&["add", "shared.txt"]);
    git(&["commit", "--quiet", "-m", "conflict source"]);
    let conflict_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(repository_path.join("shared.txt"), "main\n").unwrap();
    git(&["add", "shared.txt"]);
    git(&["commit", "--quiet", "-m", "conflict main"]);
    let conflict_preview = app
        .clone()
        .oneshot(preview("cherryPick", &conflict_oid))
        .await
        .unwrap();
    let bytes = to_bytes(conflict_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let conflict_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let accepted = app
        .clone()
        .oneshot(start(
            "cherryPick",
            conflict_preview["targetOid"].as_str().unwrap(),
            conflict_preview["headOid"].as_str().unwrap(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let conflict_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let waiting = wait_for_task_status(
        &app,
        conflict_task["taskId"].as_str().unwrap(),
        "waitingForInput",
    )
    .await;
    assert_eq!(waiting["phase"], "Waiting for input");
    assert_eq!(waiting["failureCode"], "HISTORY_CONFLICT");
    assert_eq!(waiting["commandExitCode"], 1);
    assert!(waiting["message"]
        .as_str()
        .unwrap()
        .contains("unresolved Git operation"));
    let conflict_status = app
        .clone()
        .oneshot(preview("revert", &conflict_oid))
        .await
        .unwrap();
    let bytes = to_bytes(conflict_status.into_body(), usize::MAX)
        .await
        .unwrap();
    let conflict_status: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(conflict_status["operationInProgress"], "cherryPick");
    assert_eq!(conflict_status["conflictedPaths"][0], "shared.txt");
    let conflict_file = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/conflicts/file?taskId={}&path=shared.txt",
                conflict_task["taskId"].as_str().unwrap()
            ),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(conflict_file.status(), StatusCode::OK);
    let bytes = to_bytes(conflict_file.into_body(), usize::MAX)
        .await
        .unwrap();
    let conflict_file: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(conflict_file["path"], "shared.txt");
    assert!(conflict_file["baseContent"].is_null());
    assert_eq!(conflict_file["oursContent"], "main\n");
    assert_eq!(conflict_file["theirsContent"], "source\n");
    assert!(conflict_file["resultContent"]
        .as_str()
        .unwrap()
        .contains("<<<<<<<"));
    assert_eq!(conflict_file["isText"], true);
    let conflict_file_uri = format!(
        "/api/v1/repositories/{repo_id}/workflows/conflicts/file?taskId={}&path=shared.txt",
        conflict_task["taskId"].as_str().unwrap()
    );
    let save_body = serde_json::json!({
        "taskId": conflict_task["taskId"],
        "path": "shared.txt",
        "expectedOperation": "cherryPick",
        "expectedHeadOid": conflict_file["headOid"],
        "expectedResultRevision": conflict_file["resultRevision"],
        "content": "resolved through API\n",
    })
    .to_string();
    let unresolved_request = serde_json::json!({
        "taskId": conflict_task["taskId"],
        "path": "shared.txt",
        "expectedOperation": "cherryPick",
        "expectedHeadOid": conflict_file["headOid"],
        "expectedResultRevision": conflict_file["resultRevision"],
    })
    .to_string();
    assert!(
        conflict_capability_allows(
            &Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/resolved")
        ),
        "unexpected repository ID: {repo_id}"
    );
    let unresolved = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/resolved"),
            &unresolved_request,
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    let (unresolved_status, unresolved_code) = error_code(unresolved).await;
    assert_eq!(unresolved_status, StatusCode::CONFLICT, "{unresolved_code}");
    assert_eq!(unresolved_code, "WORKFLOW_RECOVERY_NOT_ALLOWED");
    let denied_save = app
        .clone()
        .oneshot(json_request_with_token(
            Method::PUT,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/file"),
            &save_body,
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(denied_save.status(), StatusCode::FORBIDDEN);
    let accepted_save = app
        .clone()
        .oneshot(json_request_with_token(
            Method::PUT,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/file"),
            &save_body,
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(accepted_save.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted_save.into_body(), usize::MAX)
        .await
        .unwrap();
    let save_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, save_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let resolved_preview = app
        .clone()
        .oneshot(request(&conflict_file_uri, Some(CONFLICT_TOKEN)))
        .await
        .unwrap();
    assert_eq!(resolved_preview.status(), StatusCode::OK);
    let bytes = to_bytes(resolved_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let resolved_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(resolved_preview["resultContent"], "resolved through API\n");
    let forbidden_general_write = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            "/api/v1/test/write-probe",
            "{}",
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden_general_write.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        std::fs::read_to_string(repository_path.join("shared.txt")).unwrap(),
        "resolved through API\n"
    );
    std::fs::write(repository_path.join("unrelated.txt"), "keep me\n").unwrap();
    let unsafe_abort = app
        .clone()
        .oneshot(recovery_preview(conflict_task["taskId"].as_str().unwrap()))
        .await
        .unwrap();
    let bytes = to_bytes(unsafe_abort.into_body(), usize::MAX)
        .await
        .unwrap();
    let unsafe_abort: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(unsafe_abort["canAbort"], false);
    std::fs::remove_file(repository_path.join("unrelated.txt")).unwrap();
    let cancel = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!(
                "/api/v1/tasks/{}/cancel",
                conflict_task["taskId"].as_str().unwrap()
            ),
            "{}",
        ))
        .await
        .unwrap();
    let bytes = to_bytes(cancel.into_body(), usize::MAX).await.unwrap();
    let unchanged: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(unchanged["status"], "waitingForInput");
    assert_eq!(unchanged["cancelRequested"], false);

    let recovery = app
        .clone()
        .oneshot(recovery_preview(conflict_task["taskId"].as_str().unwrap()))
        .await
        .unwrap();
    let bytes = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["canContinue"], false);
    assert_eq!(recovery["canSkip"], true);
    assert_eq!(recovery["canAbort"], true);

    let resolved_request = serde_json::json!({
        "taskId": conflict_task["taskId"],
        "path": "shared.txt",
        "expectedOperation": "cherryPick",
        "expectedHeadOid": resolved_preview["headOid"],
        "expectedResultRevision": resolved_preview["resultRevision"],
    })
    .to_string();
    let marked_resolved = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/resolved"),
            &resolved_request,
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(marked_resolved.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(marked_resolved.into_body(), usize::MAX)
        .await
        .unwrap();
    let resolve_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        wait_for_task(&app, resolve_task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let recovery = app
        .clone()
        .oneshot(recovery_preview(conflict_task["taskId"].as_str().unwrap()))
        .await
        .unwrap();
    let bytes = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["conflictedPaths"].as_array().unwrap().len(), 0);
    assert_eq!(recovery["canContinue"], true);
    for (action, operation) in [("continue", "cherryPick"), ("abort", "merge")] {
        let forbidden = app
            .clone()
            .oneshot(json_request_with_token(
                Method::POST,
                &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
                &serde_json::json!({
                    "taskId": conflict_task["taskId"],
                    "action": action,
                    "expectedOperation": operation,
                    "expectedHeadOid": recovery["headOid"],
                    "expectedConflictedPaths": recovery["conflictedPaths"],
                })
                .to_string(),
                CONFLICT_TOKEN,
            ))
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    }
    let continued = app
        .clone()
        .oneshot(recover(serde_json::json!({
            "taskId": conflict_task["taskId"],
            "action": "continue",
            "expectedOperation": "cherryPick",
            "expectedHeadOid": recovery["headOid"],
            "expectedConflictedPaths": recovery["conflictedPaths"],
        })))
        .await
        .unwrap();
    assert_eq!(continued.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(continued.into_body(), usize::MAX).await.unwrap();
    let continue_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let continue_task = wait_for_task(&app, continue_task["taskId"].as_str().unwrap()).await;
    assert_eq!(continue_task["status"], "succeeded");
    assert_eq!(
        wait_for_task_status(&app, conflict_task["taskId"].as_str().unwrap(), "succeeded",).await
            ["status"],
        "succeeded"
    );
    assert_eq!(
        std::fs::read_to_string(repository_path.join("shared.txt"))
            .unwrap()
            .trim_end(),
        "resolved through API"
    );

    git(&["checkout", "--quiet", "-b", "abort-source"]);
    std::fs::write(repository_path.join("shared.txt"), "abort source\n").unwrap();
    git(&["add", "shared.txt"]);
    git(&["commit", "--quiet", "-m", "abort source"]);
    let abort_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(repository_path.join("shared.txt"), "abort main\n").unwrap();
    git(&["add", "shared.txt"]);
    git(&["commit", "--quiet", "-m", "abort main"]);
    let abort_head = git(&["rev-parse", "HEAD"]);
    let abort_preview = app
        .clone()
        .oneshot(preview("cherryPick", &abort_oid))
        .await
        .unwrap();
    let bytes = to_bytes(abort_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let abort_preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let accepted = app
        .clone()
        .oneshot(start(
            "cherryPick",
            abort_preview["targetOid"].as_str().unwrap(),
            abort_preview["headOid"].as_str().unwrap(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let abort_workflow: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let _waiting = wait_for_task_status(
        &app,
        abort_workflow["taskId"].as_str().unwrap(),
        "waitingForInput",
    )
    .await;
    let abort_recovery = app
        .clone()
        .oneshot(recovery_preview(abort_workflow["taskId"].as_str().unwrap()))
        .await
        .unwrap();
    let bytes = to_bytes(abort_recovery.into_body(), usize::MAX)
        .await
        .unwrap();
    let abort_recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(abort_recovery["canAbort"], true);
    let aborted = app
        .clone()
        .oneshot(recover(serde_json::json!({
            "taskId": abort_workflow["taskId"],
            "action": "abort",
            "expectedOperation": "cherryPick",
            "expectedHeadOid": abort_recovery["headOid"],
            "expectedConflictedPaths": abort_recovery["conflictedPaths"],
        })))
        .await
        .unwrap();
    assert_eq!(aborted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(aborted.into_body(), usize::MAX).await.unwrap();
    let abort_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let abort_task = wait_for_task(&app, abort_task["taskId"].as_str().unwrap()).await;
    assert_eq!(abort_task["status"], "succeeded");
    assert_eq!(
        wait_for_task_status(
            &app,
            abort_workflow["taskId"].as_str().unwrap(),
            "cancelled",
        )
        .await["status"],
        "cancelled"
    );
    assert_eq!(git(&["rev-parse", "HEAD"]), abort_head);
    assert_eq!(
        std::fs::read_to_string(repository_path.join("shared.txt"))
            .unwrap()
            .trim_end(),
        "abort main"
    );
}

#[tokio::test]
async fn cherry_pick_conflict_can_be_skipped_after_a_fresh_recovery_preview() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("skip-repo");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Workflow Skip Test"]);
    git(&["config", "user.email", "workflow-skip@example.invalid"]);
    std::fs::write(repository_path.join("shared.txt"), "base\n").unwrap();
    git(&["add", "shared.txt"]);
    git(&["commit", "--quiet", "-m", "base"]);
    git(&["checkout", "--quiet", "-b", "topic"]);
    std::fs::write(repository_path.join("shared.txt"), "topic\n").unwrap();
    git(&["commit", "--quiet", "-am", "topic change"]);
    let topic_oid = git(&["rev-parse", "HEAD"]);
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(repository_path.join("shared.txt"), "main\n").unwrap();
    git(&["commit", "--quiet", "-am", "main change"]);
    let main_oid = git(&["rev-parse", "HEAD"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let preview_uri = format!(
            "/api/v1/repositories/{repo_id}/workflows/preflight?action=cherryPick&targetOid={topic_oid}"
        );
    let preview = app
        .clone()
        .oneshot(request(&preview_uri, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let started = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows"),
            &serde_json::json!({
                "action": "cherryPick",
                "targetOid": preview["targetOid"],
                "expectedHeadOid": preview["headOid"],
            })
            .to_string(),
        ))
        .await
        .unwrap();
    let bytes = to_bytes(started.into_body(), usize::MAX).await.unwrap();
    let waiting: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let waiting =
        wait_for_task_status(&app, waiting["taskId"].as_str().unwrap(), "waitingForInput").await;
    let recovery_uri = format!(
        "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={}",
        waiting["taskId"].as_str().unwrap()
    );
    let recovery = app
        .clone()
        .oneshot(request(&recovery_uri, Some(WRITE_TOKEN)))
        .await
        .unwrap();
    let bytes = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(recovery["operation"], "cherryPick");
    assert_eq!(recovery["canSkip"], true);
    assert_eq!(recovery["canAbort"], true);
    let skipped = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "action": "skip",
                "expectedOperation": "cherryPick",
                "expectedHeadOid": recovery["headOid"],
                "expectedConflictedPaths": recovery["conflictedPaths"],
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(skipped.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(skipped.into_body(), usize::MAX).await.unwrap();
    let skip_task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let skip_task = wait_for_task(&app, skip_task["taskId"].as_str().unwrap()).await;
    assert_eq!(skip_task["status"], "succeeded");
    assert_eq!(
        wait_for_task_status(&app, waiting["taskId"].as_str().unwrap(), "succeeded",).await
            ["status"],
        "succeeded"
    );
    assert_eq!(git(&["rev-parse", "HEAD"]), main_oid);
    assert_eq!(
        std::fs::read_to_string(repository_path.join("shared.txt"))
            .unwrap()
            .trim_end(),
        "main"
    );
}

#[tokio::test]
async fn push_api_requires_reviewed_oids_and_updates_the_configured_upstream() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("repo");
    let bare_path = directory.path().join("remote.git");
    let backup_path = directory.path().join("backup.git");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |path: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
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
    };
    git(&repository_path, &["init", "--quiet"]);
    git(&repository_path, &["config", "user.name", "Push API Test"]);
    git(
        &repository_path,
        &["config", "user.email", "push-api@example.invalid"],
    );
    std::fs::write(repository_path.join("seed.txt"), "seed\n").unwrap();
    git(&repository_path, &["add", "seed.txt"]);
    git(&repository_path, &["commit", "--quiet", "-m", "seed"]);
    let bare = std::process::Command::new("git")
        .arg("init")
        .arg("--bare")
        .arg("--quiet")
        .arg(&bare_path)
        .output()
        .unwrap();
    assert!(bare.status.success());
    git(
        &repository_path,
        &["remote", "add", "origin", bare_path.to_str().unwrap()],
    );
    git(
        &repository_path,
        &["push", "--quiet", "-u", "origin", "HEAD"],
    );
    let backup = std::process::Command::new("git")
        .arg("init")
        .arg("--bare")
        .arg("--quiet")
        .arg(&backup_path)
        .output()
        .unwrap();
    assert!(backup.status.success());
    git(
        &repository_path,
        &["remote", "add", "backup", backup_path.to_str().unwrap()],
    );
    git(
        &repository_path,
        &["push", "--quiet", "backup", "HEAD:refs/heads/release"],
    );
    git(&repository_path, &["fetch", "--quiet", "backup"]);
    std::fs::write(repository_path.join("change.txt"), "change\n").unwrap();
    git(&repository_path, &["add", "change.txt"]);
    git(
        &repository_path,
        &["commit", "--quiet", "-m", "reviewed change"],
    );

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();

    let preview = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/push-preflight"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    let body = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["ahead"], 1);
    assert_eq!(preview["behind"], 0);
    assert_eq!(preview["changedPaths"][0], "change.txt");

    git(
        &repository_path,
        &["tag", "-a", "pushed-tag", "-m", "release note"],
    );
    git(&repository_path, &["tag", "local-only-light"]);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/push"),
            &serde_json::json!({
                "expectedLocalOid": preview["localOid"],
                "expectedRemoteOid": preview["expectedRemoteOid"],
                "forceWithLease": false,
                "remoteName": preview["remoteName"],
                "remoteBranch": preview["remoteBranch"],
                "tags": "followTags",
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    assert!(completed["logs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|line| line == "git push origin"));
    assert_eq!(
        std::process::Command::new("git")
            .arg("-C")
            .arg(&bare_path)
            .args(["rev-parse", "HEAD"])
            .output()
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
            .unwrap(),
        preview["localOid"].as_str().unwrap()
    );
    // --follow-tags sends the annotated tag on the pushed commit, not the lightweight one.
    let remote_tags = std::process::Command::new("git")
        .arg("-C")
        .arg(&bare_path)
        .args(["tag", "--list"])
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
        .unwrap();
    assert!(remote_tags.contains("pushed-tag"));
    assert!(!remote_tags.contains("local-only-light"));

    let branches = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/branches"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(branches.status(), StatusCode::OK);
    let body = to_bytes(branches.into_body(), usize::MAX).await.unwrap();
    let branches: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let current = branches["branches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|branch| branch["isCurrent"] == true)
        .unwrap();
    assert_eq!(current["ahead"], 0);
    assert_eq!(current["behind"], 0);

    let preview = app
            .clone()
            .oneshot(request(
                &format!("/api/v1/repositories/{repo_id}/push-preflight?remoteName=backup&remoteBranch=release"),
                Some(WRITE_TOKEN),
            ))
            .await
            .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    let body = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["remoteName"], "backup");
    assert_eq!(preview["remoteBranch"], "release");
    assert_eq!(preview["ahead"], 1);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/push"),
            &serde_json::json!({
                "expectedLocalOid": preview["localOid"],
                "expectedRemoteOid": preview["expectedRemoteOid"],
                "forceWithLease": false,
                "remoteName": "backup",
                "remoteBranch": "release",
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    let backup_head = std::process::Command::new("git")
        .arg("--git-dir")
        .arg(&backup_path)
        .args(["rev-parse", "refs/heads/release"])
        .output()
        .unwrap();
    assert!(backup_head.status.success());
    assert_eq!(
        String::from_utf8_lossy(&backup_head.stdout).trim(),
        preview["localOid"].as_str().unwrap()
    );
}

#[tokio::test]
async fn remote_branch_delete_api_requires_confirmation_and_uses_reviewed_tracking_oid() {
    let directory = tempfile::tempdir().unwrap();
    let repository_path = directory.path().join("repo");
    let bare_path = directory.path().join("remote.git");
    std::fs::create_dir(&repository_path).unwrap();
    let git = |path: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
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
    };
    git(&repository_path, &["init", "--quiet"]);
    git(
        &repository_path,
        &["config", "user.name", "Remote Delete API Test"],
    );
    git(
        &repository_path,
        &["config", "user.email", "remote-delete@example.invalid"],
    );
    std::fs::write(repository_path.join("seed.txt"), "seed\n").unwrap();
    git(&repository_path, &["add", "seed.txt"]);
    git(&repository_path, &["commit", "--quiet", "-m", "seed"]);
    let bare = std::process::Command::new("git")
        .arg("init")
        .arg("--bare")
        .arg("--quiet")
        .arg(&bare_path)
        .output()
        .unwrap();
    assert!(bare.status.success());
    git(
        &repository_path,
        &["remote", "add", "origin", bare_path.to_str().unwrap()],
    );
    git(
        &repository_path,
        &["push", "--quiet", "origin", "HEAD:refs/heads/delete-me"],
    );
    git(&repository_path, &["fetch", "--quiet", "origin"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": repository_path }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let bytes = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repository: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();

    let preview_response = app
            .clone()
            .oneshot(request(
                &format!(
                    "/api/v1/repositories/{repo_id}/branches/remote-delete-preview?remoteName=origin&remoteBranch=delete-me"
                ),
                Some(WRITE_TOKEN),
            ))
            .await
            .unwrap();
    assert_eq!(preview_response.status(), StatusCode::OK);
    let bytes = to_bytes(preview_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(preview["targetRef"], "refs/remotes/origin/delete-me");
    assert_eq!(
        preview["expectedRemoteOid"],
        git(
            &repository_path,
            &["rev-parse", "refs/remotes/origin/delete-me"]
        )
    );
    assert_eq!(preview["canDelete"], true);

    let unconfirmed = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/branches/remote-delete"),
            &serde_json::json!({
                "remoteName": "origin",
                "remoteBranch": "delete-me",
                "expectedRemoteOid": preview["expectedRemoteOid"],
                "previewRevision": preview["previewRevision"],
                "confirmDelete": false,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(unconfirmed.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        git(&bare_path, &["rev-parse", "refs/heads/delete-me"]),
        preview["expectedRemoteOid"]
    );

    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/branches/remote-delete"),
            &serde_json::json!({
                "remoteName": "origin",
                "remoteBranch": "delete-me",
                "expectedRemoteOid": preview["expectedRemoteOid"],
                "previewRevision": preview["previewRevision"],
                "confirmDelete": true,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded", "{completed}");
    assert!(
        std::process::Command::new("git")
            .arg("-C")
            .arg(&bare_path)
            .args(["show-ref", "--verify", "--quiet", "refs/heads/delete-me"])
            .status()
            .unwrap()
            .code()
            .unwrap()
            != 0
    );
    assert!(
        std::process::Command::new("git")
            .arg("-C")
            .arg(&repository_path)
            .args([
                "show-ref",
                "--verify",
                "--quiet",
                "refs/remotes/origin/delete-me"
            ])
            .status()
            .unwrap()
            .code()
            .unwrap()
            != 0
    );
}

#[tokio::test]
async fn repository_path_failures_have_distinct_api_errors() {
    let missing =
        ApiError::from_repository_error(crate::domain::error::RepositoryError::PathNotFound);
    let (status, code) = error_code(missing.into_response()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(code, "REPOSITORY_PATH_NOT_FOUND");

    let permission = ApiError::from_repository_error(
        crate::domain::error::RepositoryError::PathPermissionDenied,
    );
    let (status, code) = error_code(permission.into_response()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(code, "REPOSITORY_ACCESS_DENIED");

    let invalid =
        ApiError::from_repository_error(crate::domain::error::RepositoryError::NotRepository);
    let (status, code) = error_code(invalid.into_response()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(code, "NOT_A_REPOSITORY");
}

#[tokio::test]
async fn read_only_window_cannot_use_write_routes() {
    let response = test_app(None)
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/test/write-probe")
                .header("X-GitCrest-API-Version", API_VERSION)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(code, "AUTH_UNAUTHORIZED");

    let response = test_app(None)
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/test/write-probe")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {READ_ONLY_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(code, "AUTH_FORBIDDEN");

    let response = test_app(None)
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/test/write-probe")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
}

#[test]
fn conflict_window_capability_is_limited_to_conflict_review_and_resolution_routes() {
    let repo = format!("/api/v1/repositories/repo_{}/", "a".repeat(64));
    assert!(conflict_capability_allows(
        &Method::GET,
        &format!("{repo}workflows/recovery-preflight")
    ));
    assert!(conflict_capability_allows(
        &Method::GET,
        &format!("{repo}workflows/conflicts/file")
    ));
    assert!(conflict_capability_allows(
        &Method::PUT,
        &format!("{repo}workflows/conflicts/file")
    ));
    assert!(conflict_capability_allows(
        &Method::POST,
        &format!("{repo}workflows/conflicts/resolved")
    ));
    assert!(conflict_capability_allows(
        &Method::POST,
        &format!("{repo}workflows/conflicts/suggestion")
    ));
    assert!(conflict_capability_allows(
        &Method::GET,
        &format!("{repo}workflows/conflicts/ai-settings")
    ));
    assert!(conflict_capability_allows(
        &Method::POST,
        &format!(
            "/v1/repositories/repo_{}/workflows/conflicts/resolved",
            "a".repeat(64)
        )
    ));
    assert!(!conflict_capability_allows(
        &Method::POST,
        &format!("{repo}commits")
    ));
    assert!(!conflict_capability_allows(
        &Method::GET,
        &format!("{repo}status")
    ));
    assert!(!conflict_capability_allows(
        &Method::POST,
        "/api/v1/tasks/task-1-1/cancel"
    ));
}

#[tokio::test]
async fn event_websocket_requires_authentication_and_protocol_version() {
    let make_upgrade = |token: Option<&str>| {
        let mut builder = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/events")
            .header("X-GitCrest-API-Version", API_VERSION)
            .header(CONNECTION, "upgrade")
            .header(UPGRADE, "websocket")
            .header(SEC_WEBSOCKET_VERSION, "13")
            .header(SEC_WEBSOCKET_KEY, "dGhlIHNhbXBsZSBub25jZQ==")
            .header(SEC_WEBSOCKET_PROTOCOL, "gitcrest.events.v1");
        if let Some(token) = token {
            builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        builder.body(Body::empty()).unwrap()
    };

    let response = test_app(None).oneshot(make_upgrade(None)).await.unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(code, "AUTH_UNAUTHORIZED");

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, test_app(None)).await.unwrap();
    });

    let mut request = format!("ws://{address}/api/v1/events")
        .into_client_request()
        .unwrap();
    request
        .headers_mut()
        .insert("X-GitCrest-API-Version", API_VERSION.parse().unwrap());
    request.headers_mut().insert(
        AUTHORIZATION,
        format!("Bearer {READ_ONLY_TOKEN}").parse().unwrap(),
    );
    request.headers_mut().insert(
        SEC_WEBSOCKET_PROTOCOL,
        "gitcrest.events.v1".parse().unwrap(),
    );
    let (mut socket, response) = connect_async(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    assert_eq!(
        response.headers()[SEC_WEBSOCKET_PROTOCOL],
        "gitcrest.events.v1"
    );

    let message = socket.next().await.unwrap().unwrap();
    let payload: serde_json::Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
    assert_eq!(payload["type"], "connection.resyncRequired");
    assert_eq!(payload["protocolVersion"], 1);
    assert_eq!(payload["eventId"], "1");
    socket.send(ClientMessage::Close(None)).await.unwrap();
    server.abort();
}

#[tokio::test]
async fn conflict_and_stale_precondition_codes_keep_distinct_statuses() {
    let (status, code) =
        error_code(ApiError::state_conflict("merge is in progress").into_response()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "REPOSITORY_STATE_CONFLICT");

    let (status, code) = error_code(ApiError::stale_resource().into_response()).await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED);
    assert_eq!(code, "RESOURCE_VERSION_STALE");
}

#[tokio::test]
async fn incompatible_api_version_is_rejected() {
    let response = test_app(None)
        .oneshot(
            Request::builder()
                .uri("/api/v1/repositories/repo_missing")
                .header("X-GitCrest-API-Version", "2")
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, code) = error_code(response).await;
    assert_eq!(status, StatusCode::NOT_ACCEPTABLE);
    assert_eq!(code, "API_VERSION_UNSUPPORTED");
}

#[tokio::test]
async fn history_api_pages_commits_and_reads_details_and_branch_refs() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("history-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("history.txt"), "first\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "first history entry"]);
    std::fs::write(root.join("history.txt"), "second\n").unwrap();
    git(&["commit", "--quiet", "-am", "second history entry"]);
    git(&["tag", "history-tag"]);
    let current_branch = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["branch", "--show-current"])
        .output()
        .unwrap();
    assert!(current_branch.status.success());
    let current_branch = String::from_utf8_lossy(&current_branch.stdout)
        .trim()
        .to_owned();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repositories")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "path": root }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();

    let first_page = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits?limit=1"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(first_page.status(), StatusCode::OK);
    let body = to_bytes(first_page.into_body(), usize::MAX).await.unwrap();
    let first_page: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(first_page["commits"].as_array().unwrap().len(), 1);
    assert_eq!(first_page["nextOffset"], 1);
    assert_eq!(first_page["commits"][0]["subject"], "second history entry");
    let oid = first_page["commits"][0]["oid"].as_str().unwrap();

    let filtered = app
            .clone()
            .oneshot(request(
                &format!(
                    "/api/v1/repositories/{repo_id}/commits?author=GitCrest%20Test&message=second%20history&branch={current_branch}&path=history.txt&since=2000-01-01&until=2099-12-31"
                ),
                Some(WRITE_TOKEN),
            ))
            .await
            .unwrap();
    assert_eq!(filtered.status(), StatusCode::OK);
    let body = to_bytes(filtered.into_body(), usize::MAX).await.unwrap();
    let filtered: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(filtered["commits"].as_array().unwrap().len(), 1);
    assert_eq!(filtered["commits"][0]["subject"], "second history entry");

    let sha_match = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits?sha={}", &oid[..8]),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(sha_match.status(), StatusCode::OK);
    let body = to_bytes(sha_match.into_body(), usize::MAX).await.unwrap();
    let sha_match: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(sha_match["commits"].as_array().unwrap().len(), 1);
    assert_eq!(sha_match["commits"][0]["oid"], oid);

    let invalid_filter = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits?path=../outside&since=2026-02-31"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let (status, code) = error_code(invalid_filter).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code, "REQUEST_INVALID");

    let second_page = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits?offset=1&limit=1"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(second_page.into_body(), usize::MAX).await.unwrap();
    let second_page: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(second_page["commits"][0]["subject"], "first history entry");
    assert!(second_page["nextOffset"].is_null());
    let root_oid = second_page["commits"][0]["oid"].as_str().unwrap();

    let blame = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/blame?path=history.txt"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(blame.status(), StatusCode::OK);
    let body = to_bytes(blame.into_body(), usize::MAX).await.unwrap();
    let blame: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(blame["revision"], serde_json::Value::Null);
    assert_eq!(blame["lines"][0]["lineNumber"], 1);
    assert_eq!(blame["lines"][0]["text"], "second");
    assert_eq!(blame["lines"][0]["commitOid"], oid);

    let historical_blame = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/blame?path=history.txt&revision={root_oid}"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(historical_blame.status(), StatusCode::OK);
    let body = to_bytes(historical_blame.into_body(), usize::MAX)
        .await
        .unwrap();
    let historical_blame: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(historical_blame["revision"], root_oid);
    assert_eq!(historical_blame["lines"][0]["text"], "first");
    assert_eq!(historical_blame["lines"][0]["commitOid"], root_oid);

    let detail = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/{oid}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(detail.status(), StatusCode::OK);
    let body = to_bytes(detail.into_body(), usize::MAX).await.unwrap();
    let detail: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(detail["message"], "second history entry");
    assert_eq!(detail["stats"]["filesChanged"], 1);
    assert_eq!(detail["stats"]["insertions"], 1);

    let commit_diff = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/{oid}/diff?path=history.txt"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(commit_diff.status(), StatusCode::OK);
    let body = to_bytes(commit_diff.into_body(), usize::MAX).await.unwrap();
    let commit_diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(commit_diff["scope"], "commit");
    assert_eq!(commit_diff["path"], "history.txt");
    assert!(commit_diff["hunks"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["oldText"] == "first" && row["newText"] == "second"));
    let root_diff = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/{root_oid}/diff?path=history.txt"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(root_diff.status(), StatusCode::OK);
    let body = to_bytes(root_diff.into_body(), usize::MAX).await.unwrap();
    let root_diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(root_diff["scope"], "commit");
    assert!(root_diff["hunks"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["oldText"].is_null() && row["newText"] == "first"));

    let tag_request = || {
        Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/commits/{oid}/tags"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "history-v1", "message": "Tagged from commit details" }).to_string(),
                ))
                .unwrap()
    };
    let created_tag = app.clone().oneshot(tag_request()).await.unwrap();
    assert_eq!(created_tag.status(), StatusCode::CREATED);
    let body = to_bytes(created_tag.into_body(), usize::MAX).await.unwrap();
    let created_tag: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(created_tag["name"], "history-v1");
    assert_eq!(created_tag["oid"], oid);
    let duplicate_tag = app.clone().oneshot(tag_request()).await.unwrap();
    let (status, code) = error_code(duplicate_tag).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "TAG_ALREADY_EXISTS");

    let refs = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/refs"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(refs.status(), StatusCode::OK);
    let body = to_bytes(refs.into_body(), usize::MAX).await.unwrap();
    let refs: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(refs["refs"].as_array().unwrap().len(), 1);
    assert_eq!(refs["refs"][0]["kind"], "local");
    assert!(refs["refs"]
        .as_array()
        .unwrap()
        .iter()
        .all(|reference| !reference["fullName"]
            .as_str()
            .unwrap()
            .starts_with("refs/tags/")));

    let branches = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/branches"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(branches.status(), StatusCode::OK);
    let body = to_bytes(branches.into_body(), usize::MAX).await.unwrap();
    let branches: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(branches["current"], current_branch);
    assert!(branches["branches"]
        .as_array()
        .unwrap()
        .iter()
        .any(|branch| branch["isCurrent"] == true && branch["name"] == current_branch));
    let remotes = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/remotes"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(remotes.status(), StatusCode::OK);
    let body = to_bytes(remotes.into_body(), usize::MAX).await.unwrap();
    let remotes: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(remotes["repoId"], repo_id);
    assert_eq!(remotes["defaultRemote"], serde_json::Value::Null);
    assert_eq!(remotes["remotes"].as_array().unwrap().len(), 0);

    let creation = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/api" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(creation.status(), StatusCode::ACCEPTED);
    let body = to_bytes(creation.into_body(), usize::MAX).await.unwrap();
    let creation: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, creation["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    let branches_after_create = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/branches"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(branches_after_create.into_body(), usize::MAX)
        .await
        .unwrap();
    let branches_after_create: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(branches_after_create["branches"]
        .as_array()
        .unwrap()
        .iter()
        .any(|branch| branch["name"] == "feature/api" && branch["kind"] == "local"));
    for (start_point, expected) in [
        ("not-hex!", StatusCode::BAD_REQUEST),
        ("deadbeefdeadbeef", StatusCode::NOT_FOUND),
        (oid, StatusCode::ACCEPTED),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/branches"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "name": "feature/at-commit", "startPoint": start_point })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected);
        if expected == StatusCode::ACCEPTED {
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
            let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
            assert_eq!(completed["status"], "succeeded");
        }
    }
    let worktree_parent = tempfile::tempdir().unwrap();
    std::fs::write(worktree_parent.path().join("a-file.txt"), "x").unwrap();
    std::fs::create_dir(worktree_parent.path().join("busy")).unwrap();
    std::fs::write(worktree_parent.path().join("busy").join("inside.txt"), "x").unwrap();
    std::fs::create_dir(worktree_parent.path().join("empty")).unwrap();
    let encode = |value: &str| {
        value
            .bytes()
            .map(|byte| {
                if byte.is_ascii_alphanumeric() {
                    (byte as char).to_string()
                } else {
                    format!("%{byte:02X}")
                }
            })
            .collect::<String>()
    };
    for (folder, expected) in [
        ("relative/dir".to_string(), "notAbsolute"),
        (
            worktree_parent
                .path()
                .join("a-file.txt")
                .display()
                .to_string(),
            "isFile",
        ),
        (
            worktree_parent.path().join("busy").display().to_string(),
            "notEmpty",
        ),
        (
            worktree_parent.path().join("empty").display().to_string(),
            "ok",
        ),
        (
            worktree_parent
                .path()
                .join("does-not-exist-yet")
                .display()
                .to_string(),
            "ok",
        ),
    ] {
        let response = app
            .clone()
            .oneshot(request(
                &format!(
                    "/api/v1/repositories/{repo_id}/worktrees/folder-check?path={}",
                    encode(&folder)
                ),
                Some(READ_ONLY_TOKEN),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "folder {folder}");
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let check: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(check["status"], expected, "folder {folder}");
    }
    let worktree_dir = worktree_parent.path().join("feature-wt");
    let relative_worktree = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/wt-bad", "worktreePath": "relative/dir" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(relative_worktree.status(), StatusCode::BAD_REQUEST);
    let worktree_creation = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/wt", "worktreePath": worktree_dir })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(worktree_creation.status(), StatusCode::ACCEPTED);
    let body = to_bytes(worktree_creation.into_body(), usize::MAX)
        .await
        .unwrap();
    let worktree_creation: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, worktree_creation["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    assert!(worktree_dir.join(".git").exists());
    assert!(
        completed["resultRepoId"].as_str().is_some(),
        "a created worktree is registered so the app can open it"
    );
    let listing = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/worktrees"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(listing.status(), StatusCode::OK);
    let body = to_bytes(listing.into_body(), usize::MAX).await.unwrap();
    let listing: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let worktrees = listing["worktrees"].as_array().unwrap();
    assert_eq!(worktrees.len(), 2);
    assert_eq!(worktrees[0]["isMain"], true);
    assert_eq!(worktrees[0]["isCurrent"], true);
    assert_eq!(worktrees[1]["branch"], "feature/wt");
    for (path, expected) in [
        (
            worktrees[0]["path"].as_str().unwrap().to_string(),
            StatusCode::BAD_REQUEST,
        ),
        (
            worktree_parent
                .path()
                .join("not-a-worktree")
                .display()
                .to_string(),
            StatusCode::BAD_REQUEST,
        ),
        (
            worktrees[1]["path"].as_str().unwrap().to_string(),
            StatusCode::ACCEPTED,
        ),
    ] {
        let removal = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/worktrees/remove"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "path": path }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(removal.status(), expected);
        if expected == StatusCode::ACCEPTED {
            let body = to_bytes(removal.into_body(), usize::MAX).await.unwrap();
            let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
            let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
            assert_eq!(completed["status"], "succeeded");
        }
    }
    assert!(!worktree_dir.exists());
    // The branch survived the removal, so it can be checked out again into a fresh worktree.
    let reused_dir = worktree_parent.path().join("reused");
    for (branch, folder, expected) in [
        (
            "feature/wt",
            reused_dir.display().to_string(),
            StatusCode::ACCEPTED,
        ),
        (
            "feature/wt",
            worktree_parent.path().join("again").display().to_string(),
            StatusCode::CONFLICT,
        ),
        (
            current_branch.as_str(),
            worktree_parent
                .path()
                .join("main-copy")
                .display()
                .to_string(),
            StatusCode::CONFLICT,
        ),
        (
            "no/such-branch",
            worktree_parent.path().join("missing").display().to_string(),
            StatusCode::NOT_FOUND,
        ),
        (
            "feature/api-x",
            "relative/dir".to_string(),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let response = app
            .clone()
            .oneshot(json_request_with_token(
                Method::POST,
                &format!("/api/v1/repositories/{repo_id}/worktrees/add"),
                &serde_json::json!({ "branch": branch, "path": folder }).to_string(),
                WRITE_TOKEN,
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), expected, "branch {branch}");
        if expected == StatusCode::ACCEPTED {
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
            let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
            assert_eq!(completed["status"], "succeeded");
            assert!(reused_dir.join(".git").exists());
        }
    }
    let with_worktree = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/branches"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(with_worktree.into_body(), usize::MAX)
        .await
        .unwrap();
    let with_worktree: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let branches = with_worktree["branches"].as_array().unwrap();
    let checked_out_elsewhere = branches
        .iter()
        .find(|branch| branch["name"] == "feature/wt")
        .unwrap();
    assert!(checked_out_elsewhere["worktreePath"]
        .as_str()
        .is_some_and(|path| path.ends_with("reused")));
    assert!(
        branches
            .iter()
            .filter(|branch| branch["isCurrent"] == true)
            .all(|branch| branch.get("worktreePath").is_none()),
        "the current branch never reports another worktree"
    );
    // A worktree folder deleted outside Git is reported as prunable and can be cleaned up.
    std::fs::remove_dir_all(&reused_dir).unwrap();
    let worktree_count = |value: serde_json::Value| value["worktrees"].as_array().unwrap().len();
    let stale = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/worktrees"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(stale.into_body(), usize::MAX).await.unwrap();
    let stale: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(stale["worktrees"]
        .as_array()
        .unwrap()
        .iter()
        .any(|entry| entry["prunable"] == true));
    assert_eq!(worktree_count(stale), 2);
    let prune = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/worktrees/prune"),
            "{}",
            WRITE_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(prune.status(), StatusCode::ACCEPTED);
    let body = to_bytes(prune.into_body(), usize::MAX).await.unwrap();
    let prune: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, prune["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    let cleaned = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/worktrees"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(cleaned.into_body(), usize::MAX).await.unwrap();
    let cleaned: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(worktree_count(cleaned), 1);

    // Removing a worktree can delete its branch too; an unmerged branch needs explicit consent,
    // and without it nothing is removed.
    let gone_dir = worktree_parent.path().join("gone");
    let creation = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/branches"),
            &serde_json::json!({ "name": "feature/gone", "worktreePath": gone_dir }).to_string(),
            WRITE_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(creation.status(), StatusCode::ACCEPTED);
    let body = to_bytes(creation.into_body(), usize::MAX).await.unwrap();
    let creation: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, creation["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    git_output(
        &gone_dir,
        &[
            "-c",
            "user.name=GitCrest Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "work only on feature/gone",
        ],
    );
    let gone_path = gone_dir.display().to_string();
    let refused = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/worktrees/remove"),
            &serde_json::json!({ "path": gone_path, "deleteBranch": true }).to_string(),
            WRITE_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(refused.status(), StatusCode::CONFLICT);
    assert!(gone_dir.join(".git").exists());
    let removal = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/worktrees/remove"),
            &serde_json::json!({ "path": gone_path, "deleteBranch": true, "allowUnmerged": true })
                .to_string(),
            WRITE_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(removal.status(), StatusCode::ACCEPTED);
    let body = to_bytes(removal.into_body(), usize::MAX).await.unwrap();
    let removal: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, removal["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    assert!(!gone_dir.exists());
    assert_eq!(
        git_output(&root, &["branch", "--list", "feature/gone"]).trim(),
        ""
    );

    // Ignored local files can be listed and copied into a new worktree, but only when named.
    std::fs::write(root.join(".git").join("info").join("exclude"), "*.local\n").unwrap();
    std::fs::write(root.join("app.local"), "SECRET=1\n").unwrap();
    std::fs::create_dir(root.join("cache.local")).unwrap();
    std::fs::write(root.join("cache.local").join("big.bin"), "x").unwrap();
    let listing = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/worktrees/local-files"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(listing.status(), StatusCode::OK);
    let body = to_bytes(listing.into_body(), usize::MAX).await.unwrap();
    let listing: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let listed: Vec<&str> = listing["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| file["path"].as_str().unwrap())
        .collect();
    assert_eq!(listed, ["app.local"]);
    assert_eq!(
        listing["omittedCount"], 1,
        "the ignored folder is not offered"
    );

    let copy_dir = worktree_parent.path().join("with-copy");
    let create_with = |copy_files: serde_json::Value, folder: Option<&std::path::Path>| {
        let mut body = serde_json::json!({ "name": "feature/copy", "copyFiles": copy_files });
        if let Some(folder) = folder {
            body["worktreePath"] = serde_json::json!(folder);
        }
        json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/branches"),
            &body.to_string(),
            WRITE_TOKEN,
        )
    };
    for (copy_files, folder, expected) in [
        (
            serde_json::json!(["history.txt"]),
            Some(copy_dir.as_path()),
            StatusCode::BAD_REQUEST,
        ),
        (
            serde_json::json!(["../outside.local"]),
            Some(copy_dir.as_path()),
            StatusCode::BAD_REQUEST,
        ),
        (
            serde_json::json!(["cache.local/big.bin"]),
            Some(copy_dir.as_path()),
            StatusCode::BAD_REQUEST,
        ),
        (
            serde_json::json!(["app.local"]),
            None,
            StatusCode::BAD_REQUEST,
        ),
        (
            serde_json::json!(["app.local"]),
            Some(copy_dir.as_path()),
            StatusCode::ACCEPTED,
        ),
    ] {
        let response = app
            .clone()
            .oneshot(create_with(copy_files.clone(), folder))
            .await
            .unwrap();
        assert_eq!(response.status(), expected, "copyFiles {copy_files}");
        if expected == StatusCode::ACCEPTED {
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
            let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
            assert_eq!(completed["status"], "succeeded");
        }
    }
    assert_eq!(
        std::fs::read_to_string(copy_dir.join("app.local")).unwrap(),
        "SECRET=1\n"
    );
    assert!(!copy_dir.join("cache.local").exists());
    for (uri, body, expected) in [
        (
            "",
            r#"{ "name": "feature/co", "checkout": true }"#,
            "feature/co",
        ),
        ("/switch", r#"{ "name": "__ORIG__" }"#, "__ORIG__"),
    ] {
        let body = body.replace("__ORIG__", &current_branch);
        let expected = expected.replace("__ORIG__", &current_branch);
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/branches{uri}"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
        assert_eq!(completed["status"], "succeeded");
        let current = app
            .clone()
            .oneshot(request(
                &format!("/api/v1/repositories/{repo_id}/branches"),
                Some(READ_ONLY_TOKEN),
            ))
            .await
            .unwrap();
        let body = to_bytes(current.into_body(), usize::MAX).await.unwrap();
        let current: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(current["current"], expected);
    }
    let favorite = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PUT)
                .uri(format!("/api/v1/repositories/{repo_id}/branches/favorite"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "fullName": "refs/heads/feature/api", "favorite": true })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(favorite.status(), StatusCode::OK);
    let body = to_bytes(favorite.into_body(), usize::MAX).await.unwrap();
    let favorite: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(favorite["branches"]
        .as_array()
        .unwrap()
        .iter()
        .any(
            |branch| branch["fullName"] == "refs/heads/feature/api" && branch["isFavorite"] == true
        ));
    let rename = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches/rename"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/api", "newName": "feature/renamed" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rename.status(), StatusCode::ACCEPTED);
    let body = to_bytes(rename.into_body(), usize::MAX).await.unwrap();
    let rename: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, rename["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );

    let clean_preview = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v1/repositories/{repo_id}/branches/delete-preview"
                ))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/renamed" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(clean_preview.status(), StatusCode::OK);
    let body = to_bytes(clean_preview.into_body(), usize::MAX)
        .await
        .unwrap();
    let clean_preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(clean_preview["unmergedCommitCount"], 0);
    assert_eq!(clean_preview["requiresConfirmation"], false);
    let renamed_favorites = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/branches"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(renamed_favorites.into_body(), usize::MAX)
        .await
        .unwrap();
    let renamed_favorites: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(renamed_favorites["branches"]
        .as_array()
        .unwrap()
        .iter()
        .any(|branch| branch["fullName"] == "refs/heads/feature/renamed"
            && branch["isFavorite"] == true));

    git(&["checkout", "--quiet", "feature/renamed"]);
    std::fs::write(root.join("unmerged.txt"), "branch-only\n").unwrap();
    git(&["add", "unmerged.txt"]);
    git(&["commit", "--quiet", "-m", "unmerged branch commit"]);
    git(&["checkout", "--quiet", &current_branch]);
    std::fs::write(root.join("unmerged.txt"), "local untracked collision\n").unwrap();
    let switch_preflight = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/branches/switch-preflight?name=feature%2Frenamed"
            ),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(switch_preflight.status(), StatusCode::OK);
    let body = to_bytes(switch_preflight.into_body(), usize::MAX)
        .await
        .unwrap();
    let switch_preflight: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(switch_preflight["isClean"], false);
    assert_eq!(switch_preflight["dirtyFiles"][0], "unmerged.txt");
    assert_eq!(
        switch_preflight["potentiallyOverwrittenPaths"][0],
        "unmerged.txt"
    );
    let dirty_switch = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches/switch"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/renamed" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, code) = error_code(dirty_switch).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "BRANCH_WORKTREE_DIRTY");
    std::fs::remove_file(root.join("unmerged.txt")).unwrap();
    std::fs::write(
        root.join("keep-local.txt"),
        "preserve this untracked file\n",
    )
    .unwrap();
    let non_overlapping_preflight = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/branches/switch-preflight?name=feature%2Frenamed"
            ),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(non_overlapping_preflight.into_body(), usize::MAX)
        .await
        .unwrap();
    let non_overlapping_preflight: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(non_overlapping_preflight["isClean"], false);
    assert_eq!(
        non_overlapping_preflight["potentiallyOverwrittenPaths"],
        serde_json::json!([])
    );
    let preserved_switch = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches/switch"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/renamed" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(preserved_switch.status(), StatusCode::ACCEPTED);
    let body = to_bytes(preserved_switch.into_body(), usize::MAX)
        .await
        .unwrap();
    let preserved_switch: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, preserved_switch["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("keep-local.txt")).unwrap(),
        "preserve this untracked file\n"
    );
    git(&["checkout", "--quiet", &current_branch]);
    std::fs::remove_file(root.join("keep-local.txt")).unwrap();
    let preview = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!(
                    "/api/v1/repositories/{repo_id}/branches/delete-preview"
                ))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/renamed" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    let body = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["unmergedCommitCount"], 1);
    assert_eq!(preview["requiresConfirmation"], true);
    let denied_delete = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches/delete"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/renamed", "allowUnmerged": false })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        denied_delete.status(),
        StatusCode::CONFLICT,
        "unexpected denied-delete response"
    );
    let (status, code) = error_code(denied_delete).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "BRANCH_UNMERGED");
    let delete = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches/delete"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/renamed", "allowUnmerged": true })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(delete.status(), StatusCode::ACCEPTED);
    let body = to_bytes(delete.into_body(), usize::MAX).await.unwrap();
    let delete: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, delete["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let after_delete = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/branches"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(after_delete.into_body(), usize::MAX)
        .await
        .unwrap();
    let after_delete: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(!after_delete["branches"]
        .as_array()
        .unwrap()
        .iter()
        .any(|branch| branch["fullName"] == "refs/heads/feature/renamed"));

    let switch_branch = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/switch" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let body = to_bytes(switch_branch.into_body(), usize::MAX)
        .await
        .unwrap();
    let switch_branch: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, switch_branch["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let clean_preflight = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/branches/switch-preflight?name=feature%2Fswitch"
            ),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(clean_preflight.status(), StatusCode::OK);
    let body = to_bytes(clean_preflight.into_body(), usize::MAX)
        .await
        .unwrap();
    let clean_preflight: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(clean_preflight["isClean"], true);
    let switch = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches/switch"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": "feature/switch" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(switch.status(), StatusCode::ACCEPTED);
    let body = to_bytes(switch.into_body(), usize::MAX).await.unwrap();
    let switch: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, switch["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    let switched_repository = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(switched_repository.into_body(), usize::MAX)
        .await
        .unwrap();
    let switched_repository: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(switched_repository["branch"], "feature/switch");

    let duplicate = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/branches"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "name": current_branch }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, code) = error_code(duplicate).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "BRANCH_ALREADY_EXISTS");

    let invalid_page = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits?limit=101"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let (status, code) = error_code(invalid_page).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code, "REQUEST_INVALID");
    let invalid_oid = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/not-a-sha"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let (status, code) = error_code(invalid_oid).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code, "REQUEST_INVALID");

    let missing = app
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/{}", "0".repeat(40)),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let (status, code) = error_code(missing).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(code, "HISTORY_COMMIT_NOT_FOUND");
}

#[tokio::test]
async fn commit_api_creates_commit_refreshes_head_and_keeps_message_out_of_logs() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("commit-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(
        root.join("staged.txt"),
        "first staged line\nsecond staged line\n",
    )
    .unwrap();
    git(&["add", "staged.txt"]);
    let hooks = directory.path().join("hooks");
    std::fs::create_dir(&hooks).unwrap();
    let pre_commit = hooks.join("pre-commit");
    std::fs::write(&pre_commit, "#!/bin/sh\necho 'hook denied'\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&pre_commit, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    git(&["config", "core.hooksPath", hooks.to_str().unwrap()]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repositories")
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "path": root }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut hook = crate::domain::pipeline::tests::rule();
    hook.trigger = crate::domain::pipeline::PipelineTrigger::AfterCommit {
        branch_pattern: "**".into(),
    };
    hook.targets.clear();
    hook.commands = vec![crate::domain::pipeline::HookCommand {
        program: "not-executed-without-confirmation".into(),
        args: vec![],
        timeout_seconds: 30,
    }];
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PUT)
                .uri(format!("/api/v1/repositories/{repo_id}/pipelines/rules"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({"rules": [hook]}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let index_diff_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=staged.txt&scope=index"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(index_diff_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let initial_diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let initial_selection = serde_json::json!([{
        "path": "staged.txt",
        "revision": initial_diff["revision"],
        "selections": [{ "hunkIndex": 0, "rowIndex": 0 }]
    }]);
    let message = "commit message private body";
    let failed = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/commits"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "message": message, "selections": initial_selection.clone() }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
    let body = to_bytes(failed.into_body(), usize::MAX).await.unwrap();
    let failed_task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let failed_task = wait_for_task(&app, failed_task["taskId"].as_str().unwrap()).await;
    assert_eq!(failed_task["status"], "failed");
    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/pipelines/runs"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let runs: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(runs["runs"].as_array().unwrap().len(), 0);
    assert!(failed_task["logs"].to_string().contains("hook denied"));
    assert!(!failed_task["logs"].to_string().contains(message));
    let staged = features::status::read("repo_test".into(), &root)
        .await
        .unwrap();
    assert!(staged.files.iter().any(|file| file.path == "staged.txt"
        && file
            .categories
            .contains(&crate::domain::status::ChangeCategory::Staged)));
    std::fs::remove_file(pre_commit).unwrap();
    git(&["config", "user.signingkey", "fixture-signing-key"]);
    git(&[
        "config",
        "gpg.program",
        "gitcrest-intentionally-missing-gpg",
    ]);
    let signing_failure = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/commits"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "message": message, "sign": true, "selections": initial_selection }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
    let body = to_bytes(signing_failure.into_body(), usize::MAX)
        .await
        .unwrap();
    let signing_task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let signing_task = wait_for_task(&app, signing_task["taskId"].as_str().unwrap()).await;
    assert_eq!(signing_task["status"], "failed");
    assert!(signing_task["logs"]
        .to_string()
        .to_lowercase()
        .contains("sign"));
    assert!(!std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["rev-parse", "--verify", "HEAD"])
        .output()
        .unwrap()
        .status
        .success());
    let staged = features::status::read("repo_test".into(), &root)
        .await
        .unwrap();
    assert!(staged.files.iter().any(|file| {
        file.path == "staged.txt"
            && file
                .categories
                .contains(&crate::domain::status::ChangeCategory::Staged)
    }));
    git(&["config", "--unset", "gpg.program"]);
    git(&["config", "--unset", "user.signingkey"]);
    let staged_diff = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=staged.txt&scope=index"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(staged_diff.into_body(), usize::MAX).await.unwrap();
    let staged_diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let accepted = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/commits"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({
                        "message": message,
                        "selections": [{ "path": "staged.txt", "revision": staged_diff["revision"], "selections": [{ "hunkIndex": 0, "rowIndex": 0 }] }]
                    }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(accepted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let completed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(completed["status"], "succeeded");
    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/pipelines/runs"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let runs: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(runs["runs"].as_array().unwrap().len(), 1);
    assert_eq!(runs["runs"][0]["status"], "pendingConfirmation");
    assert_eq!(
        runs["runs"][0]["sourceOid"],
        git_output(&root, &["rev-parse", "HEAD"]).trim()
    );
    assert!(!completed["logs"].to_string().contains(message));
    assert_eq!(
        git_output(&root, &["log", "-1", "--format=%B"]).trim(),
        message
    );

    let repository_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(repository_response.into_body(), usize::MAX)
        .await
        .unwrap();
    assert!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()["head"]
            .as_str()
            .is_some()
    );
    let status_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/status"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(status_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let staged_after_partial: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(staged_after_partial["files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|file| {
            file["path"] == "staged.txt" && file["categories"] == serde_json::json!(["staged"])
        }));
    assert_eq!(
        git_output(&root, &["show", "HEAD:staged.txt"]),
        "first staged line\n"
    );
    let remaining = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/commits"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "message": "commit remaining staged line" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let body = to_bytes(remaining.into_body(), usize::MAX).await.unwrap();
    let remaining_task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let remaining_task = wait_for_task(&app, remaining_task["taskId"].as_str().unwrap()).await;
    assert_eq!(remaining_task["status"], "succeeded");
    assert_eq!(
        git_output(&root, &["show", "HEAD:staged.txt"]),
        "first staged line\nsecond staged line\n"
    );
    let status_response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/status"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(status_response.into_body(), usize::MAX)
        .await
        .unwrap();
    assert!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()["files"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    std::fs::write(root.join("amended.txt"), "amended tree\n").unwrap();
    git(&["add", "amended.txt"]);
    let head_before_cancel = git_output(&root, &["rev-parse", "HEAD"]);
    let slow_hook = hooks.join("pre-commit");
    std::fs::write(&slow_hook, "#!/bin/sh\necho 'hook waiting'\nsleep 30\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&slow_hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let amend_diff = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/diff?path=amended.txt&scope=index"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(amend_diff.into_body(), usize::MAX).await.unwrap();
    let amend_diff: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let cancelled = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/commits"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({
                        "message": "cancel selected commit",
                        "selections": [{ "path": "amended.txt", "revision": amend_diff["revision"], "selections": [{ "hunkIndex": 0 }] }]
                    }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
    let body = to_bytes(cancelled.into_body(), usize::MAX).await.unwrap();
    let cancelled_task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let cancelled_task_id = cancelled_task["taskId"].as_str().unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let response = app
                .clone()
                .oneshot(request("/api/v1/tasks", Some(WRITE_TOKEN)))
                .await
                .unwrap();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let tasks: serde_json::Value = serde_json::from_slice(&body).unwrap();
            if tasks
                .as_array()
                .unwrap()
                .iter()
                .any(|task| task["taskId"] == cancelled_task_id && task["status"] == "running")
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let cancel_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/tasks/{cancelled_task_id}/cancel"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cancel_response.status(), StatusCode::OK);
    let cancelled_result = wait_for_task(&app, cancelled_task_id).await;
    assert_eq!(cancelled_result["status"], "cancelled");
    assert_eq!(
        git_output(&root, &["rev-parse", "HEAD"]),
        head_before_cancel
    );
    let temporary_prefix = format!("gitcrest-commit-index-{}-", std::process::id());
    assert!(!std::fs::read_dir(std::env::temp_dir())
        .unwrap()
        .flatten()
        .any(|entry| entry
            .file_name()
            .to_string_lossy()
            .starts_with(&temporary_prefix)));
    let staged_after_cancel = features::status::read("repo_test".into(), &root)
        .await
        .unwrap();
    assert!(staged_after_cancel
        .files
        .iter()
        .any(|file| file.path == "amended.txt"
            && file
                .categories
                .contains(&crate::domain::status::ChangeCategory::Staged)));
    std::fs::remove_file(slow_hook).unwrap();
    let amended = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/repositories/{repo_id}/commits"))
                    .header("X-GitCrest-API-Version", API_VERSION)
                    .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "message": "amended message", "amend": true, "signOff": true }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
    assert_eq!(amended.status(), StatusCode::ACCEPTED);
    let body = to_bytes(amended.into_body(), usize::MAX).await.unwrap();
    let amended_task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let amended_task = wait_for_task(&app, amended_task["taskId"].as_str().unwrap()).await;
    assert_eq!(amended_task["status"], "succeeded");
    let amended_message = git_output(&root, &["log", "-1", "--format=%B"]);
    assert!(amended_message.starts_with("amended message"));
    assert!(
        amended_message.contains("Signed-off-by: GitCrest Test <gitcrest-test@example.invalid>")
    );
    let rejected = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/repositories/{repo_id}/commits"))
                .header("X-GitCrest-API-Version", API_VERSION)
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "message": "nothing staged" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, code) = error_code(rejected).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code, "COMMIT_CONFLICT");
}

fn git_output(path: &std::path::Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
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
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[tokio::test]
async fn cors_allows_only_the_configured_renderer_origin() {
    let app = test_app(Some("http://localhost:5174"));
    let response = app
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/events")
                .header("Origin", "http://localhost:5174")
                .header("Access-Control-Request-Method", "GET")
                .header(
                    "Access-Control-Request-Headers",
                    "authorization,x-gitcrest-api-version",
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        response.headers()["Access-Control-Allow-Origin"],
        "http://localhost:5174"
    );

    let response = test_app(Some("http://localhost:5174"))
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/events")
                .header("Origin", "http://localhost:5175")
                .header("Access-Control-Request-Method", "GET")
                .header(
                    "Access-Control-Request-Headers",
                    "authorization,x-gitcrest-api-version",
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_ne!(
        response
            .headers()
            .get("Access-Control-Allow-Origin")
            .and_then(|v| v.to_str().ok()),
        Some("http://localhost:5175")
    );
}

#[tokio::test]
async fn cors_exposes_the_api_version_header_to_the_renderer() {
    let response = test_app(Some("http://localhost:5174"))
        .oneshot(
            Request::builder()
                .uri("/api/version")
                .header("Origin", "http://localhost:5174")
                .header(AUTHORIZATION, format!("Bearer {WRITE_TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let exposed = response.headers()["Access-Control-Expose-Headers"]
        .to_str()
        .unwrap()
        .to_ascii_lowercase();
    assert!(exposed.contains("x-gitcrest-api-version"));
}

#[tokio::test]
async fn commit_checkout_carries_unrelated_edits_detaches_head_and_rejects_bad_targets() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("checkout-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    std::fs::write(root.join("carry.txt"), "base\n").unwrap();
    git(&["add", "a.txt", "carry.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);
    let first = git(&["rev-parse", "HEAD"]);
    std::fs::write(root.join("a.txt"), "two\n").unwrap();
    git(&["commit", "--quiet", "-am", "second"]);
    let second = git(&["rev-parse", "HEAD"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let preflight_uri = |oid: &str| {
        format!("/api/v1/repositories/{repo_id}/branches/switch-preflight?name={oid}&commit=true")
    };
    let switch_uri = format!("/api/v1/repositories/{repo_id}/branches/switch");

    let unauthorized = app
        .clone()
        .oneshot(request(&preflight_uri(&first), None))
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
    let forbidden = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &switch_uri,
            &serde_json::json!({ "name": first, "commit": true }).to_string(),
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);

    let invalid = app
        .clone()
        .oneshot(request(&preflight_uri("not-a-sha"), Some(READ_ONLY_TOKEN)))
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
    let missing = app
        .clone()
        .oneshot(request(
            &preflight_uri(&"0".repeat(40)),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    let current = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &switch_uri,
            &serde_json::json!({ "name": second, "commit": true }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(current.status(), StatusCode::CONFLICT);

    std::fs::write(root.join("carry.txt"), "staged\n").unwrap();
    git(&["add", "carry.txt"]);
    std::fs::write(root.join("carry.txt"), "working\n").unwrap();
    std::fs::write(root.join("untracked.bin"), [0, 1, 2]).unwrap();

    let preflight = app
        .clone()
        .oneshot(request(&preflight_uri(&first), Some(READ_ONLY_TOKEN)))
        .await
        .unwrap();
    assert_eq!(preflight.status(), StatusCode::OK);
    let body = to_bytes(preflight.into_body(), usize::MAX).await.unwrap();
    let preflight: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preflight["detached"], true);
    assert_eq!(preflight["isClean"], false);
    assert_eq!(
        preflight["potentiallyOverwrittenPaths"],
        serde_json::json!([])
    );

    let switch = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &switch_uri,
            &serde_json::json!({ "name": first, "commit": true }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(switch.status(), StatusCode::ACCEPTED);
    let body = to_bytes(switch.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(git(&["rev-parse", "HEAD"]), first);
    assert_eq!(git(&["branch", "--show-current"]), "");
    assert_eq!(git(&["show", ":carry.txt"]), "staged");
    assert_eq!(
        std::fs::read_to_string(root.join("carry.txt")).unwrap(),
        "working\n"
    );
    assert_eq!(
        std::fs::read(root.join("untracked.bin")).unwrap(),
        [0, 1, 2]
    );
}

#[tokio::test]
async fn identity_api_reads_writes_and_clears_a_repository_identity() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("identity-repo");
    std::fs::create_dir(&root).unwrap();
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["init", "--quiet"])
        .output()
        .unwrap();
    assert!(output.status.success());

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let uri = format!("/api/v1/repositories/{repo_id}/identity");

    let unauthorized = app.clone().oneshot(request(&uri, None)).await.unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
    let forbidden = app
        .clone()
        .oneshot(json_request_with_token(
            Method::PUT,
            &uri,
            &serde_json::json!({ "name": "Ada", "email": "ada@example.test" }).to_string(),
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    let missing = app
        .clone()
        .oneshot(request(
            "/api/v1/repositories/repo_missing/identity",
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    for invalid in [
        serde_json::json!({ "name": "", "email": "ada@example.test" }),
        serde_json::json!({ "name": "Ada", "email": "not-an-email" }),
        serde_json::json!({ "name": "Ada\nEvil", "email": "ada@example.test" }),
    ] {
        let response = app
            .clone()
            .oneshot(json_request(Method::PUT, &uri, &invalid.to_string()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    let invalid_global = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            "/api/v1/identity",
            &serde_json::json!({ "name": "Ada", "email": "bad" }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(invalid_global.status(), StatusCode::BAD_REQUEST);

    let written = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &uri,
            &serde_json::json!({ "name": "Ada Local", "email": "ada.local@example.test" })
                .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(written.status(), StatusCode::OK);
    let body = to_bytes(written.into_body(), usize::MAX).await.unwrap();
    let written: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(written["name"], "Ada Local");
    assert_eq!(written["email"], "ada.local@example.test");
    assert_eq!(written["nameScope"], "local");
    assert_eq!(written["resolved"], true);

    let cleared = app
        .clone()
        .oneshot(json_request(Method::DELETE, &uri, ""))
        .await
        .unwrap();
    assert_eq!(cleared.status(), StatusCode::OK);
    let body = to_bytes(cleared.into_body(), usize::MAX).await.unwrap();
    let cleared: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_ne!(cleared["nameScope"], "local");
    assert_ne!(cleared["name"], "Ada Local");
}

#[tokio::test]
async fn tag_list_api_pages_filters_and_distinguishes_annotated_tags() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("tags-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    git(&["add", "a.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);
    let head = git(&["rev-parse", "HEAD"]);
    git(&["tag", "light-1"]);
    git(&["tag", "-a", "release-1", "-m", "Release one\n\nBody"]);
    // Many tags can be written at once through update-ref --stdin.
    let mut batch = String::new();
    for index in 0..500 {
        batch.push_str(&format!("create refs/tags/bulk-{index:04} {head}\n"));
    }
    let mut child = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["update-ref", "--stdin"])
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    std::io::Write::write_all(child.stdin.as_mut().unwrap(), batch.as_bytes()).unwrap();
    assert!(child.wait().unwrap().success());

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/api/v1/repositories/{repo_id}/tags");
    let get = |query: &str| {
        let app = app.clone();
        let uri = format!("{base}{query}");
        async move {
            let response = app
                .oneshot(request(&uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
            )
        }
    };

    assert_eq!(
        app.clone()
            .oneshot(request(&base, None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(get("?limit=0").await.0, StatusCode::BAD_REQUEST);
    assert_eq!(get("?targets=not-hex").await.0, StatusCode::BAD_REQUEST);
    let missing = app
        .clone()
        .oneshot(request(
            "/api/v1/repositories/repo_missing/tags",
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    let (status, first) = get("?limit=50").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["tags"].as_array().unwrap().len(), 50);
    assert_eq!(first["nextOffset"], 50);
    let (_, last) = get("?offset=500&limit=50").await;
    assert_eq!(last["tags"].as_array().unwrap().len(), 2);
    assert!(last["nextOffset"].is_null());

    let (_, found) = get("?filter=RELEASE").await;
    let tags = found["tags"].as_array().unwrap();
    assert_eq!(tags.len(), 1);
    assert_eq!(tags[0]["name"], "release-1");
    assert_eq!(tags[0]["annotated"], true);
    assert_eq!(tags[0]["message"], "Release one");
    assert_eq!(tags[0]["targetOid"], head);
    let (_, light) = get("?filter=light-1").await;
    assert_eq!(light["tags"][0]["annotated"], false);

    let (_, by_target) = get(&format!("?targets={head}&filter=1&limit=500")).await;
    assert!(by_target["tags"]
        .as_array()
        .unwrap()
        .iter()
        .all(|tag| tag["targetOid"] == head));
    let (_, none) = get(&format!("?targets={}", "0".repeat(40))).await;
    assert!(none["tags"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn tag_management_api_deletes_pushes_and_never_overwrites_remote_tags() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("tag-manage-repo");
    let remote = directory.path().join("remote.git");
    std::fs::create_dir(&root).unwrap();
    let run = |dir: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    std::process::Command::new("git")
        .args(["init", "--bare", "--quiet"])
        .arg(&remote)
        .output()
        .unwrap();
    run(&root, &["init", "--quiet"]);
    run(&root, &["config", "user.name", "GitCrest Test"]);
    run(
        &root,
        &["config", "user.email", "gitcrest-test@example.invalid"],
    );
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    run(&root, &["add", "a.txt"]);
    run(&root, &["commit", "--quiet", "-m", "first"]);
    let first = run(&root, &["rev-parse", "HEAD"]);
    std::fs::write(root.join("a.txt"), "two\n").unwrap();
    run(&root, &["commit", "--quiet", "-am", "second"]);
    let second = run(&root, &["rev-parse", "HEAD"]);
    run(
        &root,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    run(&root, &["tag", "v1", &first]);
    run(&root, &["tag", "v2", &second]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/api/v1/repositories/{repo_id}/tags");
    let post = |path: &str, payload: serde_json::Value| {
        let app = app.clone();
        let uri = format!("{base}{path}");
        async move {
            let response = app
                .oneshot(json_request(Method::POST, &uri, &payload.to_string()))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };

    // Authorization and validation.
    let forbidden = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("{base}/delete"),
            &serde_json::json!({ "name": "v1", "expectedTargetOid": first }).to_string(),
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        post(
            "/push",
            serde_json::json!({ "remoteName": "-x", "name": "v1" })
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post(
            "/push",
            serde_json::json!({ "remoteName": "nope", "name": "v1" })
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        post(
            "/push",
            serde_json::json!({ "remoteName": "origin", "name": "missing" })
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );

    // Push v1; the remote now has it, and the preview says so.
    let (status, task) = post(
        "/push",
        serde_json::json!({ "remoteName": "origin", "name": "v1" }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(run(&remote, &["rev-parse", "refs/tags/v1^{commit}"]), first);
    let preview = app
        .clone()
        .oneshot(request(
            &format!("{base}/remote-preview?remoteName=origin&name=v1"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    let body = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["sameAsLocal"], true);
    let remote_oid = preview["remoteOid"].as_str().unwrap().to_owned();

    // A local tag moved to another commit is refused instead of overwriting the remote tag.
    run(&root, &["tag", "--force", "v1", &second]);
    let (status, error) = post(
        "/push",
        serde_json::json!({ "remoteName": "origin", "name": "v1" }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["error"]["code"], "TAG_ALREADY_EXISTS");
    assert_eq!(run(&remote, &["rev-parse", "refs/tags/v1^{commit}"]), first);

    // Deleting the remote tag needs the reviewed object; a wrong one is not applied.
    let (status, task) = post(
        "/remote-delete",
        serde_json::json!({ "remoteName": "origin", "name": "v1", "expectedRemoteOid": second }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "failed"
    );
    assert_eq!(run(&remote, &["rev-parse", "refs/tags/v1^{commit}"]), first);
    let (status, task) = post(
        "/remote-delete",
        serde_json::json!({ "remoteName": "origin", "name": "v1", "expectedRemoteOid": remote_oid }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert!(run(&remote, &["tag", "--list"]).is_empty());

    // Local delete: a stale target is refused, the reviewed one is removed.
    let (status, _) = post(
        "/delete",
        serde_json::json!({ "name": "v2", "expectedTargetOid": first }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = post(
        "/delete",
        serde_json::json!({ "name": "v2", "expectedTargetOid": second }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!run(&root, &["tag", "--list"]).contains("v2"));
    let (status, _) = post(
        "/delete",
        serde_json::json!({ "name": "v2", "expectedTargetOid": second }),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn stash_api_lists_entries_made_with_git_stash_including_untracked_parts() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("stash-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    git(&["add", "a.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let uri = format!("/api/v1/repositories/{repo_id}/stashes");
    let list = || {
        let app = app.clone();
        let uri = uri.clone();
        async move {
            let response = app
                .oneshot(request(&uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()
        }
    };

    assert_eq!(
        app.clone()
            .oneshot(request(&uri, None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let missing = app
        .clone()
        .oneshot(request(
            "/api/v1/repositories/repo_missing/stashes",
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert!(list().await["stashes"].as_array().unwrap().is_empty());

    std::fs::write(root.join("a.txt"), "changed\n").unwrap();
    git(&["stash", "push", "-m", "tracked work"]);
    std::fs::write(root.join("a.txt"), "again\n").unwrap();
    std::fs::write(root.join("new.txt"), "untracked\n").unwrap();
    git(&[
        "stash",
        "push",
        "--include-untracked",
        "-m",
        "with untracked",
    ]);

    let stashes = list().await;
    let entries = stashes["stashes"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    // Newest first, matching `git stash list`.
    assert_eq!(entries[0]["index"], 0);
    assert_eq!(entries[0]["message"], "with untracked");
    assert_eq!(entries[0]["oid"], git(&["rev-parse", "stash@{0}"]));
    assert_eq!(
        entries[0]["untrackedOid"],
        git(&["rev-parse", "stash@{0}^3"])
    );
    assert!(entries[0]["branch"].is_string());
    assert_eq!(entries[1]["message"], "tracked work");
    assert_eq!(entries[1]["oid"], git(&["rev-parse", "stash@{1}"]));
    assert!(entries[1]["untrackedOid"].is_null());
    assert_eq!(entries[1]["baseOid"], git(&["rev-parse", "HEAD"]));
}

#[tokio::test]
async fn ignore_api_writes_rules_that_git_honours_and_refuses_unsafe_paths() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("ignore-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        (
            output.status.success(),
            String::from_utf8_lossy(&output.stdout).trim().to_owned(),
        )
    };
    assert!(git(&["init", "--quiet"]).0);
    std::fs::create_dir_all(root.join("build")).unwrap();
    std::fs::write(root.join("build/out.log"), "x").unwrap();
    std::fs::write(root.join("notes.tmp"), "x").unwrap();
    std::fs::write(root.join("secret.txt"), "x").unwrap();
    std::fs::write(root.join(".gitignore"), "existing").unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let post = |payload: serde_json::Value| {
        let app = app.clone();
        let uri = format!("/api/v1/repositories/{repo_id}/ignore");
        async move {
            let response = app
                .oneshot(json_request(Method::POST, &uri, &payload.to_string()))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };

    // Authorization, validation and the preview change nothing.
    let preview_uri = format!("/api/v1/repositories/{repo_id}/ignore-preview?path=build%2Fout.log&mode=extension&target=gitignore");
    assert_eq!(
        app.clone()
            .oneshot(request(&preview_uri, None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let forbidden = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/ignore"),
            &serde_json::json!({ "path": "notes.tmp", "mode": "file", "target": "gitignore" })
                .to_string(),
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    let missing = app
        .clone()
        .oneshot(request(
            "/api/v1/repositories/repo_missing/ignore-preview?path=a.log&mode=file&target=gitignore",
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        post(serde_json::json!({ "path": "../outside", "mode": "file", "target": "gitignore" }))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post(serde_json::json!({ "path": ".git/config", "mode": "file", "target": "exclude" }))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post(serde_json::json!({ "path": "Makefile", "mode": "extension", "target": "gitignore" }))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let preview = app
        .clone()
        .oneshot(request(&preview_uri, Some(READ_ONLY_TOKEN)))
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    let body = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    let preview: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(preview["line"], "*.log");
    assert_eq!(preview["alreadyPresent"], false);
    assert_eq!(
        std::fs::read_to_string(root.join(".gitignore")).unwrap(),
        "existing"
    );

    // The shared file gets the rule on its own line, even after a last line without a newline.
    let (status, rule) = post(
        serde_json::json!({ "path": "build/out.log", "mode": "folder", "target": "gitignore" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rule["line"], "/build/");
    assert_eq!(rule["file"], ".gitignore");
    assert_eq!(
        std::fs::read_to_string(root.join(".gitignore")).unwrap(),
        "existing\n/build/\n"
    );
    assert!(git(&["check-ignore", "-q", "build/out.log"]).0);

    // The same rule twice is written once.
    let (_, again) = post(
        serde_json::json!({ "path": "build/out.log", "mode": "folder", "target": "gitignore" }),
    )
    .await;
    assert_eq!(again["alreadyPresent"], true);
    assert_eq!(
        std::fs::read_to_string(root.join(".gitignore")).unwrap(),
        "existing\n/build/\n"
    );

    // An extension rule applies everywhere; a private rule goes to the exclude file.
    assert_eq!(
        post(
            serde_json::json!({ "path": "notes.tmp", "mode": "extension", "target": "gitignore" })
        )
        .await
        .0,
        StatusCode::OK
    );
    assert!(git(&["check-ignore", "-q", "notes.tmp"]).0);
    let (status, private) =
        post(serde_json::json!({ "path": "secret.txt", "mode": "file", "target": "exclude" }))
            .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(private["file"], ".git/info/exclude");
    assert!(std::fs::read_to_string(root.join(".git/info/exclude"))
        .unwrap()
        .contains("/secret.txt"));
    assert!(git(&["check-ignore", "-q", "secret.txt"]).0);
    assert!(!std::fs::read_to_string(root.join(".gitignore"))
        .unwrap()
        .contains("secret"));
}

#[tokio::test]
async fn stash_operations_preview_apply_drop_and_import_without_losing_changes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("stash-ops-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    git(&["add", "a.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);
    std::fs::write(root.join("a.txt"), "stashed\n").unwrap();
    std::fs::write(root.join("new.txt"), "untracked\n").unwrap();
    git(&["stash", "push", "--include-untracked", "-m", "work"]);
    let stash_oid = git(&["rev-parse", "stash@{0}"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/api/v1/repositories/{repo_id}/stashes");
    let post = |path: &str, payload: serde_json::Value| {
        let app = app.clone();
        let uri = format!("{base}{path}");
        async move {
            let response = app
                .oneshot(json_request(Method::POST, &uri, &payload.to_string()))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };
    let preview = |oid: String| {
        let app = app.clone();
        let uri = format!("{base}/preview?oid={oid}");
        async move {
            let response = app
                .oneshot(request(&uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };

    // Authorization and validation.
    assert_eq!(
        app.clone()
            .oneshot(request(&format!("{base}/preview?oid={stash_oid}"), None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let forbidden = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("{base}/drop"),
            &serde_json::json!({ "oid": stash_oid }).to_string(),
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    assert_eq!(preview("nothex".into()).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(preview("0".repeat(40)).await.0, StatusCode::NOT_FOUND);

    // The preview lists tracked and untracked paths and flags overlapping local edits.
    let (status, clean) = preview(stash_oid.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(clean["paths"], serde_json::json!(["a.txt", "new.txt"]));
    assert_eq!(clean["canApply"], true);
    std::fs::write(root.join("a.txt"), "local edit\n").unwrap();
    let (_, overlap) = preview(stash_oid.clone()).await;
    assert_eq!(overlap["canApply"], true);
    assert_eq!(
        overlap["overlappingDirtyPaths"],
        serde_json::json!(["a.txt"])
    );
    git(&["checkout", "--", "a.txt"]);

    // Import keeps the working tree and the stash; the shelf is listed.
    let (status, imported) = post(
        "/import",
        serde_json::json!({ "oid": stash_oid, "dropAfter": false }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{imported}");
    assert_eq!(imported["name"], "work");
    assert_eq!(imported["pathCount"], 2);
    assert_eq!(imported["dropped"], false);
    assert_eq!(imported["dropStatus"], "notRequested");
    assert!(std::fs::read_to_string(root.join("a.txt"))
        .unwrap()
        .starts_with("one"));
    assert!(!root.join("new.txt").exists());
    let shelves = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    let body = to_bytes(shelves.into_body(), usize::MAX).await.unwrap();
    let shelves: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(shelves.as_array().unwrap().len(), 1);

    // Apply restores both parts and keeps the entry.
    let (status, task) = post(
        "/apply",
        serde_json::json!({ "oid": stash_oid, "pop": false }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("a.txt"))
            .unwrap()
            .trim_end(),
        "stashed"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("new.txt"))
            .unwrap()
            .trim_end(),
        "untracked"
    );
    assert_eq!(git(&["stash", "list"]).lines().count(), 1);

    // A stale HEAD is refused.
    let (status, _) = post(
        "/apply",
        serde_json::json!({ "oid": stash_oid, "pop": true, "expectedHeadOid": "f".repeat(40) }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Applying over identical files merges cleanly and keeps the entry.
    let (status, task) = post(
        "/apply",
        serde_json::json!({ "oid": stash_oid, "pop": false }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(git(&["stash", "list"]).lines().count(), 1);

    // After cleaning up, pop succeeds and removes the entry.
    git(&["checkout", "--", "a.txt"]);
    std::fs::remove_file(root.join("new.txt")).unwrap();
    let (status, task) = post(
        "/apply",
        serde_json::json!({ "oid": stash_oid, "pop": true }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert!(git(&["stash", "list"]).is_empty());
    assert_eq!(
        post("/drop", serde_json::json!({ "oid": stash_oid }))
            .await
            .0,
        StatusCode::NOT_FOUND
    );

    // Drop removes a second entry; import with dropAfter removes the entry after saving.
    git(&["stash", "push", "-m", "second"]);
    let second = git(&["rev-parse", "stash@{0}"]);
    let (status, dropped) = post("/drop", serde_json::json!({ "oid": second })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dropped["oid"], second);
    assert!(git(&["stash", "list"]).is_empty());
    std::fs::write(root.join("a.txt"), "third\n").unwrap();
    git(&["stash", "push", "-m", "third"]);
    let third = git(&["rev-parse", "stash@{0}"]);
    std::fs::write(root.join("a.txt"), "fourth\n").unwrap();
    git(&["stash", "push", "-m", "fourth"]);
    let fourth = git(&["rev-parse", "stash@{0}"]);

    // A Git ref lock prevents dropping, but the shelf has already been persisted.
    let stash_lock = root.join(".git/refs/stash.lock");
    std::fs::write(&stash_lock, "").unwrap();
    let (status, partial) = post(
        "/import",
        serde_json::json!({ "oid": third, "name": "saved despite lock", "dropAfter": true }),
    )
    .await;
    std::fs::remove_file(stash_lock).unwrap();
    assert_eq!(status, StatusCode::OK, "{partial}");
    assert_eq!(partial["dropStatus"], "failed");
    assert_eq!(partial["dropped"], false);
    let saved_shelf = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/shelves"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(saved_shelf.status(), StatusCode::OK);
    let body = to_bytes(saved_shelf.into_body(), usize::MAX).await.unwrap();
    let shelves: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(shelves.as_array().unwrap().iter().any(|shelf| {
        shelf["shelfId"] == partial["shelfId"] && shelf["name"] == "saved despite lock"
    }));
    assert_eq!(git(&["rev-parse", "stash@{1}"]), third);

    let (status, imported) = post(
        "/import",
        serde_json::json!({ "oid": third, "name": "kept", "dropAfter": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(imported["name"], "kept");
    assert_eq!(imported["dropped"], true);
    assert_eq!(imported["dropStatus"], "dropped");
    assert_eq!(git(&["stash", "list", "--format=%H"]), fourth);
    assert_eq!(
        post(
            "/import",
            serde_json::json!({ "oid": third, "dropAfter": true })
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );

    // Conflicting local work is presented in the resolver and Pop retains the entry.
    std::fs::write(root.join("a.txt"), "another committed version\n").unwrap();
    git(&["commit", "-am", "change the same line"]);
    std::fs::write(root.join("a.txt"), "current local edit\n").unwrap();
    let (status, task) = post("/apply", serde_json::json!({ "oid": fourth, "pop": true })).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let waiting =
        wait_for_task_status(&app, task["taskId"].as_str().unwrap(), "waitingForInput").await;
    assert_eq!(waiting["failureCode"], "RESTORE_CONFLICT");
    assert!(git(&["status", "--porcelain"]).contains("UU a.txt"));
    assert_eq!(git(&["show", ":2:a.txt"]), "current local edit");
    assert_eq!(git(&["stash", "list", "--format=%H"]), fourth);

    std::fs::write(root.join("a.txt"), "resolved local and saved edits\n").unwrap();
    git(&["add", "--", "a.txt"]);
    let recovery = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "action": "continue",
                "expectedOperation": "resolveConflicts",
                "expectedHeadOid": git(&["rev-parse", "HEAD"]),
                "expectedConflictedPaths": []
            })
            .to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(recovery.status(), StatusCode::ACCEPTED);
    let body = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, recovery["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(git(&["show", ":0:a.txt"]), "another committed version");
    assert!(git(&["diff", "--name-only"])
        .lines()
        .any(|path| path == "a.txt"));
    assert_eq!(
        std::fs::read_to_string(root.join("new.txt"))
            .unwrap()
            .trim_end(),
        "untracked"
    );
    assert_eq!(git(&["stash", "list", "--format=%H"]), fourth);
}

#[tokio::test]
async fn stash_partial_apply_restores_only_selected_files_and_preserves_rest() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("stash-partial-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "line1\nline2\nline3\n").unwrap();
    std::fs::write(root.join("b.txt"), "b-base\n").unwrap();
    std::fs::write(root.join("gone.txt"), "delete-me\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "base"]);

    // Create a stash with modified tracked files, a deleted tracked file, and an untracked file.
    std::fs::write(root.join("a.txt"), "line1-stashed\nline2\nline3\n").unwrap();
    std::fs::write(root.join("b.txt"), "b-stashed\n").unwrap();
    std::fs::remove_file(root.join("gone.txt")).unwrap();
    std::fs::write(root.join("new.txt"), "untracked-stashed\n").unwrap();
    git(&["stash", "push", "--include-untracked", "-m", "mixed stash"]);
    let stash_oid = git(&["rev-parse", "stash@{0}"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/api/v1/repositories/{repo_id}/stashes");
    let post = |path: &str, payload: serde_json::Value| {
        let app = app.clone();
        let uri = format!("{base}{path}");
        async move {
            let response = app
                .oneshot(json_request(Method::POST, &uri, &payload.to_string()))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };

    // Pop with partial paths is refused to prevent losing un-restored files.
    let (status, _) = post(
        "/apply",
        serde_json::json!({ "oid": stash_oid, "pop": true, "paths": ["a.txt"] }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Unknown path not in the stash is refused.
    let (status, _) = post(
        "/apply",
        serde_json::json!({ "oid": stash_oid, "pop": false, "paths": ["missing.txt"] }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Make a local unstaged edit to an UNSELECTED file (`b.txt`) and a non-conflicting edit on `a.txt`.
    std::fs::write(root.join("b.txt"), "b-local-edit\n").unwrap();
    std::fs::write(root.join("a.txt"), "line1\nline2\nline3-local\n").unwrap();

    // Restore only `a.txt`, `gone.txt` (deleted in stash), and `new.txt` (untracked in stash).
    let (status, task) = post(
        "/apply",
        serde_json::json!({
            "oid": stash_oid,
            "pop": false,
            "paths": ["a.txt", "gone.txt", "new.txt"]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{task}");
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );

    // `a.txt` merged cleanly with local edit; `gone.txt` is deleted; `new.txt` is restored;
    // unselected `b.txt` keeps its local edit untouched; stash entry is retained.
    assert_eq!(
        std::fs::read_to_string(root.join("a.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "line1-stashed\nline2\nline3-local\n"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("b.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "b-local-edit\n"
    );
    assert!(!root.join("gone.txt").exists());
    assert_eq!(
        std::fs::read_to_string(root.join("new.txt"))
            .unwrap()
            .trim_end(),
        "untracked-stashed"
    );
    // All restored changes land in the working tree (index remains at HEAD).
    assert!(git(&["diff", "--cached", "--name-only"]).is_empty());
    assert_eq!(git(&["stash", "list", "--format=%H"]), stash_oid);
}

#[tokio::test]
async fn branch_switch_carry_changes_preserves_and_restores_overlapping_edits_without_blocking() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("branch-carry-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(
        root.join("shared.txt"),
        "line1\nline2\nline3\nline4\nline5\n",
    )
    .unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "base"]);
    let base_branch = git(&["branch", "--show-current"]);

    // Branch `feature-clean` changes line5 (non-conflicting overlap with line1 local edit).
    git(&["checkout", "-b", "feature-clean"]);
    std::fs::write(
        root.join("shared.txt"),
        "line1\nline2\nline3\nline4\nline5-branch-b\n",
    )
    .unwrap();
    git(&["commit", "-am", "branch b edits line5"]);

    // Branch `feature-conflict` changes line1 (conflicts with line1 local edit).
    git(&["checkout", &base_branch]);
    git(&["checkout", "-b", "feature-conflict"]);
    std::fs::write(
        root.join("shared.txt"),
        "line1-branch-c\nline2\nline3\nline4\nline5\n",
    )
    .unwrap();
    git(&["commit", "-am", "branch c edits line1"]);

    git(&["checkout", &base_branch]);
    // Local uncommitted work on base_branch: overlapping edit + staged file + untracked file.
    std::fs::write(
        root.join("shared.txt"),
        "line1-local\nline2\nline3\nline4\nline5\n",
    )
    .unwrap();
    std::fs::write(root.join("staged.txt"), "staged-content\n").unwrap();
    git(&["add", "staged.txt"]);
    std::fs::write(root.join("note.txt"), "untracked-note\n").unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let switch_uri = format!("/api/v1/repositories/{repo_id}/branches/switch");

    // Without carryChanges, overlapping dirty paths are still refused (409).
    let blocked = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &switch_uri,
            &serde_json::json!({ "name": "feature-clean" }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(blocked.status(), StatusCode::CONFLICT);

    // With carryChanges: true, switching succeeds non-blocking and merges local edits onto branch b!
    let carried = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &switch_uri,
            &serde_json::json!({ "name": "feature-clean", "carryChanges": true }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(carried.status(), StatusCode::ACCEPTED);
    let body = to_bytes(carried.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(git(&["branch", "--show-current"]), "feature-clean");
    assert_eq!(
        std::fs::read_to_string(root.join("shared.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "line1-local\nline2\nline3\nline4\nline5-branch-b\n"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("staged.txt"))
            .unwrap()
            .trim_end(),
        "staged-content"
    );
    assert!(git(&["diff", "--cached", "--name-only"])
        .lines()
        .any(|p| p == "staged.txt"));
    assert_eq!(
        std::fs::read_to_string(root.join("note.txt"))
            .unwrap()
            .trim_end(),
        "untracked-note"
    );
    assert!(git(&["stash", "list"]).is_empty());

    // Switching to `feature-conflict` enters waitingForInput (RESTORE_CONFLICT) with backup retained,
    // and workflow recovery Continue finishes cleanly after resolution.
    let conflicted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &switch_uri,
            &serde_json::json!({ "name": "feature-conflict", "carryChanges": true }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(conflicted.status(), StatusCode::ACCEPTED);
    let body = to_bytes(conflicted.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let waiting =
        wait_for_task_status(&app, task["taskId"].as_str().unwrap(), "waitingForInput").await;
    assert_eq!(waiting["failureCode"], "RESTORE_CONFLICT");
    assert_eq!(git(&["branch", "--show-current"]), "feature-conflict");
    assert!(!git(&["stash", "list"]).is_empty());

    std::fs::write(
        root.join("shared.txt"),
        "line1-resolved\nline2\nline3\nline4\nline5\n",
    )
    .unwrap();
    git(&["add", "--", "shared.txt"]);
    let recovery = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": waiting["taskId"],
                "action": "continue",
                "expectedOperation": "resolveConflicts",
                "expectedHeadOid": git(&["rev-parse", "HEAD"]),
                "expectedConflictedPaths": []
            })
            .to_string(),
            CONFLICT_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(recovery.status(), StatusCode::ACCEPTED);
    let body = to_bytes(recovery.into_body(), usize::MAX).await.unwrap();
    let recovery: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, recovery["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
}

#[tokio::test]
async fn pull_with_preserve_changes_carries_local_edits_across_rebase() {
    let directory = tempfile::tempdir().unwrap();
    let bare = directory.path().join("origin.git");
    let local = directory.path().join("local");
    let peer = directory.path().join("peer");
    let run = |dir: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    std::fs::create_dir(&bare).unwrap();
    run(&bare, &["init", "--bare", "--quiet"]);
    std::fs::create_dir(&local).unwrap();
    run(&local, &["init", "--quiet"]);
    run(&local, &["config", "user.name", "GitCrest Test"]);
    run(
        &local,
        &["config", "user.email", "gitcrest-test@example.invalid"],
    );
    std::fs::write(local.join("app.txt"), "line1\nline2\nline3\nline4\nline5\n").unwrap();
    run(&local, &["add", "."]);
    run(&local, &["commit", "--quiet", "-m", "initial"]);
    let branch = run(&local, &["branch", "--show-current"]);
    run(&local, &["remote", "add", "origin", bare.to_str().unwrap()]);
    run(&local, &["push", "-u", "origin", &branch]);

    // Peer pushes an upstream commit touching line5.
    let clone_out = std::process::Command::new("git")
        .args([
            "clone",
            "--quiet",
            bare.to_str().unwrap(),
            peer.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(clone_out.status.success());
    run(&peer, &["config", "user.name", "Peer"]);
    run(&peer, &["config", "user.email", "peer@example.invalid"]);
    std::fs::write(
        peer.join("app.txt"),
        "line1\nline2\nline3\nline4\nline5-remote\n",
    )
    .unwrap();
    run(&peer, &["commit", "-am", "remote edit"]);
    run(&peer, &["push", "origin", &branch]);

    // Fetch in local, then make uncommitted overlapping edit + untracked file.
    run(&local, &["fetch", "origin"]);
    let local_oid = run(&local, &["rev-parse", "HEAD"]);
    let tracking_oid = run(&local, &["rev-parse", &format!("origin/{branch}")]);
    std::fs::write(
        local.join("app.txt"),
        "line1-local\nline2\nline3\nline4\nline5\n",
    )
    .unwrap();
    std::fs::write(local.join("draft.txt"), "draft\n").unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": local }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();

    let pulled = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/pull"),
            &serde_json::json!({
                "expectedLocalOid": local_oid,
                "expectedTrackingOid": tracking_oid,
                "strategy": "rebase",
                "preserveChanges": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(pulled.status(), StatusCode::ACCEPTED);
    let body = to_bytes(pulled.into_body(), usize::MAX).await.unwrap();
    let task: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        wait_for_task(&app, task["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    assert_eq!(run(&local, &["rev-parse", "HEAD"]), tracking_oid);
    assert_eq!(
        std::fs::read_to_string(local.join("app.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "line1-local\nline2\nline3\nline4\nline5-remote\n"
    );
    assert_eq!(
        std::fs::read_to_string(local.join("draft.txt"))
            .unwrap()
            .trim_end(),
        "draft"
    );
    assert!(run(&local, &["stash", "list"]).is_empty());
}

#[tokio::test]
async fn pull_merge_carry_restore_conflict_can_be_read_saved_resolved_and_completed() {
    let directory = tempfile::tempdir().unwrap();
    let local = directory.path().join("local");
    let peer = directory.path().join("peer");
    let bare = directory.path().join("origin.git");
    std::fs::create_dir(&local).unwrap();
    let run = |dir: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };

    run(&local, &["init"]);
    run(&local, &["config", "user.name", "Local"]);
    run(&local, &["config", "user.email", "local@example.invalid"]);
    std::fs::write(local.join("app.txt"), "base-line\n").unwrap();
    run(&local, &["add", "."]);
    run(&local, &["commit", "-m", "initial"]);
    let branch = run(&local, &["rev-parse", "--abbrev-ref", "HEAD"]);

    let init_bare = std::process::Command::new("git")
        .args(["init", "--bare"])
        .arg(&bare)
        .output()
        .unwrap();
    assert!(init_bare.status.success());
    run(&local, &["remote", "add", "origin", bare.to_str().unwrap()]);
    run(&local, &["push", "-u", "origin", &branch]);

    let clone_out = std::process::Command::new("git")
        .args(["clone", bare.to_str().unwrap(), peer.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(clone_out.status.success());
    run(&peer, &["config", "user.name", "Peer"]);
    run(&peer, &["config", "user.email", "peer@example.invalid"]);
    std::fs::write(peer.join("app.txt"), "remote-change\n").unwrap();
    run(&peer, &["commit", "-am", "remote edit"]);
    run(&peer, &["push", "origin", &branch]);

    run(&local, &["fetch", "origin"]);
    let local_oid = run(&local, &["rev-parse", "HEAD"]);
    let tracking_oid = run(&local, &["rev-parse", &format!("origin/{branch}")]);
    // Conflicting uncommitted edit on the exact same line so carry-restore conflicts.
    std::fs::write(local.join("app.txt"), "local-uncommitted-change\n").unwrap();

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": local }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();

    let pulled = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/pull"),
            &serde_json::json!({
                "expectedLocalOid": local_oid,
                "expectedTrackingOid": tracking_oid,
                "strategy": "merge",
                "preserveChanges": true
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(pulled.status(), StatusCode::ACCEPTED);
    let body = to_bytes(pulled.into_body(), usize::MAX).await.unwrap();
    let pull_task_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let settled = wait_for_task_status(&app, &pull_task_id, "waitingForInput").await;
    assert_eq!(settled["status"], "waitingForInput");

    // 1. Preflight succeeds and reports resolveConflicts.
    let preflight_resp = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={pull_task_id}"
            ),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(preflight_resp.status(), StatusCode::OK);
    let preflight: serde_json::Value = serde_json::from_slice(
        &to_bytes(preflight_resp.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(preflight["operation"], "resolveConflicts");
    assert_eq!(preflight["headOid"], tracking_oid);
    assert_eq!(preflight["conflictedPaths"], serde_json::json!(["app.txt"]));

    // 2. Reading the conflicted file succeeds.
    let read_resp = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/conflicts/file?taskId={pull_task_id}&path=app.txt"
            ),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(read_resp.status(), StatusCode::OK);
    let conflict_file: serde_json::Value =
        serde_json::from_slice(&to_bytes(read_resp.into_body(), usize::MAX).await.unwrap())
            .unwrap();
    let result_rev = conflict_file["resultRevision"].as_str().unwrap().to_owned();

    // 3. Saving resolved content succeeds.
    let save_resp = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/file"),
            &serde_json::json!({
                "taskId": pull_task_id,
                "path": "app.txt",
                "expectedOperation": "resolveConflicts",
                "expectedHeadOid": tracking_oid,
                "expectedResultRevision": result_rev,
                "content": "merged-both-changes\n"
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(save_resp.status(), StatusCode::ACCEPTED);
    let save_task_id = serde_json::from_slice::<serde_json::Value>(
        &to_bytes(save_resp.into_body(), usize::MAX).await.unwrap(),
    )
    .unwrap()["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        wait_for_task(&app, &save_task_id).await["status"],
        "succeeded"
    );

    // Re-read to get updated resultRevision, then mark resolved.
    let reread = app
        .clone()
        .oneshot(request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/conflicts/file?taskId={pull_task_id}&path=app.txt"
            ),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(reread.status(), StatusCode::OK);
    let new_rev = serde_json::from_slice::<serde_json::Value>(
        &to_bytes(reread.into_body(), usize::MAX).await.unwrap(),
    )
    .unwrap()["resultRevision"]
        .as_str()
        .unwrap()
        .to_owned();

    let resolve_resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/conflicts/resolved"),
            &serde_json::json!({
                "taskId": pull_task_id,
                "path": "app.txt",
                "expectedOperation": "resolveConflicts",
                "expectedHeadOid": tracking_oid,
                "expectedResultRevision": new_rev
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(resolve_resp.status(), StatusCode::ACCEPTED);
    let resolve_task_id = serde_json::from_slice::<serde_json::Value>(
        &to_bytes(resolve_resp.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap()["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        wait_for_task(&app, &resolve_task_id).await["status"],
        "succeeded"
    );

    // 4. Continue workflow recovery completes the waiting pull task.
    let recover_resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": pull_task_id,
                "action": "continue",
                "expectedOperation": "resolveConflicts",
                "expectedHeadOid": tracking_oid,
                "expectedConflictedPaths": []
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(recover_resp.status(), StatusCode::ACCEPTED);
    let recover_task_id = serde_json::from_slice::<serde_json::Value>(
        &to_bytes(recover_resp.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap()["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        wait_for_task(&app, &recover_task_id).await["status"],
        "succeeded"
    );
    assert_eq!(
        wait_for_task(&app, &pull_task_id).await["status"],
        "succeeded"
    );
    assert_eq!(
        std::fs::read_to_string(local.join("app.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "merged-both-changes\n"
    );
}

#[tokio::test]
async fn background_fetch_runs_as_its_own_operation_and_is_skipped_while_a_task_runs() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("bg-repo");
    let bare = directory.path().join("remote.git");
    std::fs::create_dir(&root).unwrap();
    let run = |dir: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    std::process::Command::new("git")
        .args(["init", "--bare", "--quiet"])
        .arg(&bare)
        .output()
        .unwrap();
    run(&root, &["init", "--quiet"]);
    run(&root, &["config", "user.name", "GitCrest Test"]);
    run(
        &root,
        &["config", "user.email", "gitcrest-test@example.invalid"],
    );
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    run(&root, &["add", "a.txt"]);
    run(&root, &["commit", "--quiet", "-m", "first"]);
    run(&root, &["remote", "add", "origin", bare.to_str().unwrap()]);
    run(&root, &["push", "--quiet", "-u", "origin", "HEAD"]);
    // Holds the first fetch long enough for a second request to arrive while it runs.
    run(
        &root,
        &[
            "config",
            "remote.origin.uploadpack",
            "sleep 2; git-upload-pack",
        ],
    );

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let uri = format!("/api/v1/repositories/{repo_id}/fetch");
    let post = |payload: serde_json::Value| {
        let app = app.clone();
        let uri = uri.clone();
        async move {
            let response = app
                .oneshot(json_request(Method::POST, &uri, &payload.to_string()))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };

    // The user's own fetch is running, so the scheduled one is skipped without queuing.
    let (status, manual) = post(serde_json::json!({ "prune": false })).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(manual["operation"], "fetch");
    let (status, skipped) = post(serde_json::json!({ "prune": false, "background": true })).await;
    assert_eq!(status, StatusCode::CONFLICT, "{skipped}");

    // Once the repository is idle the scheduled fetch is accepted under its own operation name.
    assert_eq!(
        wait_for_task(&app, manual["taskId"].as_str().unwrap()).await["status"],
        "succeeded"
    );
    run(&root, &["config", "--unset", "remote.origin.uploadpack"]);
    // Someone else pushes a commit, so the scheduled fetch has something to bring in.
    let other = directory.path().join("other");
    std::process::Command::new("git")
        .args(["clone", "--quiet"])
        .arg(&bare)
        .arg(&other)
        .output()
        .unwrap();
    run(&other, &["config", "user.name", "Other"]);
    run(&other, &["config", "user.email", "other@example.invalid"]);
    std::fs::write(other.join("b.txt"), "two\n").unwrap();
    run(&other, &["add", "b.txt"]);
    run(&other, &["commit", "--quiet", "-m", "from someone else"]);
    run(&other, &["push", "--quiet"]);
    let (status, background) =
        post(serde_json::json!({ "prune": false, "background": true })).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(background["operation"], "fetchBackground");
    let finished = wait_for_task(&app, background["taskId"].as_str().unwrap()).await;
    assert_eq!(finished["status"], "succeeded");
    // The log names the refs that moved, which is how the app tells a fetch that brought something.
    assert!(
        finished["logs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|line| line.as_str().is_some_and(|text| text.contains("->"))),
        "{}",
        finished["logs"]
    );

    // The flag is optional for existing callers and must be a boolean.
    assert_eq!(
        post(serde_json::json!({ "prune": false, "background": "yes" }))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn reflog_api_finds_a_lost_commit_pages_and_lists_gitcrest_backups() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("reflog-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    git(&["add", "a.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);
    std::fs::write(root.join("a.txt"), "two\n").unwrap();
    git(&["commit", "--quiet", "-am", "second"]);
    let lost = git(&["rev-parse", "HEAD"]);
    std::fs::write(root.join("a.txt"), "three\n").unwrap();
    git(&["commit", "--quiet", "-am", "third"]);
    // Throw the last two commits away; they are no longer on any branch.
    git(&["reset", "--hard", "--quiet", "HEAD~2"]);
    git(&["update-ref", "refs/gitcrest/reset-backups/task-1", &lost]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/api/v1/repositories/{repo_id}/reflog");
    let get = |query: &str| {
        let app = app.clone();
        let uri = format!("{base}{query}");
        async move {
            let response = app
                .oneshot(request(&uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };

    assert_eq!(
        app.clone()
            .oneshot(request(&base, None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.clone()
            .oneshot(request(
                "/api/v1/repositories/repo_missing/reflog",
                Some(READ_ONLY_TOKEN)
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );
    for bad in [
        "?ref=main",
        "?ref=--all",
        "?ref=refs/tags/v1",
        "?ref=HEAD@%7B1%7D",
        "?limit=0",
        "?limit=501",
    ] {
        assert_eq!(get(bad).await.0, StatusCode::BAD_REQUEST, "{bad}");
    }
    assert_eq!(get("?ref=refs/heads/nope").await.0, StatusCode::NOT_FOUND);

    // The thrown-away commit is still in the reflog, newest entry first.
    let (status, page) = get("").await;
    assert_eq!(status, StatusCode::OK);
    let entries = page["entries"].as_array().unwrap();
    assert!(entries.len() >= 4);
    assert_eq!(entries[0]["index"], 0);
    assert_eq!(entries[0]["selector"], "HEAD@{0}");
    assert!(entries[0]["message"]
        .as_str()
        .unwrap()
        .starts_with("reset:"));
    assert!(entries.iter().any(|entry| entry["oid"] == lost.as_str()));
    assert_eq!(entries[1]["oid"], git(&["rev-parse", "HEAD@{1}"]));

    // GitCrest's own safety ref is listed with its kind.
    let backups = page["backups"].as_array().unwrap();
    assert_eq!(backups.len(), 1);
    assert_eq!(backups[0]["kind"], "reset");
    assert_eq!(backups[0]["oid"], lost.as_str());

    // Paging: two at a time, the second page has no backups and the offsets continue.
    let (_, first) = get("?limit=2").await;
    assert_eq!(first["entries"].as_array().unwrap().len(), 2);
    assert_eq!(first["nextOffset"], 2);
    let (_, second) = get("?limit=2&offset=2").await;
    assert_eq!(second["entries"][0]["index"], 2);
    assert!(second["backups"].as_array().unwrap().is_empty());

    // A branch has its own reflog.
    let (status, branch) = get("?ref=refs/heads/main").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(branch["ref"], "refs/heads/main");
    assert!(!branch["entries"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn lfs_status_reports_whether_git_lfs_is_installed_and_requires_a_token() {
    let app = test_app(None);
    let unauthorized = app
        .clone()
        .oneshot(request("/api/v1/git/lfs", None))
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

    let response = app
        .oneshot(request("/api/v1/git/lfs", Some(READ_ONLY_TOKEN)))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let status: serde_json::Value = serde_json::from_slice(&body).unwrap();
    // The answer depends on the machine, but its shape does not: a missing extension is not an error.
    let installed = status["installed"].as_bool().unwrap();
    assert_eq!(status["version"].is_string(), installed);
    let expected = std::process::Command::new("git")
        .args(["lfs", "version"])
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false);
    assert_eq!(installed, expected);
}

#[tokio::test]
async fn signing_api_reads_the_setup_and_tests_a_real_signature_without_moving_anything() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("signing-repo");
    std::fs::create_dir(&root).unwrap();
    let key = directory.path().join("signing-key");
    let keygen = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", ""])
        .arg("-f")
        .arg(&key)
        .output();
    if !keygen
        .map(|output| output.status.success())
        .unwrap_or(false)
    {
        eprintln!("skipped: ssh-keygen is not available");
        return;
    }
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    git(&["add", "a.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);
    let head = git(&["rev-parse", "HEAD"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let uri = format!("/api/v1/repositories/{repo_id}/signing");
    let read = || {
        let app = app.clone();
        let uri = uri.clone();
        async move {
            let response = app
                .oneshot(request(&uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()
        }
    };
    let test = || {
        let app = app.clone();
        let uri = format!("{uri}/test");
        async move {
            let response = app
                .oneshot(json_request(Method::POST, &uri, ""))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()
        }
    };

    assert_eq!(
        app.clone()
            .oneshot(request(&uri, None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let forbidden = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &format!("{uri}/test"),
            "",
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        app.clone()
            .oneshot(request(
                "/api/v1/repositories/repo_missing/signing",
                Some(READ_ONLY_TOKEN)
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );

    // Nothing configured: GPG is the default format and nothing is signed unasked.
    let plain = read().await;
    assert_eq!(plain["format"], "openpgp");
    assert_eq!(plain["signByDefault"], false);
    assert!(plain["signingKey"].is_null());

    // An SSH key: the setup is read back, and a real signature is made with it.
    let public_key = format!("{}.pub", key.display());
    git(&["config", "gpg.format", "ssh"]);
    git(&["config", "user.signingkey", &public_key]);
    git(&["config", "commit.gpgsign", "yes"]);
    let configured = read().await;
    assert_eq!(configured["format"], "ssh");
    assert_eq!(configured["signingKey"], public_key.as_str());
    assert_eq!(configured["signByDefault"], true);
    assert!(configured["program"].is_null());
    let good = test().await;
    assert_eq!(good["signed"], true, "{good}");
    assert_eq!(good["output"], "");

    // A key that does not exist fails with the tool's own words, and still moves nothing.
    git(&[
        "config",
        "user.signingkey",
        &format!("{}-missing.pub", key.display()),
    ]);
    let bad = test().await;
    assert_eq!(bad["signed"], false);
    assert!(!bad["output"].as_str().unwrap().is_empty());
    assert_eq!(git(&["rev-parse", "HEAD"]), head);
    assert_eq!(git(&["rev-list", "--all", "--count"]), "1");
    assert!(git(&["status", "--porcelain"]).is_empty());
}

#[tokio::test]
async fn image_api_returns_each_version_as_an_image_and_refuses_anything_else() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("image-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    git(&["config", "core.autocrlf", "false"]);
    let first: Vec<u8> = vec![0x89, b'P', b'N', b'G', 1, 2, 3, 4];
    let second: Vec<u8> = vec![0x89, b'P', b'N', b'G', 9, 9, 9, 9, 9];
    let third: Vec<u8> = vec![0x89, b'P', b'N', b'G', 7];
    std::fs::write(root.join("logo.png"), &first).unwrap();
    std::fs::write(root.join("notes.txt"), "text\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "first"]);
    std::fs::write(root.join("logo.png"), &second).unwrap();
    git(&["commit", "--quiet", "-am", "second"]);
    let commit = git(&["rev-parse", "HEAD"]);
    git(&["add", "logo.png"]);
    std::fs::write(root.join("logo.png"), &third).unwrap();
    git(&["add", "logo.png"]);
    std::fs::write(root.join("logo.png"), [0x89, b'P', 1u8, 1u8]).unwrap();
    let working: Vec<u8> = vec![0x89, b'P', 1, 1];

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let get = |query: String| {
        let app = app.clone();
        let uri = format!("/api/v1/repositories/{repo_id}/image?{query}");
        async move {
            let response = app
                .oneshot(request(&uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap();
            let status = response.status();
            let headers = response.headers().clone();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (status, headers, body.to_vec())
        }
    };

    // Each scope's old and new side is the version that scope compares.
    let (status, headers, bytes) = get("path=logo.png&scope=workingTree&side=new".into()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes, working);
    assert_eq!(headers["content-type"], "image/png");
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert!(headers["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("sandbox"));
    assert_eq!(
        get("path=logo.png&scope=workingTree&side=old".into())
            .await
            .2,
        third
    );
    assert_eq!(
        get("path=logo.png&scope=index&side=new".into()).await.2,
        third
    );
    assert_eq!(
        get("path=logo.png&scope=index&side=old".into()).await.2,
        second
    );
    assert_eq!(
        get(format!(
            "path=logo.png&scope=commit&side=new&commitOid={commit}"
        ))
        .await
        .2,
        second
    );
    assert_eq!(
        get(format!(
            "path=logo.png&scope=commit&side=old&commitOid={commit}"
        ))
        .await
        .2,
        first
    );

    // A side that does not exist is a 404: the first commit has no earlier version.
    let root_commit = git(&["rev-list", "--max-parents=0", "HEAD"]);
    assert_eq!(
        get(format!(
            "path=logo.png&scope=commit&side=old&commitOid={root_commit}"
        ))
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get("path=missing.png&scope=workingTree&side=new".into())
            .await
            .0,
        StatusCode::NOT_FOUND
    );

    // Anything that is not a plain repository image is refused.
    for bad in [
        "path=notes.txt&scope=workingTree&side=new",
        "path=..%2Foutside.png&scope=workingTree&side=new",
        "path=%2Fetc%2Fa.png&scope=workingTree&side=new",
        "path=.git%2Fa.png&scope=workingTree&side=new",
        "path=logo.png&scope=commit&side=new",
        "path=logo.png&scope=commit&side=new&commitOid=notanoid",
        "path=logo.png&scope=bogus&side=new",
    ] {
        assert_eq!(get(bad.into()).await.0, StatusCode::BAD_REQUEST, "{bad}");
    }

    // The size cap holds for files on disk and for stored versions.
    std::fs::write(root.join("huge.png"), vec![0u8; 9 * 1024 * 1024]).unwrap();
    assert_eq!(
        get("path=huge.png&scope=workingTree&side=new".into())
            .await
            .0,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    git(&["add", "huge.png"]);
    assert_eq!(
        get("path=huge.png&scope=index&side=new".into()).await.0,
        StatusCode::PAYLOAD_TOO_LARGE
    );

    // Authorization and unknown repositories.
    assert_eq!(
        app.clone()
            .oneshot(request(
                &format!(
                    "/api/v1/repositories/{repo_id}/image?path=logo.png&scope=workingTree&side=new"
                ),
                None
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.clone()
            .oneshot(request(
                "/api/v1/repositories/repo_missing/image?path=logo.png&scope=workingTree&side=new",
                Some(READ_ONLY_TOKEN)
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn compare_api_matches_git_log_and_diff_pages_and_refuses_unsafe_names() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("compare-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "GitCrest Test"]);
    git(&["config", "user.email", "gitcrest-test@example.invalid"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    git(&["add", "a.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);
    git(&["checkout", "--quiet", "-b", "feature"]);
    std::fs::write(root.join("feat.txt"), "feature\n").unwrap();
    git(&["add", "feat.txt"]);
    git(&["commit", "--quiet", "-m", "add feature file"]);
    std::fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
    git(&["commit", "--quiet", "-am", "extend a"]);
    git(&["checkout", "--quiet", "main"]);
    std::fs::write(root.join("main.txt"), "main\n").unwrap();
    git(&["add", "main.txt"]);
    git(&["commit", "--quiet", "-m", "add main file"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
    let repo_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/api/v1/repositories/{repo_id}");
    let get = |path: String| {
        let app = app.clone();
        let uri = format!("{base}{path}");
        async move {
            let response = app
                .oneshot(request(&uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };
    let subjects = |list: &serde_json::Value| {
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|commit| commit["subject"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    let paths = |list: &serde_json::Value| {
        let mut paths = list["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|file| {
                format!(
                    "{}:{}",
                    file["kind"].as_str().unwrap(),
                    file["path"].as_str().unwrap()
                )
            })
            .collect::<Vec<_>>();
        paths.sort();
        paths
    };

    // The commit lists are `git log head..base` and `git log base..head`.
    let (status, three) = get("/compare?base=main&head=feature".into()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(subjects(&three["onlyInBase"]), ["add main file"]);
    assert_eq!(
        subjects(&three["onlyInHead"]),
        ["extend a", "add feature file"]
    );
    assert_eq!(
        subjects(&three["onlyInHead"]),
        git(&["log", "--format=%s", "main..feature"])
            .lines()
            .collect::<Vec<_>>()
    );
    // Three dots leave out what only main changed, as `git diff main...feature` does.
    assert_eq!(three["mode"], "threeDot");
    assert_eq!(paths(&three["files"]), ["added:feat.txt", "modified:a.txt"]);
    assert_eq!(
        three["fromOid"].as_str().unwrap(),
        git(&["merge-base", "main", "feature"])
    );
    assert_eq!(
        three["headOid"].as_str().unwrap(),
        git(&["rev-parse", "feature"])
    );
    let (_, two) = get("/compare?base=main&head=feature&mode=twoDot".into()).await;
    assert_eq!(two["fromOid"], two["baseOid"]);
    assert_eq!(
        paths(&two["files"]),
        ["added:feat.txt", "deleted:main.txt", "modified:a.txt"]
    );

    // Large comparisons page: one commit at a time.
    let (_, first_page) = get("/compare?base=main&head=feature&limit=1".into()).await;
    assert_eq!(subjects(&first_page["onlyInHead"]), ["extend a"]);
    assert_eq!(first_page["onlyInHead"]["hasMore"], true);
    assert_eq!(first_page["onlyInBase"]["hasMore"], false);
    assert_eq!(first_page["files"]["hasMore"], true);
    let (_, second_page) = get("/compare?base=main&head=feature&limit=1&offset=1".into()).await;
    assert_eq!(subjects(&second_page["onlyInHead"]), ["add feature file"]);
    assert_eq!(second_page["onlyInHead"]["hasMore"], false);

    // One file of a comparison, between the two commits.
    let from = three["fromOid"].as_str().unwrap();
    let to = three["headOid"].as_str().unwrap();
    let (status, document) = get(format!("/compare/diff?from={from}&to={to}&path=a.txt")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(document["status"], "text");
    assert_eq!(document["path"], "a.txt");
    assert!(document["hunks"].as_array().is_some_and(|h| !h.is_empty()));

    // The working tree against a commit.
    std::fs::write(root.join("a.txt"), "one\nlocal\n").unwrap();
    let (status, against_tree) = get("/compare?base=feature".into()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(against_tree["headOid"].is_null());
    assert_eq!(against_tree["mode"], "twoDot");
    assert!(paths(&against_tree["files"]).contains(&"modified:a.txt".to_owned()));
    let from = against_tree["fromOid"].as_str().unwrap();
    let (status, document) = get(format!("/compare/diff?from={from}&path=a.txt")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(document["status"], "text");

    // Histories with nothing in common allow only the two-dot view.
    git(&["checkout", "--quiet", "-f", "--orphan", "unrelated"]);
    git(&["rm", "-rfq", "."]);
    std::fs::write(root.join("other.txt"), "other\n").unwrap();
    git(&["add", "other.txt"]);
    git(&["commit", "--quiet", "-m", "unrelated root"]);
    assert_eq!(
        get("/compare?base=main&head=unrelated".into()).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        get("/compare?base=main&head=unrelated&mode=twoDot".into())
            .await
            .0,
        StatusCode::OK
    );

    // Anything that is not one plain revision, a missing one, and bad paging or ids are refused.
    for bad in [
        "/compare?base=--output%3Dx",
        "/compare?base=main..feature",
        "/compare?base=main&head=a%20b",
        "/compare?base=main&limit=0",
        "/compare?base=main&limit=501",
        "/compare?base=main&mode=bogus",
        "/compare",
        "/compare/diff?from=main&path=a.txt",
        "/compare/diff?from=0123456789abcdef0123456789abcdef01234567&path=..%2Fx",
    ] {
        assert_eq!(get(bad.into()).await.0, StatusCode::BAD_REQUEST, "{bad}");
    }
    assert_eq!(
        get("/compare?base=missing-branch".into()).await.0,
        StatusCode::NOT_FOUND
    );

    // Authorization and unknown repositories.
    assert_eq!(
        app.clone()
            .oneshot(request(&format!("{base}/compare?base=main"), None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.clone()
            .oneshot(request(
                "/api/v1/repositories/repo_missing/compare?base=main",
                Some(READ_ONLY_TOKEN)
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn submodule_api_lists_where_each_stands_and_updates_them_as_tasks() {
    // Recent Git refuses to clone a local path for a submodule unless told it is fine.
    std::env::set_var("GIT_CONFIG_COUNT", "1");
    std::env::set_var("GIT_CONFIG_KEY_0", "protocol.file.allow");
    std::env::set_var("GIT_CONFIG_VALUE_0", "always");
    let directory = tempfile::tempdir().unwrap();
    let run = |root: &std::path::Path, args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    let configure = |root: &std::path::Path| {
        run(root, &["config", "user.name", "GitCrest Test"]);
        run(
            root,
            &["config", "user.email", "gitcrest-test@example.invalid"],
        );
    };
    let inner = directory.path().join("inner");
    std::fs::create_dir(&inner).unwrap();
    run(&inner, &["init", "--quiet", "--initial-branch=main"]);
    configure(&inner);
    std::fs::write(inner.join("lib.txt"), "one\n").unwrap();
    run(&inner, &["add", "."]);
    run(&inner, &["commit", "--quiet", "-m", "inner one"]);
    let first = run(&inner, &["rev-parse", "HEAD"]);
    std::fs::write(inner.join("lib.txt"), "two\n").unwrap();
    run(&inner, &["commit", "--quiet", "-am", "inner two"]);
    let second = run(&inner, &["rev-parse", "HEAD"]);

    let outer = directory.path().join("outer");
    std::fs::create_dir(&outer).unwrap();
    run(&outer, &["init", "--quiet", "--initial-branch=main"]);
    configure(&outer);
    std::fs::write(outer.join("readme.txt"), "outer\n").unwrap();
    run(&outer, &["add", "."]);
    run(&outer, &["commit", "--quiet", "-m", "outer"]);
    run(
        &outer,
        &[
            "submodule",
            "add",
            "--quiet",
            inner.to_str().unwrap(),
            "libs/inner",
        ],
    );
    run(&outer, &["commit", "--quiet", "-m", "add the submodule"]);
    let clone = directory.path().join("clone");
    run(
        directory.path(),
        &[
            "clone",
            "--quiet",
            outer.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );

    let app = test_app(None);
    let open = |path: std::path::PathBuf| {
        let app = app.clone();
        async move {
            let opened = app
                .oneshot(json_request(
                    Method::POST,
                    "/api/v1/repositories",
                    &serde_json::json!({ "path": path }).to_string(),
                ))
                .await
                .unwrap();
            let body = to_bytes(opened.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()["repoId"]
                .as_str()
                .unwrap()
                .to_owned()
        }
    };
    let outer_id = open(outer.clone()).await;
    let clone_id = open(clone.clone()).await;
    let list = |repo_id: String| {
        let app = app.clone();
        async move {
            let response = app
                .oneshot(request(
                    &format!("/api/v1/repositories/{repo_id}/submodules"),
                    Some(READ_ONLY_TOKEN),
                ))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };
    let update = |repo_id: String, body: serde_json::Value| {
        let app = app.clone();
        async move {
            let response = app
                .oneshot(json_request(
                    Method::POST,
                    &format!("/api/v1/repositories/{repo_id}/submodules/update"),
                    &body.to_string(),
                ))
                .await
                .unwrap();
            let status = response.status();
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            (
                status,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default(),
            )
        }
    };

    // The recorded, committed and checked-out commits of a submodule that is where it should be.
    let (status, listed) = list(outer_id.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let item = &listed["items"][0];
    assert_eq!(listed["items"].as_array().unwrap().len(), 1);
    assert_eq!(item["path"], "libs/inner");
    assert_eq!(item["recordedOid"], second);
    assert_eq!(item["committedOid"], second);
    assert_eq!(item["checkedOutOid"], second);
    assert_eq!(item["state"], "upToDate");
    assert!(item["url"].as_str().unwrap().contains("inner"));

    // A checkout that moved away from the recorded commit is out of date, and an update restores it.
    run(&outer.join("libs/inner"), &["checkout", "--quiet", &first]);
    let (_, moved) = list(outer_id.clone()).await;
    assert_eq!(moved["items"][0]["state"], "outOfDate");
    assert_eq!(moved["items"][0]["checkedOutOid"], first);
    assert_eq!(moved["items"][0]["recordedOid"], second);
    let (status, task) = update(
        outer_id.clone(),
        serde_json::json!({ "paths": ["libs/inner"] }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let finished = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(finished["status"], "succeeded", "{finished}");
    let (_, restored) = list(outer_id.clone()).await;
    assert_eq!(restored["items"][0]["state"], "upToDate");
    assert_eq!(restored["items"][0]["checkedOutOid"], second);

    // A fresh clone has not initialized it: only an initializing update clones it.
    let (_, fresh) = list(clone_id.clone()).await;
    assert_eq!(fresh["items"][0]["state"], "uninitialized");
    assert!(fresh["items"][0]["checkedOutOid"].is_null());
    assert_eq!(
        update(clone_id.clone(), serde_json::json!({})).await.0,
        StatusCode::BAD_REQUEST
    );
    let (status, task) = update(clone_id.clone(), serde_json::json!({ "init": true })).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let finished = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(finished["status"], "succeeded", "{finished}");
    let (_, initialized) = list(clone_id.clone()).await;
    assert_eq!(initialized["items"][0]["state"], "upToDate");
    assert_eq!(initialized["items"][0]["checkedOutOid"], second);
    // The checkout is a repository of its own that can be opened with its own id.
    let nested_id = open(clone.join("libs/inner")).await;
    assert_ne!(nested_id, clone_id);

    // Only declared submodule paths reach Git; unknown repositories, missing rights and bad bodies fail.
    for body in [
        serde_json::json!({ "paths": ["readme.txt"] }),
        serde_json::json!({ "paths": ["../outside"] }),
        serde_json::json!({ "paths": ["--help"] }),
        serde_json::json!({ "bogus": true }),
    ] {
        assert_eq!(
            update(outer_id.clone(), body.clone()).await.0,
            StatusCode::BAD_REQUEST,
            "{body}"
        );
    }
    assert_eq!(
        update("repo_missing".into(), serde_json::json!({ "init": true }))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(list("repo_missing".into()).await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        app.clone()
            .oneshot(request(
                &format!("/api/v1/repositories/{outer_id}/submodules"),
                None
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.clone()
            .oneshot(json_request_with_token(
                Method::POST,
                &format!("/api/v1/repositories/{outer_id}/submodules/update"),
                "{}",
                READ_ONLY_TOKEN
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    // A repository with no submodules lists none.
    assert_eq!(
        list(open(inner.clone()).await).await.1["items"],
        serde_json::json!([])
    );
}

async fn json_body(response: Response) -> serde_json::Value {
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

fn pipeline_rule_json(rule_id: &str, targets: &[&str], confirmation: &str) -> serde_json::Value {
    serde_json::json!({
        "ruleId": rule_id,
        "name": "Promote feature",
        "enabled": true,
        "trigger": { "kind": "afterPush", "branchPattern": "feature/*" },
        "targets": targets
            .iter()
            .map(|branch| serde_json::json!({ "branch": branch, "remote": "origin" }))
            .collect::<Vec<_>>(),
        "mergeMode": "noFastForward",
        "commitMessageTemplate": "Merge branch '{source}' into {target}",
        "pushAfterMerge": true,
        "onConflict": "openResolver",
        "afterConflictResolved": "continue",
        "confirmation": confirmation,
    })
}

#[tokio::test]
async fn pipeline_settings_and_rules_api_validates_persists_and_resolves_overrides() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("pipeline-repo");
    std::fs::create_dir(&root).unwrap();
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["init", "--quiet"])
        .output()
        .unwrap();
    assert!(output.status.success());

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let repo_id = json_body(opened).await["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let app_uri = "/api/v1/settings/pipelines";
    let settings_uri = format!("/api/v1/repositories/{repo_id}/pipelines/settings");
    let rules_uri = format!("/api/v1/repositories/{repo_id}/pipelines/rules");

    // 401 without a token, 403 for a read-only token on writes.
    for uri in [app_uri, settings_uri.as_str(), rules_uri.as_str()] {
        let unauthorized = app.clone().oneshot(request(uri, None)).await.unwrap();
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED, "{uri}");
        let forbidden = app
            .clone()
            .oneshot(json_request_with_token(
                Method::PUT,
                uri,
                "{}",
                READ_ONLY_TOKEN,
            ))
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN, "{uri}");
    }

    // 404 for an unknown repository.
    for suffix in ["settings", "rules"] {
        let missing = app
            .clone()
            .oneshot(request(
                &format!("/api/v1/repositories/repo_missing/pipelines/{suffix}"),
                Some(READ_ONLY_TOKEN),
            ))
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND, "{suffix}");
    }

    // App defaults, then overrides win in the effective values.
    let defaults = json_body(
        app.clone()
            .oneshot(request(app_uri, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(defaults["executionMode"], "temporaryWorktree");
    assert_eq!(defaults["inPlaceDirtyPolicy"], "shelve");
    let invalid_mode = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            app_uri,
            &serde_json::json!({ "executionMode": "rebase", "inPlaceDirtyPolicy": "shelve" })
                .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(invalid_mode.status(), StatusCode::BAD_REQUEST);
    let saved = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            app_uri,
            &serde_json::json!({ "executionMode": "switchInPlace", "inPlaceDirtyPolicy": "refuse" })
                .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::OK);

    let inherited = json_body(
        app.clone()
            .oneshot(request(&settings_uri, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert!(inherited["executionMode"].is_null());
    assert_eq!(inherited["effectiveExecutionMode"], "switchInPlace");
    let overridden = json_body(
        app.clone()
            .oneshot(json_request(
                Method::PUT,
                &settings_uri,
                &serde_json::json!({ "executionMode": "temporaryWorktree" }).to_string(),
            ))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(overridden["executionMode"], "temporaryWorktree");
    assert_eq!(overridden["effectiveExecutionMode"], "temporaryWorktree");
    assert_eq!(overridden["effectiveInPlaceDirtyPolicy"], "refuse");
    let unknown_field = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &settings_uri,
            &serde_json::json!({ "executionMode": null, "other": 1 }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(unknown_field.status(), StatusCode::BAD_REQUEST);

    // Rules: validation failures are 400 and change nothing.
    let mut invalid_bodies = vec![
        serde_json::json!({ "rules": [pipeline_rule_json("r1", &[], "ask")] }),
        serde_json::json!({ "rules": [pipeline_rule_json("r1", &["uat", "uat"], "ask")] }),
        serde_json::json!({ "rules": [pipeline_rule_json("r1", &["feature/x"], "ask")] }),
        serde_json::json!({ "rules": [
            pipeline_rule_json("r1", &["uat"], "ask"),
            pipeline_rule_json("r1", &["dev"], "ask"),
        ] }),
        serde_json::json!({ "rules": "nope" }),
    ];
    let mut bad_template = pipeline_rule_json("r1", &["uat"], "ask");
    bad_template["commitMessageTemplate"] = serde_json::json!("Merge {branch}");
    invalid_bodies.push(serde_json::json!({ "rules": [bad_template] }));
    for body in invalid_bodies {
        let response = app
            .clone()
            .oneshot(json_request(Method::PUT, &rules_uri, &body.to_string()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{body}");
    }
    let empty = json_body(
        app.clone()
            .oneshot(request(&rules_uri, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(empty["rules"], serde_json::json!([]));

    // A valid list round-trips in order, and a protected target is forced to ask.
    let body = serde_json::json!({ "rules": [
        pipeline_rule_json("r1", &["uat", "dev"], "auto"),
        pipeline_rule_json("r2", &["main"], "auto"),
    ] });
    let written = app
        .clone()
        .oneshot(json_request(Method::PUT, &rules_uri, &body.to_string()))
        .await
        .unwrap();
    assert_eq!(written.status(), StatusCode::OK);
    let written = json_body(written).await;
    assert_eq!(written["rules"][0]["confirmation"], "auto");
    assert_eq!(written["rules"][1]["confirmation"], "ask");
    let read_back = json_body(
        app.clone()
            .oneshot(request(&rules_uri, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(read_back, written);
    assert_eq!(read_back["rules"][0]["ruleId"], "r1");
}

#[tokio::test]
async fn global_pipeline_rules_api_keeps_project_scopes_and_permissions_separate() {
    let app = test_app(None);
    let global_uri = "/api/v1/settings/pipelines/rules";
    assert_eq!(
        app.clone()
            .oneshot(request(global_uri, None))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.clone()
            .oneshot(json_request_with_token(
                Method::PUT,
                global_uri,
                "{\"rules\":[]}",
                READ_ONLY_TOKEN
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    let global = pipeline_rule_json("global", &["uat"], "auto");
    let response = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            global_uri,
            &serde_json::json!({"rules": [global]}).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json_body(response).await["rules"][0]["ruleId"], "global");
    let directory = tempfile::tempdir().unwrap();
    let mut ids = Vec::new();
    for name in ["a", "b"] {
        let root = directory.path().join(name);
        std::fs::create_dir(&root).unwrap();
        git_output(&root, &["init", "--quiet"]);
        let response = app
            .clone()
            .oneshot(json_request(
                Method::POST,
                "/api/v1/repositories",
                &serde_json::json!({"path": root}).to_string(),
            ))
            .await
            .unwrap();
        ids.push(
            json_body(response).await["repoId"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
    }
    let project_uri = format!("/api/v1/repositories/{}/pipelines/rules", ids[0]);
    let local = pipeline_rule_json("project", &["dev"], "auto");
    let response = app
        .clone()
        .oneshot(json_request(
            Method::PUT,
            &project_uri,
            &serde_json::json!({"rules": [local]}).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    for (index, id) in ids.iter().enumerate() {
        let response = app
            .clone()
            .oneshot(request(
                &format!("/api/v1/repositories/{id}/pipelines/rules/effective"),
                Some(READ_ONLY_TOKEN),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let effective = json_body(response).await;
        assert_eq!(
            effective["rules"].as_array().unwrap().len(),
            if index == 0 { 2 } else { 1 }
        );
        assert_eq!(effective["rules"][0]["ruleId"], "global");
    }
    // Reading global rules and exporting project rules never mixes scopes.
    let globals = json_body(
        app.clone()
            .oneshot(request(global_uri, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(globals["rules"].as_array().unwrap().len(), 1);
    let exported = json_body(
        app.clone()
            .oneshot(request(
                &format!("{project_uri}/export"),
                Some(READ_ONLY_TOKEN),
            ))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(exported["rules"][0]["ruleId"], "project");
    assert_eq!(exported["rules"].as_array().unwrap().len(), 1);
}

fn test_pipelines(
    repositories: &RepositoryManager,
) -> Arc<features::pipelines::service::PipelineService> {
    Arc::new(features::pipelines::service::PipelineService::new(
        Arc::new(repositories.store()),
        Arc::new(repositories.store()),
        Arc::new(features::pipelines::ephemeral::EphemeralContexts::default()),
        EventBus::default(),
        std::env::temp_dir().join("gitcrest-test-pipelines"),
        TaskService::default(),
        repositories.target_reader(),
        GitCommandService::default(),
    ))
}

#[tokio::test]
async fn pipeline_run_api_validates_requests_and_reports_run_state() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("pipeline-run-repo");
    std::fs::create_dir(&root).unwrap();
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["init", "--quiet"])
        .output()
        .unwrap();
    assert!(output.status.success());

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let repo_id = json_body(opened).await["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let runs_uri = format!("/api/v1/repositories/{repo_id}/pipelines/runs");
    let rules_uri = format!("/api/v1/repositories/{repo_id}/pipelines/rules");
    let oid = "a".repeat(40);

    let unauthorized = app.clone().oneshot(request(&runs_uri, None)).await.unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
    let forbidden = app
        .clone()
        .oneshot(json_request_with_token(
            Method::POST,
            &runs_uri,
            "{}",
            READ_ONLY_TOKEN,
        ))
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    let missing_repo = app
        .clone()
        .oneshot(request(
            "/api/v1/repositories/repo_missing/pipelines/runs",
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(missing_repo.status(), StatusCode::NOT_FOUND);

    // 400: neither a runId nor a complete manual request, or both mixed.
    for body in [
        serde_json::json!({}),
        serde_json::json!({ "ruleId": "r1" }),
        serde_json::json!({ "runId": "x", "ruleId": "r1", "sourceBranch": "b", "sourceOid": oid }),
        serde_json::json!({ "unknown": true }),
    ] {
        let response = app
            .clone()
            .oneshot(json_request(Method::POST, &runs_uri, &body.to_string()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{body}");
    }
    let bad_limit = app
        .clone()
        .oneshot(request(
            &format!("{runs_uri}?limit=abc"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(bad_limit.status(), StatusCode::BAD_REQUEST);

    // 404: unknown rule and unknown run.
    let manual = |rule_id: &str, oid: &str| serde_json::json!({ "ruleId": rule_id, "sourceBranch": "feature/1", "sourceOid": oid });
    let no_rule = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &runs_uri,
            &manual("r1", &oid).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(no_rule).await,
        (StatusCode::NOT_FOUND, "PIPELINE_RULE_NOT_FOUND".into())
    );
    let no_run = app
        .clone()
        .oneshot(request(
            &format!("{runs_uri}/missing"),
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(
        error_code(no_run).await,
        (StatusCode::NOT_FOUND, "PIPELINE_RUN_NOT_FOUND".into())
    );
    let no_run_action = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("{runs_uri}/missing/actions"),
            &serde_json::json!({ "action": "stop" }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(no_run_action.status(), StatusCode::NOT_FOUND);

    // A manual run is accepted; with no remote it ends failed, and actions then conflict.
    let rules = serde_json::json!({ "rules": [pipeline_rule_json("r1", &["uat"], "auto")] });
    let saved = app
        .clone()
        .oneshot(json_request(Method::PUT, &rules_uri, &rules.to_string()))
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    let bad_oid = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &runs_uri,
            &manual("r1", "short").to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(bad_oid.status(), StatusCode::BAD_REQUEST);
    let accepted = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &runs_uri,
            &manual("r1", &oid).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let run = json_body(accepted).await;
    let run_id = run["runId"].as_str().unwrap().to_owned();
    assert_eq!(run["ruleId"], "r1");
    assert_eq!(run["sourceBranch"], "feature/1");
    assert_eq!(run["steps"][0]["targetBranch"], "uat");

    let run_uri = format!("{runs_uri}/{run_id}");
    let mut status = String::new();
    for _ in 0..100 {
        let current = json_body(
            app.clone()
                .oneshot(request(&run_uri, Some(READ_ONLY_TOKEN)))
                .await
                .unwrap(),
        )
        .await;
        status = current["status"].as_str().unwrap().to_owned();
        if status == "failed" {
            assert_eq!(current["steps"][0]["state"], "failed");
            assert!(current["steps"][0]["message"].is_string());
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(status, "failed");
    let listed = json_body(
        app.clone()
            .oneshot(request(&runs_uri, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(listed["runs"][0]["runId"], run_id);
    for action in ["resume", "skipTarget", "stop"] {
        let response = app
            .clone()
            .oneshot(json_request(
                Method::POST,
                &format!("{run_uri}/actions"),
                &serde_json::json!({ "action": action }).to_string(),
            ))
            .await
            .unwrap();
        assert_eq!(
            error_code(response).await,
            (StatusCode::CONFLICT, "PIPELINE_RUN_CONFLICT".into()),
            "{action}"
        );
    }
    let bad_action = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("{run_uri}/actions"),
            &serde_json::json!({ "action": "explode" }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(bad_action.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn pipeline_rules_sharing_api_exports_reviews_and_applies_imports() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("pipeline-share-repo");
    std::fs::create_dir(&root).unwrap();
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["init", "--quiet"])
        .output()
        .unwrap();
    assert!(output.status.success());

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let repo_id = json_body(opened).await["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    let base = format!("/api/v1/repositories/{repo_id}/pipelines/rules");
    let export_uri = format!("{base}/export");
    let import_uri = format!("{base}/import");

    // 401, 403 and 404.
    let unauthorized = app
        .clone()
        .oneshot(request(&export_uri, None))
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
    for (method, uri) in [(Method::POST, &export_uri), (Method::POST, &import_uri)] {
        let forbidden = app
            .clone()
            .oneshot(json_request_with_token(method, uri, "{}", READ_ONLY_TOKEN))
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN, "{uri}");
    }
    let missing = app
        .clone()
        .oneshot(request(
            "/api/v1/repositories/repo_missing/pipelines/rules/export",
            Some(READ_ONLY_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    let missing_import = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories/repo_missing/pipelines/rules/import",
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(missing_import.status(), StatusCode::NOT_FOUND);

    // Nothing to import yet: the repository has no rules file.
    let no_file = app
        .clone()
        .oneshot(json_request(Method::POST, &import_uri, "{}"))
        .await
        .unwrap();
    assert_eq!(
        error_code(no_file).await,
        (StatusCode::NOT_FOUND, "REPOSITORY_FILE_NOT_FOUND".into())
    );

    // An empty export, then export real rules to the file.
    let empty = json_body(
        app.clone()
            .oneshot(request(&export_uri, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(
        empty,
        serde_json::json!({ "schemaVersion": 1, "rules": [] })
    );
    let rules = serde_json::json!({ "rules": [
        pipeline_rule_json("r1", &["uat", "dev"], "auto"),
        pipeline_rule_json("r2", &["main"], "auto"),
    ] });
    app.clone()
        .oneshot(json_request(Method::PUT, &base, &rules.to_string()))
        .await
        .unwrap();
    let written = app
        .clone()
        .oneshot(json_request(Method::POST, &export_uri, "{}"))
        .await
        .unwrap();
    assert_eq!(written.status(), StatusCode::OK);
    let written = json_body(written).await;
    assert_eq!(written["path"], ".gitcrest/pipelines.json");
    assert_eq!(written["document"]["rules"].as_array().unwrap().len(), 2);
    let file = root.join(".gitcrest/pipelines.json");
    let on_disk: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(on_disk, written["document"]);
    assert!(!root.join(".gitcrest/pipelines.json.tmp").exists());

    // Reviewing an import changes nothing; every imported rule asks and clashing ids are renumbered.
    let review = json_body(
        app.clone()
            .oneshot(json_request(Method::POST, &import_uri, "{}"))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(review["applied"], false);
    assert_eq!(review["imported"].as_array().unwrap().len(), 2);
    assert!(review["imported"]
        .as_array()
        .unwrap()
        .iter()
        .all(|rule| rule["confirmation"] == "ask"));
    let imported_ids: Vec<_> = review["imported"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["ruleId"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(imported_ids, ["r_03", "r_04"]);
    assert_eq!(review["rules"].as_array().unwrap().len(), 4);
    let unchanged = json_body(
        app.clone()
            .oneshot(request(&base, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(unchanged["rules"].as_array().unwrap().len(), 2);
    assert_eq!(unchanged["rules"][0]["confirmation"], "auto");

    // Applying saves them after the existing rules.
    let applied = json_body(
        app.clone()
            .oneshot(json_request(
                Method::POST,
                &import_uri,
                &serde_json::json!({ "apply": true }).to_string(),
            ))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(applied["applied"], true);
    let saved = json_body(
        app.clone()
            .oneshot(request(&base, Some(READ_ONLY_TOKEN)))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(saved["rules"].as_array().unwrap().len(), 4);
    assert_eq!(saved["rules"][0]["confirmation"], "auto");
    assert_eq!(saved["rules"][2]["confirmation"], "ask");
    assert_eq!(saved["rules"][3]["targets"][0]["branch"], "main");

    // A malformed file and an invalid inline document are 400s.
    std::fs::write(&file, "{ definitely not json").unwrap();
    let malformed = app
        .clone()
        .oneshot(json_request(Method::POST, &import_uri, "{}"))
        .await
        .unwrap();
    assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
    let mut bad_rule = pipeline_rule_json("bad", &["uat"], "ask");
    bad_rule["targets"] = serde_json::json!([]);
    for body in [
        serde_json::json!({ "document": { "schemaVersion": 1, "rules": [bad_rule] } }),
        serde_json::json!({ "document": { "schemaVersion": 7, "rules": [] } }),
        serde_json::json!({ "document": { "rules": [] } }),
        serde_json::json!({ "unknown": true }),
    ] {
        let response = app
            .clone()
            .oneshot(json_request(Method::POST, &import_uri, &body.to_string()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{body}");
    }

    // Writing the file fails with 409 when .gitcrest is not a plain folder.
    std::fs::remove_dir_all(root.join(".gitcrest")).unwrap();
    std::fs::write(root.join(".gitcrest"), "a file in the way").unwrap();
    let blocked = app
        .clone()
        .oneshot(json_request(Method::POST, &export_uri, "{}"))
        .await
        .unwrap();
    assert_eq!(blocked.status(), StatusCode::CONFLICT);
}

async fn init_selection_commit_repo() -> (tempfile::TempDir, std::path::PathBuf, Router, String) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("repo");
    std::fs::create_dir(&root).unwrap();
    for args in [
        &["init"][..],
        &["config", "user.name", "GitCrest Test"][..],
        &["config", "user.email", "test@gitcrest.local"][..],
        &["config", "core.autocrlf", "false"][..],
    ] {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success());
    }
    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let repo_id = json_body(opened).await["repoId"]
        .as_str()
        .unwrap()
        .to_owned();
    (temp, root, app, repo_id)
}

#[tokio::test]
async fn selection_commit_matrix_protects_unselected_index_and_reconciles_working_tree() {
    let (_temp, root, app, repo_id) = init_selection_commit_repo().await;
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    };

    // Seed initial commit with A, B, C, D, P_idx, P_wt, del_wt.txt
    std::fs::write(root.join("a.txt"), "a-base\n").unwrap();
    std::fs::write(root.join("b.txt"), "b-base\n").unwrap();
    std::fs::write(root.join("c.txt"), "c-base\n").unwrap();
    std::fs::write(root.join("d.txt"), "d-base\n").unwrap();
    std::fs::write(root.join("partial_idx.txt"), "p1-base\n").unwrap();
    std::fs::write(root.join("partial_wt.txt"), "p2-base\n").unwrap();
    std::fs::write(root.join("del_wt.txt"), "bye\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "-m", "base"]);
    let base_head = git_output(&root, &["rev-parse", "HEAD"]).trim().to_owned();

    // A: unstaged modified (selected workingTree)
    std::fs::write(root.join("a.txt"), "a-worktree\n").unwrap();
    // B: staged modified (selected index)
    std::fs::write(root.join("b.txt"), "b-staged\n").unwrap();
    git(&["add", "b.txt"]);
    // C: staged modified (UNSELECTED - must remain staged and NOT enter commit)
    std::fs::write(root.join("c.txt"), "c-staged\n").unwrap();
    git(&["add", "c.txt"]);
    // D: unstaged modified (UNSELECTED - must remain unstaged and NOT enter commit)
    std::fs::write(root.join("d.txt"), "d-worktree\n").unwrap();
    // U: untracked with unicode + spaces + brackets (selected workingTree)
    std::fs::create_dir_all(root.join("目录")).unwrap();
    let unicode_path = "目录/hello world [1].txt";
    std::fs::write(root.join(unicode_path), "line1\r\nline2\r\n").unwrap();
    // P_idx: partially staged, selected source=index -> only staged content enters commit
    std::fs::write(root.join("partial_idx.txt"), "p1-staged\n").unwrap();
    git(&["add", "partial_idx.txt"]);
    std::fs::write(root.join("partial_idx.txt"), "p1-worktree\n").unwrap();
    // P_wt: partially staged, selected source=workingTree -> full worktree enters commit
    std::fs::write(root.join("partial_wt.txt"), "p2-staged\n").unwrap();
    git(&["add", "partial_wt.txt"]);
    std::fs::write(root.join("partial_wt.txt"), "p2-worktree\n").unwrap();
    // del_wt.txt: deleted in workingTree (selected workingTree)
    std::fs::remove_file(root.join("del_wt.txt")).unwrap();

    let payload = serde_json::json!({
        "message": "feat: selective commit matrix",
        "signOff": true,
        "intent": {
            "mode": "selection",
            "expectedHead": base_head,
            "requestId": "req-matrix-1",
            "files": [
                { "path": "a.txt", "source": "workingTree", "kind": "whole" },
                { "path": "b.txt", "source": "index", "kind": "whole" },
                { "path": unicode_path, "source": "workingTree", "kind": "whole" },
                { "path": "partial_idx.txt", "source": "index", "kind": "whole" },
                { "path": "partial_wt.txt", "source": "workingTree", "kind": "whole" },
                { "path": "del_wt.txt", "source": "workingTree", "kind": "whole" }
            ]
        }
    });

    // Submit once
    let response = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/commits"),
            &payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let task = json_body(response).await;
    let task_id = task["taskId"].as_str().unwrap().to_owned();

    // Duplicate requestId with identical payload deduplicates to the exact same taskId
    let dup_response = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/commits"),
            &payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(dup_response.status(), StatusCode::ACCEPTED);
    let dup_task = json_body(dup_response).await;
    assert_eq!(dup_task["taskId"].as_str().unwrap(), task_id);

    // Same requestId with different payload is rejected with 409
    let conflict_payload = serde_json::json!({
        "message": "different message",
        "intent": {
            "mode": "selection",
            "requestId": "req-matrix-1",
            "files": [{ "path": "a.txt", "source": "workingTree", "kind": "whole" }]
        }
    });
    let conflict_response = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/commits"),
            &conflict_payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(conflict_response.status(), StatusCode::CONFLICT);

    let completed = wait_for_task(&app, &task_id).await;
    assert_eq!(completed["status"], "succeeded", "{completed}");

    // Verify commit tree oracle
    assert_eq!(git_output(&root, &["show", "HEAD:a.txt"]), "a-worktree\n");
    assert_eq!(git_output(&root, &["show", "HEAD:b.txt"]), "b-staged\n");
    assert_eq!(git_output(&root, &["show", "HEAD:c.txt"]), "c-base\n");
    assert_eq!(git_output(&root, &["show", "HEAD:d.txt"]), "d-base\n");
    assert_eq!(
        git_output(&root, &["show", &format!("HEAD:{unicode_path}")]),
        "line1\r\nline2\r\n"
    );
    assert_eq!(
        git_output(&root, &["show", "HEAD:partial_idx.txt"]),
        "p1-staged\n"
    );
    assert_eq!(
        git_output(&root, &["show", "HEAD:partial_wt.txt"]),
        "p2-worktree\n"
    );
    assert!(
        !std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["cat-file", "-e", "HEAD:del_wt.txt"])
            .status()
            .unwrap()
            .success(),
        "del_wt.txt should be deleted in HEAD"
    );
    assert!(git_output(&root, &["log", "-1", "--format=%B"]).contains("Signed-off-by:"));

    // Verify real index & working tree oracle after reconciliation
    let status = features::status::read(repo_id.clone(), &root)
        .await
        .unwrap();
    let by_path: std::collections::HashMap<_, _> =
        status.files.iter().map(|f| (f.path.as_str(), f)).collect();

    // A, B, U, partial_wt, del_wt should all be completely clean!
    assert!(
        !by_path.contains_key("a.txt"),
        "a.txt should be clean: {by_path:?}"
    );
    assert!(
        !by_path.contains_key("b.txt"),
        "b.txt should be clean: {by_path:?}"
    );
    assert!(
        !by_path.contains_key(unicode_path),
        "unicode file should be clean"
    );
    assert!(
        !by_path.contains_key("partial_wt.txt"),
        "partial_wt.txt should be clean"
    );
    assert!(
        !by_path.contains_key("del_wt.txt"),
        "del_wt.txt should be clean"
    );

    // C must STILL be staged with its exact staged content!
    let c_entry = by_path.get("c.txt").expect("c.txt must remain staged");
    assert!(c_entry
        .categories
        .contains(&crate::domain::status::ChangeCategory::Staged));
    assert_eq!(git_output(&root, &["show", ":c.txt"]), "c-staged\n");

    // D must STILL be unstaged with its exact working tree content!
    let d_entry = by_path.get("d.txt").expect("d.txt must remain unstaged");
    assert!(d_entry
        .categories
        .contains(&crate::domain::status::ChangeCategory::Unstaged));
    assert!(!d_entry
        .categories
        .contains(&crate::domain::status::ChangeCategory::Staged));
    assert_eq!(
        std::fs::read_to_string(root.join("d.txt")).unwrap(),
        "d-worktree\n"
    );

    // partial_idx.txt must remain unstaged with p1-worktree on disk and p1-staged in index/HEAD!
    let p1_entry = by_path
        .get("partial_idx.txt")
        .expect("partial_idx.txt must retain unstaged diff");
    assert!(p1_entry
        .categories
        .contains(&crate::domain::status::ChangeCategory::Unstaged));
    assert!(!p1_entry
        .categories
        .contains(&crate::domain::status::ChangeCategory::Staged));
    assert_eq!(
        std::fs::read_to_string(root.join("partial_idx.txt")).unwrap(),
        "p1-worktree\n"
    );

    // Message-only amend with empty files array succeeds and preserves C staged!
    let amend_payload = serde_json::json!({
        "message": "feat: amended selective commit",
        "amend": true,
        "intent": {
            "mode": "selection",
            "requestId": "req-amend-1",
            "files": []
        }
    });
    let amend_resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/commits"),
            &amend_payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(amend_resp.status(), StatusCode::ACCEPTED);
    let amend_task = json_body(amend_resp).await;
    let amend_done = wait_for_task(&app, amend_task["taskId"].as_str().unwrap()).await;
    assert_eq!(amend_done["status"], "succeeded", "{amend_done}");
    assert_eq!(
        git_output(&root, &["log", "-1", "--format=%s"]).trim(),
        "feat: amended selective commit"
    );
    assert_eq!(git_output(&root, &["show", ":c.txt"]), "c-staged\n");
}

#[tokio::test]
async fn selection_commit_unborn_head_hunks_and_hook_failure_preserve_index() {
    let (_temp, root, app, repo_id) = init_selection_commit_repo().await;
    std::fs::write(root.join("unborn.txt"), "hello unborn\n").unwrap();
    std::fs::write(root.join("kept_untracked.txt"), "keep me\n").unwrap();

    // 1. Unborn HEAD commit directly from workingTree (no manual stage)
    let unborn_payload = serde_json::json!({
        "message": "initial commit",
        "intent": {
            "mode": "selection",
            "expectedHead": null,
            "requestId": "req-unborn-1",
            "files": [{ "path": "unborn.txt", "source": "workingTree", "kind": "whole" }]
        }
    });
    let resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/commits"),
            &unborn_payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::ACCEPTED);
    let task = json_body(resp).await;
    let done = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(done["status"], "succeeded", "{done}");
    assert_eq!(
        git_output(&root, &["show", "HEAD:unborn.txt"]),
        "hello unborn\n"
    );
    let status = features::status::read(repo_id.clone(), &root)
        .await
        .unwrap();
    assert!(!status.files.iter().any(|f| f.path == "unborn.txt"));
    assert!(status.files.iter().any(|f| f.path == "kept_untracked.txt"));

    // 2. WorkingTree hunk commit + real index reconciliation
    std::fs::write(
        root.join("unborn.txt"),
        "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10\n",
    )
    .unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success());
    };
    git(&["add", "unborn.txt"]);
    git(&["commit", "-m", "ten lines"]);
    std::fs::write(
        root.join("unborn.txt"),
        "LINE1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nLINE10\n",
    )
    .unwrap();
    let wt_diff = json_body(
        app.clone()
            .oneshot(request(
                &format!("/api/v1/repositories/{repo_id}/diff?path=unborn.txt&scope=workingTree"),
                Some(WRITE_TOKEN),
            ))
            .await
            .unwrap(),
    )
    .await;
    let hunk_payload = serde_json::json!({
        "message": "commit first hunk only",
        "intent": {
            "mode": "selection",
            "requestId": "req-hunk-1",
            "files": [{
                "path": "unborn.txt",
                "source": "workingTree",
                "kind": "hunks",
                "revision": wt_diff["revision"],
                "selections": [{ "hunkIndex": 0 }]
            }]
        }
    });
    let resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/commits"),
            &hunk_payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::ACCEPTED);
    let task = json_body(resp).await;
    let done = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(done["status"], "succeeded", "{done}");
    let head_content = git_output(&root, &["show", "HEAD:unborn.txt"]);
    assert!(head_content.starts_with("LINE1\n"));
    assert!(head_content.ends_with("line10\n"));
    // Real index matches HEAD; only LINE10 remains unstaged!
    assert_eq!(git_output(&root, &["show", ":unborn.txt"]), head_content);
    let status = features::status::read(repo_id.clone(), &root)
        .await
        .unwrap();
    let entry = status
        .files
        .iter()
        .find(|f| f.path == "unborn.txt")
        .unwrap();
    assert!(!entry
        .categories
        .contains(&crate::domain::status::ChangeCategory::Staged));
    assert!(entry
        .categories
        .contains(&crate::domain::status::ChangeCategory::Unstaged));

    // 3. Stale expectedHead fails without moving HEAD or touching staged files
    std::fs::write(root.join("staged_keep.txt"), "keep staged\n").unwrap();
    git(&["add", "staged_keep.txt"]);
    let head_before = git_output(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let stale_payload = serde_json::json!({
        "message": "should fail stale head",
        "intent": {
            "mode": "selection",
            "expectedHead": "0".repeat(40),
            "requestId": "req-stale-head",
            "files": [{ "path": "unborn.txt", "source": "workingTree", "kind": "whole" }]
        }
    });
    let resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/commits"),
            &stale_payload.to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::ACCEPTED);
    let task = json_body(resp).await;
    let failed = wait_for_task(&app, task["taskId"].as_str().unwrap()).await;
    assert_eq!(failed["status"], "failed");
    assert_eq!(
        git_output(&root, &["rev-parse", "HEAD"]).trim(),
        head_before
    );
    assert_eq!(
        git_output(&root, &["show", ":staged_keep.txt"]),
        "keep staged\n"
    );
}

#[tokio::test]
async fn history_commit_actions_enforce_branch_identity_merge_commit_guard_and_empty_apply() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("history-commit-actions-repo");
    std::fs::create_dir(&root).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };

    git(&["init", "--quiet", "--initial-branch=dev"]);
    git(&["config", "user.name", "History Actions Test"]);
    git(&["config", "user.email", "history-actions@example.invalid"]);
    std::fs::write(root.join("base.txt"), "base\n").unwrap();
    git(&["add", "base.txt"]);
    git(&["commit", "--quiet", "-m", "root commit"]);
    let root_oid = git(&["rev-parse", "HEAD"]);

    std::fs::write(root.join("feature_c.txt"), "feature c\n").unwrap();
    git(&["add", "feature_c.txt"]);
    git(&["commit", "--quiet", "-m", "add feature c"]);
    let commit_c = git(&["rev-parse", "HEAD"]);

    std::fs::write(root.join("other.txt"), "other\n").unwrap();
    git(&["add", "other.txt"]);
    git(&["commit", "--quiet", "-m", "add other"]);

    // Create a side branch with its own commit and also a merge commit for BE-05 / BE-12.
    git(&["checkout", "--quiet", "-b", "feature", &root_oid]);
    std::fs::write(root.join("side_only.txt"), "side only\n").unwrap();
    git(&["add", "side_only.txt"]);
    git(&["commit", "--quiet", "-m", "side only change"]);
    let feature_oid = git(&["rev-parse", "HEAD"]);

    git(&["checkout", "--quiet", "-b", "merge-source", &root_oid]);
    std::fs::write(root.join("merge_a.txt"), "a\n").unwrap();
    git(&["add", "merge_a.txt"]);
    git(&["commit", "--quiet", "-m", "merge side a"]);
    git(&["checkout", "--quiet", "-b", "merge-target", &root_oid]);
    std::fs::write(root.join("merge_b.txt"), "b\n").unwrap();
    git(&["add", "merge_b.txt"]);
    git(&["commit", "--quiet", "-m", "merge side b"]);
    git(&[
        "merge",
        "--quiet",
        "--no-ff",
        "merge-source",
        "-m",
        "merge a and b",
    ]);
    let merge_commit_oid = git(&["rev-parse", "HEAD"]);

    git(&["checkout", "--quiet", "dev"]);

    let app = test_app(None);
    let opened = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": root }).to_string(),
        ))
        .await
        .unwrap();
    let repo_id = json_body(opened).await["repoId"]
        .as_str()
        .unwrap()
        .to_owned();

    let preflight = |action: &str, target_oid: &str| {
        request(
            &format!(
                "/api/v1/repositories/{repo_id}/workflows/preflight?action={action}&targetOid={target_oid}"
            ),
            Some(WRITE_TOKEN),
        )
    };
    let start_with_identity =
        |action: &str, target_oid: &str, expected_head_oid: &str, full_ref: &str| {
            json_request(
                Method::POST,
                &format!("/api/v1/repositories/{repo_id}/workflows"),
                &serde_json::json!({
                    "action": action,
                    "targetOid": target_oid,
                    "expectedHeadOid": expected_head_oid,
                    "expectedHeadIdentity": { "kind": "branch", "fullRef": full_ref },
                })
                .to_string(),
            )
        };

    // BE-14: Root commit has 0 parents and is allowed for cherry-pick/revert preflight.
    let root_preview = json_body(
        app.clone()
            .oneshot(preflight("revert", &root_oid))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(root_preview["targetParentCount"], 0);
    assert_eq!(root_preview["requiresMainline"], false);
    assert_eq!(root_preview["canStart"], true);
    assert_eq!(root_preview["currentBranch"], "dev");
    assert_eq!(
        root_preview["headIdentity"],
        serde_json::json!({ "kind": "branch", "fullRef": "refs/heads/dev" })
    );

    // BE-12 & BE-13: Merge commit reports ordered parents, requires valid 1-based mainline, and executes with -m.
    for action in ["revert", "cherryPick"] {
        let preview = json_body(
            app.clone()
                .oneshot(preflight(action, &merge_commit_oid))
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(preview["targetParentCount"], 2);
        assert_eq!(preview["targetParents"].as_array().unwrap().len(), 2);
        assert_eq!(preview["targetParents"][0]["subject"], "merge side b");
        assert_eq!(preview["targetParents"][1]["subject"], "merge side a");
        assert_eq!(preview["requiresMainline"], true);
        assert_eq!(preview["canStart"], true);

        // Missing mainline -> 400 Bad Request
        let rejected = app
            .clone()
            .oneshot(start_with_identity(
                action,
                &merge_commit_oid,
                preview["headOid"].as_str().unwrap(),
                "refs/heads/dev",
            ))
            .await
            .unwrap();
        assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);

        // Out-of-range mainline (0 and 3) -> 400 Bad Request
        for invalid_mainline in [0u32, 3u32] {
            let resp = app
                .clone()
                .oneshot(json_request(
                    Method::POST,
                    &format!("/api/v1/repositories/{repo_id}/workflows"),
                    &serde_json::json!({
                        "action": action,
                        "targetOid": merge_commit_oid,
                        "expectedHeadOid": preview["headOid"],
                        "expectedHeadIdentity": { "kind": "branch", "fullRef": "refs/heads/dev" },
                        "mainline": invalid_mainline,
                    })
                    .to_string(),
                ))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }
    }

    // Mainline on a non-merge commit or merge action -> 400 Bad Request
    let normal_head = git(&["rev-parse", "HEAD"]);
    let normal_with_mainline = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows"),
            &serde_json::json!({
                "action": "cherryPick",
                "targetOid": feature_oid,
                "expectedHeadOid": normal_head,
                "expectedHeadIdentity": { "kind": "branch", "fullRef": "refs/heads/dev" },
                "mainline": 1,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(normal_with_mainline.status(), StatusCode::BAD_REQUEST);

    let merge_with_mainline = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows"),
            &serde_json::json!({
                "action": "merge",
                "targetOid": feature_oid,
                "expectedHeadOid": normal_head,
                "expectedHeadIdentity": { "kind": "branch", "fullRef": "refs/heads/dev" },
                "mainline": 1,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(merge_with_mainline.status(), StatusCode::BAD_REQUEST);

    // Cherry-pick merge commit with mainline=1 extracts changes from parent 2 (merge_a.txt), then revert it!
    let cp_merge_resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows"),
            &serde_json::json!({
                "action": "cherryPick",
                "targetOid": merge_commit_oid,
                "expectedHeadOid": normal_head,
                "expectedHeadIdentity": { "kind": "branch", "fullRef": "refs/heads/dev" },
                "mainline": 1,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(cp_merge_resp.status(), StatusCode::ACCEPTED);
    let cp_merge_id = json_body(cp_merge_resp).await["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let cp_merge_done = wait_for_task(&app, &cp_merge_id).await;
    assert_eq!(cp_merge_done["status"], "succeeded");
    assert!(root.join("merge_a.txt").exists());
    assert!(!root.join("merge_b.txt").exists());

    // Revert the merge commit with mainline=1 removes merge_a.txt again.
    let head_after_cp_merge = git(&["rev-parse", "HEAD"]);
    let rev_merge_resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows"),
            &serde_json::json!({
                "action": "revert",
                "targetOid": merge_commit_oid,
                "expectedHeadOid": head_after_cp_merge,
                "expectedHeadIdentity": { "kind": "branch", "fullRef": "refs/heads/dev" },
                "mainline": 1,
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(rev_merge_resp.status(), StatusCode::ACCEPTED);
    let rev_merge_id = json_body(rev_merge_resp).await["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let rev_merge_done = wait_for_task(&app, &rev_merge_id).await;
    assert_eq!(rev_merge_done["status"], "succeeded");
    assert!(!root.join("merge_a.txt").exists());

    // BE-01: Revert an old ancestor on the current branch (dev).
    let revert_preview = json_body(
        app.clone()
            .oneshot(preflight("revert", &commit_c))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(revert_preview["canStart"], true);
    let accepted = app
        .clone()
        .oneshot(start_with_identity(
            "revert",
            &commit_c,
            revert_preview["headOid"].as_str().unwrap(),
            "refs/heads/dev",
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let task_id = json_body(accepted).await["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let done = wait_for_task(&app, &task_id).await;
    assert_eq!(done["status"], "succeeded");
    assert!(!root.join("feature_c.txt").exists());

    // BE-02: Re-cherry-pick commit C on the same branch (dev) after revert -> restores feature_c.txt.
    let cp_preview = json_body(
        app.clone()
            .oneshot(preflight("cherryPick", &commit_c))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(cp_preview["canStart"], true);
    let accepted = app
        .clone()
        .oneshot(start_with_identity(
            "cherryPick",
            &commit_c,
            cp_preview["headOid"].as_str().unwrap(),
            "refs/heads/dev",
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let task_id = json_body(accepted).await["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let done = wait_for_task(&app, &task_id).await;
    assert_eq!(done["status"], "succeeded");
    assert_eq!(
        std::fs::read_to_string(root.join("feature_c.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "feature c\n"
    );

    // BE-03: Cherry-picking an already-applied commit pauses with clear empty-apply message (does not silently succeed).
    let head_before_empty = git(&["rev-parse", "HEAD"]);
    let empty_preview = json_body(
        app.clone()
            .oneshot(preflight("cherryPick", &commit_c))
            .await
            .unwrap(),
    )
    .await;
    let accepted = app
        .clone()
        .oneshot(start_with_identity(
            "cherryPick",
            &commit_c,
            empty_preview["headOid"].as_str().unwrap(),
            "refs/heads/dev",
        ))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let empty_task_id = json_body(accepted).await["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let empty_done = wait_for_task_status(&app, &empty_task_id, "waitingForInput").await;
    assert_eq!(empty_done["status"], "waitingForInput");
    assert_eq!(empty_done["failureCode"], "GIT_OPERATION_PAUSED");
    assert!(empty_done["message"]
        .as_str()
        .unwrap_or("")
        .contains("no changes to apply"));
    assert_eq!(git(&["rev-parse", "HEAD"]), head_before_empty);

    // Abort the paused empty cherry-pick via recovery so the repo is clean again.
    let rec_preview = json_body(
        app.clone()
            .oneshot(request(
                &format!(
                    "/api/v1/repositories/{repo_id}/workflows/recovery-preflight?taskId={empty_task_id}"
                ),
                Some(WRITE_TOKEN),
            ))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(rec_preview["canAbort"], true);
    let abort_resp = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            &format!("/api/v1/repositories/{repo_id}/workflows/recovery"),
            &serde_json::json!({
                "taskId": empty_task_id,
                "action": "abort",
                "expectedOperation": "cherryPick",
                "expectedHeadOid": rec_preview["headOid"],
                "expectedConflictedPaths": [],
            })
            .to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(abort_resp.status(), StatusCode::ACCEPTED);
    let abort_task_id = json_body(abort_resp).await["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let abort_done = wait_for_task(&app, &abort_task_id).await;
    assert_eq!(abort_done["status"], "succeeded");

    // BE-09: Same-OID branch switch between preflight and start is rejected with 412 WorkflowPreflightStale.
    let shared_oid = git(&["rev-parse", "HEAD"]);
    git(&["branch", "same-oid-twin", &shared_oid]);
    let twin_preview = json_body(
        app.clone()
            .oneshot(preflight("cherryPick", &feature_oid))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(twin_preview["headOid"], shared_oid);
    assert_eq!(twin_preview["headIdentity"]["fullRef"], "refs/heads/dev");
    git(&["checkout", "--quiet", "same-oid-twin"]);
    assert_eq!(git(&["rev-parse", "HEAD"]), shared_oid);
    let stale_resp = app
        .clone()
        .oneshot(start_with_identity(
            "cherryPick",
            &feature_oid,
            &shared_oid,
            "refs/heads/dev",
        ))
        .await
        .unwrap();
    assert_eq!(stale_resp.status(), StatusCode::PRECONDITION_FAILED);
    let stale_body = json_body(stale_resp).await;
    assert_eq!(stale_body["error"]["code"], "WORKFLOW_PREFLIGHT_STALE");
    assert_eq!(git(&["rev-parse", "dev"]), shared_oid);
    assert_eq!(git(&["rev-parse", "same-oid-twin"]), shared_oid);

    // BE-05: Switch back to dev and cherry-pick feature_oid; dev advances while feature ref stays unchanged.
    git(&["checkout", "--quiet", "dev"]);
    let dev_cp = app
        .clone()
        .oneshot(start_with_identity(
            "cherryPick",
            &feature_oid,
            &shared_oid,
            "refs/heads/dev",
        ))
        .await
        .unwrap();
    assert_eq!(dev_cp.status(), StatusCode::ACCEPTED);
    let dev_cp_id = json_body(dev_cp).await["taskId"]
        .as_str()
        .unwrap()
        .to_owned();
    let dev_cp_done = wait_for_task(&app, &dev_cp_id).await;
    assert_eq!(dev_cp_done["status"], "succeeded");
    assert_eq!(git(&["rev-parse", "feature"]), feature_oid);
    assert_ne!(git(&["rev-parse", "dev"]), shared_oid);
    assert!(root.join("side_only.txt").exists());

    // P1 Create Patch: root commit, normal commit, and merge commit (requires explicit parent).
    let root_patch_resp = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/{root_oid}/patch"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(root_patch_resp.status(), StatusCode::OK);
    let root_patch = json_body(root_patch_resp).await;
    assert!(root_patch["suggestedFilename"]
        .as_str()
        .unwrap()
        .ends_with(".patch"));
    assert!(root_patch["content"].as_str().unwrap().contains("base.txt"));

    let merge_patch_missing_parent = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/{merge_commit_oid}/patch"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(merge_patch_missing_parent.status(), StatusCode::BAD_REQUEST);

    let merge_patch_with_parent = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/commits/{merge_commit_oid}/patch?parent=1"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    assert_eq!(merge_patch_with_parent.status(), StatusCode::OK);
    let merge_patch = json_body(merge_patch_with_parent).await;
    assert!(merge_patch["content"]
        .as_str()
        .unwrap()
        .contains("merge_a.txt"));
}
