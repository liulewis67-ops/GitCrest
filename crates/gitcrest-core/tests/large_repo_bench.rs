use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::Instant;

use gitcrest_core::{CoreEngine, CoreEngineConfig, WindowCapability};

fn run_git(root: &Path, args: &[&str]) {
    let mut cmd = Command::new("git");
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.arg("-C").arg(root).args(args).output().unwrap();
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Phase 0 benchmark & smoke test: large repository with ignored tree + 2,000 branches.
/// Run with:
/// `cargo test --release -p gitcrest-core --test large_repo_bench -- --ignored --nocapture`
#[tokio::test]
#[ignore = "Heavy filesystem fixture benchmark; run explicitly with --ignored --nocapture"]
async fn benchmark_large_repo_open_and_first_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let repo_root = dir.path().join("mega-repo");
    fs::create_dir(&repo_root).unwrap();

    run_git(&repo_root, &["init", "--quiet"]);
    run_git(&repo_root, &["config", "user.name", "Bench"]);
    run_git(
        &repo_root,
        &["config", "user.email", "bench@example.invalid"],
    );
    run_git(&repo_root, &["config", "core.autocrlf", "false"]);
    fs::write(repo_root.join(".gitignore"), "node_modules/\ntarget/\n").unwrap();

    // Create 10,000 tracked files across 100 directories + 10,000 ignored files in node_modules.
    // (Set GITCREST_BENCH_FILES=50000 to run the full 50k-file NTFS stress profile.)
    let tracked_count: usize = std::env::var("GITCREST_BENCH_FILES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(10_000);
    let dirs = 100usize;
    for d in 0..dirs {
        fs::create_dir_all(repo_root.join(format!("src/mod_{d:03}"))).unwrap();
    }
    for i in 0..tracked_count {
        let d = i % dirs;
        fs::write(
            repo_root.join(format!("src/mod_{d:03}/file_{i:05}.ts")),
            format!("export const v{i} = {i};\n"),
        )
        .unwrap();
    }
    run_git(&repo_root, &["add", "."]);
    run_git(
        &repo_root,
        &["commit", "--quiet", "-m", "initial mega commit"],
    );

    // Heavy ignored directory (node_modules) that previously destroyed B-01 / B-04.
    for pkg in 0..50 {
        let p = repo_root.join(format!("node_modules/pkg_{pkg:03}"));
        fs::create_dir_all(&p).unwrap();
        for f in 0..200 {
            fs::write(p.join(format!("f_{f:03}.js")), "module.exports = {};\n").unwrap();
        }
    }

    // Create 2,000 packed refs (1,000 local + 1,000 remote) to stress B-03.
    let head_oid = {
        let out = Command::new("git")
            .arg("-C")
            .arg(&repo_root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap();
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    let mut packed = String::with_capacity(2000 * 80);
    for i in 0..1000 {
        packed.push_str(&format!("{head_oid} refs/heads/feature/branch-{i:04}\n"));
        packed.push_str(&format!(
            "{head_oid} refs/remotes/origin/feature/branch-{i:04}\n"
        ));
    }
    fs::write(repo_root.join(".git/packed-refs"), packed).unwrap();

    // Dirty 5 tracked files + 1 untracked file.
    for i in 0..5 {
        let d = i % dirs;
        fs::write(
            repo_root.join(format!("src/mod_{d:03}/file_{i:05}.ts")),
            format!("export const v{i} = {i} + 1;\n"),
        )
        .unwrap();
    }
    fs::write(
        repo_root.join("src/mod_000/brand_new.ts"),
        "export const x = 1;\n",
    )
    .unwrap();

    let db_path = dir.path().join("bench.sqlite");
    let engine = CoreEngine::start(CoreEngineConfig {
        database_path: db_path,
        operation_creation_enabled: false,
        start_watcher: false,
    })
    .await
    .unwrap();
    let handle = engine.scoped(WindowCapability::MainReadWrite);

    // Warm-up open once to populate OS page cache as in realistic developer re-opens.
    let first = handle
        .open_and_first_snapshot(repo_root.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(
        first.status.files.len(),
        6,
        "unexpected dirty files sample: {:?}",
        &first.status.files[..first.status.files.len().min(5)]
    );
    assert!(first.branches.branches.len() >= 2000);

    // Measure 10 consecutive uncached force-refresh fast status + fast branch loads.
    let repo_id = first.repository.repo_id.clone();
    let mut samples_ms = Vec::new();
    let mut status_samples_ms = Vec::new();
    let mut branch_samples_ms = Vec::new();
    for _ in 0..10 {
        let start = Instant::now();
        let (st, br) = tokio::join!(
            async {
                let t0 = Instant::now();
                let res = handle.status_snapshot_fast(&repo_id, true).await;
                (res, t0.elapsed().as_secs_f64() * 1000.0)
            },
            async {
                let t0 = Instant::now();
                let res = handle.list_branches_fast(&repo_id).await;
                (res, t0.elapsed().as_secs_f64() * 1000.0)
            },
        );
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        let (st, st_ms) = st;
        let (br, br_ms) = br;
        let st = st.unwrap();
        let br = br.unwrap();
        assert_eq!(st.files.len(), 6);
        assert!(br.branches.len() >= 2000);
        samples_ms.push(elapsed);
        status_samples_ms.push(st_ms);
        branch_samples_ms.push(br_ms);
    }
    samples_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    status_samples_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    branch_samples_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p50 = samples_ms[samples_ms.len() / 2];
    let p95 = samples_ms[(samples_ms.len() * 95) / 100];
    let st_p50 = status_samples_ms[status_samples_ms.len() / 2];
    let br_p50 = branch_samples_ms[branch_samples_ms.len() / 2];
    println!(
        "[Phase 0 Bench] tracked={tracked_count}, ignored=10000, branches=2000+ => combined P50={p50:.2}ms P95={p95:.2}ms | status P50={st_p50:.2}ms | branches P50={br_p50:.2}ms"
    );

    // Also measure B-02 path-scoped single untracked file refresh.
    let scoped_start = Instant::now();
    let scoped = handle
        .status_snapshot_paths(&repo_id, &["src/mod_000/brand_new.ts".into()])
        .await
        .unwrap();
    let scoped_ms = scoped_start.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(scoped.files.len(), 1);
    println!("[Phase 0 Bench] B-02 scoped single untracked file refresh => {scoped_ms:.2}ms");

    engine.shutdown().await;
}
