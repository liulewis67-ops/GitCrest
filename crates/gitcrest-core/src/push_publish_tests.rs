use super::*;

fn git_output(path: &std::path::Path, args: &[&str]) -> String {
    super::git_output(path, args).trim().to_owned()
}

async fn preview(app: &Router, repo_id: &str) -> serde_json::Value {
    let response = app
        .clone()
        .oneshot(request(
            &format!("/api/v1/repositories/{repo_id}/push-preflight"),
            Some(WRITE_TOKEN),
        ))
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    serde_json::from_slice(&body).unwrap()
}

async fn push(app: &Router, repo_id: &str, preview: &serde_json::Value) -> serde_json::Value {
    let response = app.clone().oneshot(json_request(
        Method::POST, &format!("/api/v1/repositories/{repo_id}/push"),
        &serde_json::json!({
            "expectedLocalOid": preview["localOid"], "expectedRemoteOid": preview["expectedRemoteOid"],
            "remoteName": preview["remoteName"], "remoteBranch": preview["remoteBranch"], "forceWithLease": false,
        }).to_string(),
    )).await.unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let task: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    wait_for_task(app, task["taskId"].as_str().unwrap()).await
}

#[tokio::test]
async fn push_publishes_a_local_branch_and_establishes_tracking_even_when_already_current() {
    let directory = tempfile::tempdir().unwrap();
    let local = directory.path().join("local");
    let bare = directory.path().join("remote.git");
    std::fs::create_dir(&local).unwrap();
    git_output(
        &local,
        &["init", "--quiet", "--initial-branch=feature/publish"],
    );
    git_output(&local, &["config", "user.name", "Publish Test"]);
    git_output(&local, &["config", "user.email", "publish@example.invalid"]);
    std::fs::write(local.join("seed.txt"), "seed\n").unwrap();
    git_output(&local, &["add", "."]);
    git_output(&local, &["commit", "--quiet", "-m", "seed"]);
    git_output(
        directory.path(),
        &["init", "--bare", "--quiet", bare.to_str().unwrap()],
    );
    git_output(&local, &["remote", "add", "origin", bare.to_str().unwrap()]);
    let app = test_app(None);
    let response = app
        .clone()
        .oneshot(json_request(
            Method::POST,
            "/api/v1/repositories",
            &serde_json::json!({ "path": local }).to_string(),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let repository: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    let repo_id = repository["repoId"].as_str().unwrap();
    let first = preview(&app, repo_id).await;
    assert_eq!(first["remoteName"], "origin");
    assert_eq!(first["remoteBranch"], "feature/publish");
    assert_eq!(first["expectedRemoteOid"], "");
    assert_eq!(first["setUpstream"], true);
    assert_eq!(first["ahead"], 1);
    assert_eq!(first["behind"], 0);
    assert_eq!(first["changedPaths"][0], "seed.txt");
    assert_eq!(first["commitsToPush"][0]["subject"], "seed");
    assert_eq!(push(&app, repo_id, &first).await["status"], "succeeded");
    let oid = git_output(&local, &["rev-parse", "HEAD"]);
    assert_eq!(
        git_output(&bare, &["rev-parse", "refs/heads/feature/publish"]),
        oid
    );
    assert_eq!(
        git_output(&local, &["rev-parse", "--abbrev-ref", "@{upstream}"]),
        "origin/feature/publish"
    );
    let current = preview(&app, repo_id).await;
    assert_eq!(current["ahead"], 0);
    assert_eq!(current["setUpstream"], false);

    git_output(&local, &["branch", "--unset-upstream"]);
    let existing = preview(&app, repo_id).await;
    assert_eq!(existing["ahead"], 0);
    assert_eq!(existing["setUpstream"], true);
    assert_eq!(push(&app, repo_id, &existing).await["status"], "succeeded");
    assert_eq!(
        git_output(&local, &["rev-parse", "--abbrev-ref", "@{upstream}"]),
        "origin/feature/publish"
    );

    git_output(
        &local,
        &["switch", "--quiet", "--no-track", "-c", "feature/race"],
    );
    std::fs::write(local.join("race.txt"), "local\n").unwrap();
    git_output(&local, &["add", "."]);
    git_output(&local, &["commit", "--quiet", "-m", "local change"]);
    let race = preview(&app, repo_id).await;
    assert_eq!(race["expectedRemoteOid"], "");
    // The remote gains the same branch without updating the local tracking refs.
    // Even a fast-forward must not bypass the publication absence lease.
    git_output(&bare, &["update-ref", "refs/heads/feature/race", &oid]);
    assert_eq!(push(&app, repo_id, &race).await["status"], "failed");
    assert_eq!(
        git_output(&bare, &["rev-parse", "refs/heads/feature/race"]),
        oid
    );
    assert_eq!(
        git_output(
            &local,
            &[
                "for-each-ref",
                "--format=%(upstream)",
                "refs/heads/feature/race"
            ]
        ),
        ""
    );
}
