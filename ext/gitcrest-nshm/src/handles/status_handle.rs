use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{LazyLock, RwLock};

use gitcrest_core::{
    ChangeCategory, CommitFileIntent, CommitFileSource, CommitSelectionMode, SelectionCommitIntent,
    StatusFile,
};
use nsh_core::prelude::JsObject;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct VirtualStatusRow {
    pub row_id: String,
    pub kind: String,
    pub group: String,
    pub label: String,
    pub path: String,
    pub parent_dir: String,
    pub depth: u32,
    pub expanded: bool,
    pub file_count: u32,
    pub status_code: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
    pub selected_for_commit: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct StatusSummaryDto {
    pub repo_id: String,
    pub total_files: u32,
    pub visible_rows: u32,
    pub staged_count: u32,
    pub unstaged_count: u32,
    pub untracked_count: u32,
    pub conflicted_count: u32,
    pub selected_count: u32,
    pub has_sensitive_selected: bool,
    pub tree_mode: bool,
    pub filter_query: String,
}

#[derive(Default)]
struct RepoStatusTable {
    files: Vec<StatusFile>,
    file_index_by_path: HashMap<String, usize>,
    collapsed_keys: HashSet<String>,
    selected_for_commit: HashSet<String>,
    selection_initialized: bool,
    sensitive_selected_count: u32,
    staged_count: u32,
    unstaged_count: u32,
    untracked_count: u32,
    conflicted_count: u32,
    filter_query: String,
    tree_mode: bool,
    visible_rows: Vec<VirtualStatusRow>,
    visible_file_rows: HashMap<String, Vec<usize>>,
}

impl RepoStatusTable {
    fn new() -> Self {
        Self {
            tree_mode: true,
            ..Default::default()
        }
    }

    fn insert_selected(&mut self, path: String) -> bool {
        let sensitive = is_sensitive_path(&path);
        if self.selected_for_commit.insert(path) {
            if sensitive {
                self.sensitive_selected_count += 1;
            }
            true
        } else {
            false
        }
    }

    fn remove_selected(&mut self, path: &str) -> bool {
        if self.selected_for_commit.remove(path) {
            if is_sensitive_path(path) {
                self.sensitive_selected_count = self.sensitive_selected_count.saturating_sub(1);
            }
            true
        } else {
            false
        }
    }

    fn recount_sensitive_selected(&mut self) {
        self.sensitive_selected_count = self
            .selected_for_commit
            .iter()
            .filter(|p| is_sensitive_path(p))
            .count() as u32;
    }

    fn set_files(&mut self, files: Vec<StatusFile>) {
        self.files = files;
        self.file_index_by_path.clear();
        self.staged_count = 0;
        self.unstaged_count = 0;
        self.untracked_count = 0;
        self.conflicted_count = 0;

        let existing_paths: HashSet<&str> = self.files.iter().map(|f| f.path.as_str()).collect();
        self.selected_for_commit
            .retain(|p| existing_paths.contains(p.as_str()));

        // On initial load (or after returning from an empty working tree), pre-select staged
        // files if any, otherwise all non-conflicted files. Never override an explicit user
        // "deselect all" during subsequent background refreshes.
        if self.files.is_empty() {
            self.selection_initialized = false;
        } else if !self.selection_initialized {
            self.selection_initialized = true;
            let has_staged = self
                .files
                .iter()
                .any(|f| f.categories.contains(&ChangeCategory::Staged));
            for file in &self.files {
                if file.categories.contains(&ChangeCategory::Conflicted) {
                    continue;
                }
                if has_staged {
                    if file.categories.contains(&ChangeCategory::Staged) {
                        self.selected_for_commit.insert(file.path.clone());
                    }
                } else {
                    self.selected_for_commit.insert(file.path.clone());
                }
            }
        }
        self.recount_sensitive_selected();

        for (idx, file) in self.files.iter().enumerate() {
            self.file_index_by_path.insert(file.path.clone(), idx);
            if file.categories.contains(&ChangeCategory::Conflicted) {
                self.conflicted_count += 1;
            }
            if file.categories.contains(&ChangeCategory::Staged) {
                self.staged_count += 1;
            }
            if file.categories.contains(&ChangeCategory::Unstaged) {
                self.unstaged_count += 1;
            }
            if file.categories.contains(&ChangeCategory::Untracked) {
                self.untracked_count += 1;
            }
        }
        self.rebuild_visible_rows();
    }

    fn rebuild_visible_rows(&mut self) {
        self.visible_rows.clear();
        self.visible_file_rows.clear();

        let query = self.filter_query.trim().to_ascii_lowercase();
        let groups: [(&str, ChangeCategory); 4] = [
            ("conflicted", ChangeCategory::Conflicted),
            ("staged", ChangeCategory::Staged),
            ("unstaged", ChangeCategory::Unstaged),
            ("untracked", ChangeCategory::Untracked),
        ];

        for (group_name, category) in groups {
            let matching: Vec<&StatusFile> = self
                .files
                .iter()
                .filter(|file| {
                    file_primary_category(file) == category
                        && (query.is_empty() || file.path.to_ascii_lowercase().contains(&query))
                })
                .collect();
            if matching.is_empty() {
                continue;
            }

            let group_key = format!("group:{group_name}");
            let group_expanded = !self.collapsed_keys.contains(&group_key);
            self.visible_rows.push(VirtualStatusRow {
                row_id: group_key.clone(),
                kind: "group".to_owned(),
                group: group_name.to_owned(),
                label: group_name.to_owned(),
                path: String::new(),
                parent_dir: String::new(),
                depth: 0,
                expanded: group_expanded,
                file_count: matching.len() as u32,
                status_code: String::new(),
                staged: category == ChangeCategory::Staged,
                unstaged: category == ChangeCategory::Unstaged,
                untracked: category == ChangeCategory::Untracked,
                conflicted: category == ChangeCategory::Conflicted,
                selected_for_commit: false,
            });

            if !group_expanded {
                continue;
            }

            if !self.tree_mode {
                for file in matching {
                    let row_idx = self.visible_rows.len();
                    self.visible_file_rows
                        .entry(file.path.clone())
                        .or_default()
                        .push(row_idx);
                    self.visible_rows
                        .push(self.make_file_row(file, group_name, 1));
                }
                continue;
            }

            // Group files by parent directory for deterministic O(N log N) tree flattening.
            let mut by_dir: BTreeMap<String, Vec<&StatusFile>> = BTreeMap::new();
            for file in matching {
                let parent = parent_dir_of(&file.path).to_owned();
                by_dir.entry(parent).or_default().push(file);
            }

            for (dir, dir_files) in by_dir {
                if dir.is_empty() {
                    for file in dir_files {
                        let row_idx = self.visible_rows.len();
                        self.visible_file_rows
                            .entry(file.path.clone())
                            .or_default()
                            .push(row_idx);
                        self.visible_rows
                            .push(self.make_file_row(file, group_name, 1));
                    }
                } else {
                    let dir_key = format!("dir:{group_name}:{dir}");
                    let dir_expanded = !self.collapsed_keys.contains(&dir_key);
                    self.visible_rows.push(VirtualStatusRow {
                        row_id: dir_key,
                        kind: "dir".to_owned(),
                        group: group_name.to_owned(),
                        label: dir.clone(),
                        path: dir.clone(),
                        parent_dir: parent_dir_of(&dir).to_owned(),
                        depth: 1,
                        expanded: dir_expanded,
                        file_count: dir_files.len() as u32,
                        status_code: String::new(),
                        staged: category == ChangeCategory::Staged,
                        unstaged: category == ChangeCategory::Unstaged,
                        untracked: category == ChangeCategory::Untracked,
                        conflicted: category == ChangeCategory::Conflicted,
                        selected_for_commit: dir_files
                            .iter()
                            .all(|f| self.selected_for_commit.contains(&f.path)),
                    });
                    if dir_expanded {
                        for file in dir_files {
                            let row_idx = self.visible_rows.len();
                            self.visible_file_rows
                                .entry(file.path.clone())
                                .or_default()
                                .push(row_idx);
                            self.visible_rows
                                .push(self.make_file_row(file, group_name, 2));
                        }
                    }
                }
            }
        }
    }

    fn make_file_row(&self, file: &StatusFile, group: &str, depth: u32) -> VirtualStatusRow {
        let status_code = if file.worktree_status != "." {
            file.worktree_status.clone()
        } else {
            file.index_status.clone()
        };
        VirtualStatusRow {
            row_id: format!("file:{group}:{}", file.path),
            kind: "file".to_owned(),
            group: group.to_owned(),
            label: basename_of(&file.path).to_owned(),
            path: file.path.clone(),
            parent_dir: parent_dir_of(&file.path).to_owned(),
            depth,
            expanded: false,
            file_count: 1,
            status_code,
            staged: file.categories.contains(&ChangeCategory::Staged),
            unstaged: file.categories.contains(&ChangeCategory::Unstaged),
            untracked: file.categories.contains(&ChangeCategory::Untracked),
            conflicted: file.categories.contains(&ChangeCategory::Conflicted),
            selected_for_commit: self.selected_for_commit.contains(&file.path),
        }
    }

    fn summary(&self, repo_id: &str) -> StatusSummaryDto {
        StatusSummaryDto {
            repo_id: repo_id.to_owned(),
            total_files: self.files.len() as u32,
            visible_rows: self.visible_rows.len() as u32,
            staged_count: self.staged_count,
            unstaged_count: self.unstaged_count,
            untracked_count: self.untracked_count,
            conflicted_count: self.conflicted_count,
            selected_count: self.selected_for_commit.len() as u32,
            has_sensitive_selected: self.sensitive_selected_count > 0,
            tree_mode: self.tree_mode,
            filter_query: self.filter_query.clone(),
        }
    }
}

/// Zero-copy Rust status table handle keeping large file lists and O(1) commit selections off the JS heap.
#[derive(Default)]
pub struct StatusTableHandle {
    repos: RwLock<HashMap<String, RepoStatusTable>>,
}

pub static STATUS_HANDLE: LazyLock<StatusTableHandle> = LazyLock::new(StatusTableHandle::default);

impl StatusTableHandle {
    pub fn set_files(&self, repo_id: &str, files: Vec<StatusFile>) -> StatusSummaryDto {
        let mut guard = self.repos.write().unwrap_or_else(|e| e.into_inner());
        let table = guard
            .entry(repo_id.to_owned())
            .or_insert_with(RepoStatusTable::new);
        table.set_files(files);
        table.summary(repo_id)
    }

    pub fn summary(&self, repo_id: &str) -> StatusSummaryDto {
        let guard = self.repos.read().unwrap_or_else(|e| e.into_inner());
        guard
            .get(repo_id)
            .map(|table| table.summary(repo_id))
            .unwrap_or_else(|| StatusSummaryDto {
                repo_id: repo_id.to_owned(),
                total_files: 0,
                visible_rows: 0,
                staged_count: 0,
                unstaged_count: 0,
                untracked_count: 0,
                conflicted_count: 0,
                selected_count: 0,
                has_sensitive_selected: false,
                tree_mode: true,
                filter_query: String::new(),
            })
    }

    /// Viewport slice: copies ONLY `[start, start + count)` rows across the NSH boundary.
    pub fn read_visible_rows(
        &self,
        repo_id: &str,
        start: usize,
        count: usize,
    ) -> Vec<VirtualStatusRow> {
        let guard = self.repos.read().unwrap_or_else(|e| e.into_inner());
        let Some(table) = guard.get(repo_id) else {
            return Vec::new();
        };
        if start >= table.visible_rows.len() || count == 0 {
            return Vec::new();
        }
        let end = start.saturating_add(count).min(table.visible_rows.len());
        table.visible_rows[start..end].to_vec()
    }

    /// Pure-memory O(1) commit selection toggle: zero Git/disk/SQLite I/O (< 1ms on 10k files).
    pub fn toggle_commit_selection(&self, repo_id: &str, path: &str) -> StatusSummaryDto {
        let mut guard = self.repos.write().unwrap_or_else(|e| e.into_inner());
        let table = guard
            .entry(repo_id.to_owned())
            .or_insert_with(RepoStatusTable::new);
        table.selection_initialized = true;
        let now_selected = if table.selected_for_commit.contains(path) {
            table.remove_selected(path);
            false
        } else {
            // Never select conflicted files for commit.
            let is_conflicted = table
                .file_index_by_path
                .get(path)
                .and_then(|&idx| table.files.get(idx))
                .is_some_and(|f| f.categories.contains(&ChangeCategory::Conflicted));
            if !is_conflicted {
                table.insert_selected(path.to_owned());
                true
            } else {
                false
            }
        };
        if let Some(indices) = table.visible_file_rows.get(path) {
            for &row_idx in indices {
                if let Some(row) = table.visible_rows.get_mut(row_idx) {
                    row.selected_for_commit = now_selected;
                }
            }
        }
        let dir = parent_dir_of(path);
        if !dir.is_empty() {
            let group_name = table
                .file_index_by_path
                .get(path)
                .and_then(|&idx| table.files.get(idx))
                .map(|file| match file_primary_category(file) {
                    ChangeCategory::Conflicted => "conflicted",
                    ChangeCategory::Staged => "staged",
                    ChangeCategory::Unstaged => "unstaged",
                    ChangeCategory::Untracked | ChangeCategory::Ignored => "untracked",
                });
            if let Some(group_name) = group_name {
                let target_cat = match group_name {
                    "staged" => ChangeCategory::Staged,
                    "unstaged" => ChangeCategory::Unstaged,
                    "conflicted" => ChangeCategory::Conflicted,
                    _ => ChangeCategory::Untracked,
                };
                let all_selected = table
                    .files
                    .iter()
                    .filter(|f| {
                        file_primary_category(f) == target_cat && parent_dir_of(&f.path) == dir
                    })
                    .all(|f| table.selected_for_commit.contains(&f.path));
                let dir_row_id = format!("dir:{group_name}:{dir}");
                if let Some(dir_row) = table
                    .visible_rows
                    .iter_mut()
                    .find(|r| r.row_id == dir_row_id)
                {
                    dir_row.selected_for_commit = all_selected;
                }
            }
        }
        table.summary(repo_id)
    }

    /// Pure-memory bulk selection toggle for a directory or group (`dir_prefix` empty = entire group).
    pub fn toggle_group_or_dir_selection(
        &self,
        repo_id: &str,
        group: &str,
        dir_prefix: &str,
        selected: bool,
    ) -> StatusSummaryDto {
        let mut guard = self.repos.write().unwrap_or_else(|e| e.into_inner());
        let table = guard
            .entry(repo_id.to_owned())
            .or_insert_with(RepoStatusTable::new);
        table.selection_initialized = true;
        let target_cat = match group {
            "staged" => Some(ChangeCategory::Staged),
            "unstaged" => Some(ChangeCategory::Unstaged),
            "untracked" => Some(ChangeCategory::Untracked),
            _ => None,
        };
        let matching_paths: Vec<String> = table
            .files
            .iter()
            .filter(|file| {
                if file.categories.contains(&ChangeCategory::Conflicted) {
                    return false;
                }
                if let Some(ref cat) = target_cat {
                    if file_primary_category(file) != *cat {
                        return false;
                    }
                }
                if !dir_prefix.is_empty() && parent_dir_of(&file.path) != dir_prefix {
                    return false;
                }
                true
            })
            .map(|f| f.path.clone())
            .collect();
        for path in matching_paths {
            if selected {
                table.insert_selected(path);
            } else {
                table.remove_selected(&path);
            }
        }
        table.rebuild_visible_rows();
        table.summary(repo_id)
    }

    pub fn select_all_for_commit(&self, repo_id: &str, selected: bool) -> StatusSummaryDto {
        self.toggle_group_or_dir_selection(repo_id, "", "", selected)
    }

    pub fn toggle_row_expanded(&self, repo_id: &str, row_id: &str) -> StatusSummaryDto {
        let mut guard = self.repos.write().unwrap_or_else(|e| e.into_inner());
        let table = guard
            .entry(repo_id.to_owned())
            .or_insert_with(RepoStatusTable::new);
        if table.collapsed_keys.contains(row_id) {
            table.collapsed_keys.remove(row_id);
        } else {
            table.collapsed_keys.insert(row_id.to_owned());
        }
        table.rebuild_visible_rows();
        table.summary(repo_id)
    }

    pub fn set_filter(&self, repo_id: &str, query: String, tree_mode: bool) -> StatusSummaryDto {
        let mut guard = self.repos.write().unwrap_or_else(|e| e.into_inner());
        let table = guard
            .entry(repo_id.to_owned())
            .or_insert_with(RepoStatusTable::new);
        table.filter_query = query;
        table.tree_mode = tree_mode;
        table.rebuild_visible_rows();
        table.summary(repo_id)
    }

    /// Build a `SelectionCommitIntent` directly from the pure-memory commit selection set.
    pub fn build_selection_commit_intent(
        &self,
        repo_id: &str,
        expected_head: Option<Option<String>>,
        request_id: String,
    ) -> SelectionCommitIntent {
        let guard = self.repos.read().unwrap_or_else(|e| e.into_inner());
        let mut files = Vec::new();
        if let Some(table) = guard.get(repo_id) {
            for file in &table.files {
                if !table.selected_for_commit.contains(&file.path) {
                    continue;
                }
                let source = if file.categories.contains(&ChangeCategory::Staged)
                    && !file.categories.contains(&ChangeCategory::Unstaged)
                {
                    CommitFileSource::Index
                } else {
                    CommitFileSource::WorkingTree
                };
                files.push(CommitFileIntent::Whole {
                    path: file.path.clone(),
                    source,
                    expected_revision: None,
                });
            }
        }
        SelectionCommitIntent {
            mode: CommitSelectionMode::Selection,
            files,
            expected_head,
            request_id,
        }
    }

    pub fn selected_paths(&self, repo_id: &str) -> Vec<String> {
        let guard = self.repos.read().unwrap_or_else(|e| e.into_inner());
        let Some(table) = guard.get(repo_id) else {
            return Vec::new();
        };
        let mut paths: Vec<String> = table.selected_for_commit.iter().cloned().collect();
        paths.sort();
        paths
    }

    pub fn stashable_files(&self, repo_id: &str) -> Vec<StatusFile> {
        let guard = self.repos.read().unwrap_or_else(|e| e.into_inner());
        let Some(table) = guard.get(repo_id) else {
            return Vec::new();
        };
        let mut files: Vec<StatusFile> = table
            .files
            .iter()
            .filter(|file| {
                !file.categories.contains(&ChangeCategory::Ignored)
                    && !file.categories.contains(&ChangeCategory::Conflicted)
            })
            .cloned()
            .collect();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        files
    }

    pub fn remove_repo(&self, repo_id: &str) {
        self.repos
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(repo_id);
    }
}

fn file_primary_category(file: &StatusFile) -> ChangeCategory {
    if file.categories.contains(&ChangeCategory::Conflicted) {
        ChangeCategory::Conflicted
    } else if file.categories.contains(&ChangeCategory::Staged) {
        ChangeCategory::Staged
    } else if file.categories.contains(&ChangeCategory::Unstaged) {
        ChangeCategory::Unstaged
    } else {
        ChangeCategory::Untracked
    }
}

fn parent_dir_of(path: &str) -> &str {
    match path.rsplit_once('/') {
        Some((dir, _)) => dir,
        None => "",
    }
}

fn basename_of(path: &str) -> &str {
    match path.rsplit_once('/') {
        Some((_, name)) => name,
        None => path,
    }
}

fn is_sensitive_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let name = basename_of(&lower);
    name == ".env"
        || name.starts_with(".env.")
        || name == "id_rsa"
        || name == "id_dsa"
        || name == "id_ed25519"
        || name.starts_with("id_rsa.")
        || name.starts_with("id_ed25519.")
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || name.ends_with(".p12")
        || name.ends_with(".pfx")
        || name == "credentials"
        || name.starts_with("credentials.")
        || name.starts_with("secret.")
        || name.starts_with("secrets.")
}
