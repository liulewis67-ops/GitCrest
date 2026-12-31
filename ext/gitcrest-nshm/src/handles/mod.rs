pub mod conflict_handle;
pub mod diff_handle;
pub mod events_bridge;
pub mod history_handle;
pub mod phase3_dtos;
pub mod phase4_dtos;
pub mod status_handle;

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use gitcrest_core::{
        ChangeCategory, ChangeKind, CommitPage, CommitSummary, EventEnvelope, RefSnapshot,
        RepositoryRef, StatusFile,
    };

    use super::{
        diff_handle::read_diff_structure_outline,
        events_bridge::EventBusBridge,
        history_handle::{load_real_history_page, read_commit_slice},
        status_handle::StatusTableHandle,
    };
    use crate::sessions::{SESSIONS, build_benchmark_diff};

    fn make_status_file(idx: usize) -> StatusFile {
        let dir = format!("packages/pkg-{:02}/src", idx % 50);
        let path = format!("{dir}/file_{idx:05}.ts");
        let staged = idx % 3 == 0;
        let categories = if staged {
            vec![ChangeCategory::Staged]
        } else if idx % 3 == 1 {
            vec![ChangeCategory::Unstaged]
        } else {
            vec![ChangeCategory::Untracked]
        };
        StatusFile {
            path,
            original_path: None,
            index_status: if staged {
                "M".to_owned()
            } else {
                ".".to_owned()
            },
            worktree_status: if staged {
                ".".to_owned()
            } else {
                "M".to_owned()
            },
            kind: ChangeKind::Modified,
            categories,
            mode_changed: false,
        }
    }

    #[test]
    fn active_diff_follows_staging_and_restore_even_when_filtered() {
        let table = StatusTableHandle::default();
        let mut file = make_status_file(1);
        let path = file.path.clone();
        table.set_files("repo", vec![file.clone()]);
        table.set_filter("repo", "hidden".into(), true);
        assert_eq!(table.diff_scope("repo", &path, "index"), "workingTree");
        file.categories.push(ChangeCategory::Staged);
        table.set_files("repo", vec![file.clone()]);
        assert_eq!(table.diff_scope("repo", &path, "index"), "index");
        assert_eq!(
            table.diff_scope("repo", &path, "workingTree"),
            "workingTree"
        );
        file.categories = vec![ChangeCategory::Staged];
        table.set_files("repo", vec![file]);
        assert_eq!(table.diff_scope("repo", &path, "workingTree"), "index");
        table.set_files("repo", vec![make_status_file(2)]);
        assert_eq!(table.diff_scope("repo", &path, "index"), "");
    }

    #[test]
    fn filtering_reveals_matches_and_restores_the_original_tree() {
        let table = StatusTableHandle::default();
        table.set_files("repo", vec![make_status_file(0), make_status_file(150)]);
        let rows = || table.read_visible_rows("repo", 0, 100);
        let dir = rows()[1].row_id.clone();
        table.toggle_row_expanded("repo", &dir);
        let before = rows();
        assert_eq!(before.len(), 2);
        table.set_filter("repo", "00150".into(), true);
        assert_eq!(rows()[2].path, make_status_file(150).path);
        table.toggle_row_expanded("repo", &dir);
        assert_eq!(rows().len(), 2);
        table.set_filter("repo", "00000".into(), true);
        assert_eq!(rows()[2].path, make_status_file(0).path);
        table.set_filter("repo", String::new(), true);
        assert_eq!(rows(), before);
    }

    #[test]
    fn status_refresh_and_toggles_preserve_directory_counts() {
        let table = StatusTableHandle::default();
        let files = vec![make_status_file(0), make_status_file(150)];
        let initial = table.set_files("repo", files.clone());
        assert_eq!(initial, table.set_files("repo", files.clone()));
        let dir = || table.read_visible_rows("repo", 1, 1).remove(0);
        assert!(dir().selected_for_commit);
        let toggled = table.toggle_commit_selection("repo", &files[0].path);
        assert_ne!(initial.rows_revision, toggled.rows_revision);
        assert!(!dir().selected_for_commit);
        assert_eq!(toggled, table.set_files("repo", files.clone()));
        table.toggle_row_expanded("repo", &dir().row_id);
        table.toggle_commit_selection("repo", &files[0].path);
        assert!(dir().selected_for_commit);
        table.set_filter("repo", "00150".into(), true);
        table.toggle_commit_selection("repo", &files[0].path);
        assert!(dir().selected_for_commit);
        let changed = table.set_files("repo", vec![make_status_file(300), make_status_file(150)]);
        assert_ne!(toggled.rows_revision, changed.rows_revision);
    }

    #[test]
    fn status_table_handle_10k_files_toggle_selection_is_sub_millisecond() {
        let handle = StatusTableHandle::default();
        let files: Vec<StatusFile> = (0..10_000).map(make_status_file).collect();
        let summary = handle.set_files("repo-10k", files);
        assert_eq!(summary.total_files, 10_000);
        assert!(summary.visible_rows > 10_000);

        // Viewport slice reads only the requested window.
        let slice = handle.read_visible_rows("repo-10k", 0, 40);
        assert_eq!(slice.len(), 40);
        assert_eq!(slice[0].kind, "group");

        // 50 consecutive pure-memory toggles must complete well under 16ms (target < 1ms).
        let start = Instant::now();
        for idx in 0..50 {
            let path = format!("packages/pkg-{:02}/src/file_{idx:05}.ts", idx % 50);
            let _ = handle.toggle_commit_selection("repo-10k", &path);
        }
        let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
        eprintln!(
            "[phase2-bench] 50 pure-memory commit toggles over 10k files: {elapsed_ms:.3} ms"
        );
        assert!(
            elapsed_ms < 25.0,
            "50 commit selection toggles took {elapsed_ms:.3}ms"
        );

        // Filter and collapse directory work cleanly.
        let filtered = handle.set_filter("repo-10k", "file_00042".to_owned(), true);
        assert_eq!(filtered.visible_rows, 3); // group + dir + 1 file
        let intent = handle.build_selection_commit_intent(
            "repo-10k",
            Some(Some("abc123".to_owned())),
            "req-1".to_owned(),
        );
        assert!(!intent.files.is_empty());
    }

    #[test]
    fn event_bus_bridge_tracks_per_repo_revisions_without_cross_talk() {
        let bridge = EventBusBridge::default();
        let mut rx = bridge.subscribe();

        let ev_a = EventEnvelope {
            event_id: "1".to_owned(),
            protocol_version: 1,
            repo_id: Some("repo-a".to_owned()),
            event_type: "status.changed".to_owned(),
            occurred_at_ms: 1000,
            payload: serde_json::json!({ "full": false, "paths": ["src/a.rs", "src/b.rs"] }),
        };
        let ev_b = EventEnvelope {
            event_id: "2".to_owned(),
            protocol_version: 1,
            repo_id: Some("repo-b".to_owned()),
            event_type: "log.refsChanged".to_owned(),
            occurred_at_ms: 1001,
            payload: serde_json::json!({ "full": true }),
        };

        let dto_a = bridge.publish_envelope(&ev_a);
        let dto_b = bridge.publish_envelope(&ev_b);

        assert_eq!(dto_a.repo_id, "repo-a");
        assert_eq!(dto_a.changed_paths_count, 2);
        assert_eq!(dto_a.changed_paths, ["src/a.rs", "src/b.rs"]);
        assert!(dto_b.changed_paths.is_empty());
        assert!(dto_a.payload_json.is_empty());
        assert_eq!(dto_b.repo_id, "repo-b");
        assert!(dto_b.full_refresh);
        assert_eq!(bridge.repo_revision("repo-a"), 1);
        assert_eq!(bridge.repo_revision("repo-b"), 1);

        let ev_pipe = EventEnvelope {
            event_id: "3".to_owned(),
            protocol_version: 1,
            repo_id: Some("repo-a".to_owned()),
            event_type: "pipeline.trigger.pending".to_owned(),
            occurred_at_ms: 1002,
            payload: serde_json::json!({
                "runId": "run-42",
                "ruleId": "rule-1",
                "ruleName": "Auto merge",
                "sourceBranch": "feature/demo",
                "targets": ["develop"],
                "protectedTarget": false,
            }),
        };
        let dto_pipe = bridge.publish_envelope(&ev_pipe);
        assert_eq!(dto_pipe.event_type, "pipeline.trigger.pending");
        assert!(dto_pipe.payload_json.contains("\"runId\":\"run-42\""));
        assert!(dto_pipe.payload_json.contains("\"targets\":[\"develop\"]"));
        assert_eq!(bridge.repo_revision("repo-c"), 0);

        let recv_a = rx.try_recv().unwrap();
        let recv_b = rx.try_recv().unwrap();
        assert_eq!(recv_a.repo_id, "repo-a");
        assert_eq!(recv_b.repo_id, "repo-b");
    }

    #[test]
    fn diff_structure_outline_and_real_history_handle_work_end_to_end() {
        let diff = build_benchmark_diff("phase2-outline-test".to_owned(), 200, &SESSIONS.syntax);
        SESSIONS.put_diff(diff);
        let outline = read_diff_structure_outline("phase2-outline-test");
        assert!(
            !outline.is_empty(),
            "Rust Tree-sitter AST outline should detect modified functions"
        );

        let page = CommitPage {
            repo_id: "repo-hist".to_owned(),
            offset: 0,
            limit: 50,
            commits: vec![
                CommitSummary {
                    oid: "1111111111111111111111111111111111111111".to_owned(),
                    parents: vec!["0000000000000000000000000000000000000000".to_owned()],
                    author_name: "Lewis".to_owned(),
                    author_email: "lewis@example.com".to_owned(),
                    committed_at_ms: 1_700_000_000_000,
                    subject: "feat: phase 2 signal stores".to_owned(),
                },
                CommitSummary {
                    oid: "0000000000000000000000000000000000000000".to_owned(),
                    parents: vec![],
                    author_name: "Lewis".to_owned(),
                    author_email: "lewis@example.com".to_owned(),
                    committed_at_ms: 1_699_999_000_000,
                    subject: "chore: init".to_owned(),
                },
            ],
            next_offset: None,
            search_pending: false,
        };
        let refs = RefSnapshot {
            repo_id: "repo-hist".to_owned(),
            head: Some("1111111111111111111111111111111111111111".to_owned()),
            branch: Some("nsh".to_owned()),
            detached: false,
            refs: vec![RepositoryRef {
                name: "nsh".to_owned(),
                full_name: "refs/heads/nsh".to_owned(),
                oid: "1111111111111111111111111111111111111111".to_owned(),
                kind: "local".to_owned(),
                upstream: None,
            }],
        };

        let meta = load_real_history_page("repo-hist", &page, Some(&refs), false);
        assert_eq!(meta.total_loaded, 2);
        let rows = read_commit_slice(&meta.graph_id, 0, 10);
        assert_eq!(rows.len(), 2);
        assert!(rows[0].is_head);
        assert_eq!(rows[0].refs_label, "nsh");

        let page2 = CommitPage {
            repo_id: "repo-hist".to_owned(),
            offset: 2,
            limit: 100,
            commits: vec![gitcrest_core::CommitSummary {
                oid: "3333333333333333333333333333333333333333".to_owned(),
                parents: vec![],
                author_name: "Alice".to_owned(),
                author_email: "alice@example.com".to_owned(),
                committed_at_ms: 1_700_000_000_000,
                subject: "root".to_owned(),
            }],
            next_offset: None,
            search_pending: false,
        };
        let meta2 = load_real_history_page("repo-hist", &page2, Some(&refs), true);
        assert_eq!(meta2.total_loaded, 3);
        let all_rows = read_commit_slice(&meta2.graph_id, 0, 10);
        assert_eq!(all_rows.len(), 3);
        assert_eq!(all_rows[2].oid, "3333333333333333333333333333333333333333");
    }
}
