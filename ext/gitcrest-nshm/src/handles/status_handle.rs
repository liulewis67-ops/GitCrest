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
    pub rows_revision: u32,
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

#[derive(Clone, Copy, Default)]
struct FileLocation {
    index: usize,
    row: Option<usize>,
    directory_row: Option<usize>,
}

#[derive(Default)]
struct RepoStatusTable {
    rows_revision: u32,
    files: Vec<StatusFile>,
    locations: HashMap<String, FileLocation>,
    collapsed_keys: HashSet<String>,
    // Reveal search matches without disturbing the user's normal tree.
    filtered_collapsed_keys: HashSet<String>,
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
    selected_by_dir_row: HashMap<usize, u32>,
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
        // A focus refresh often produces exactly the same tree. This only
        // covers status rows, never the contents of a modified file.
        if self.files == files && (!files.is_empty() || !self.selection_initialized) {
            return;
        }
        self.files = files;
        self.locations.clear();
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
            self.locations.insert(
                file.path.clone(),
                FileLocation {
                    index: idx,
                    ..Default::default()
                },
            );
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
        self.rows_revision = self.rows_revision.wrapping_add(1);
        self.visible_rows.clear();
        self.selected_by_dir_row.clear();
        for location in self.locations.values_mut() {
            location.row = None;
            location.directory_row = None;
        }

        let query = self.filter_query.trim().to_ascii_lowercase();
        let collapsed = if query.is_empty() {
            &self.collapsed_keys
        } else {
            &self.filtered_collapsed_keys
        };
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
            let group_expanded = !collapsed.contains(&group_key);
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
                    self.locations.get_mut(&file.path).unwrap().row = Some(row_idx);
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
                        self.locations.get_mut(&file.path).unwrap().row = Some(row_idx);
                        self.visible_rows
                            .push(self.make_file_row(file, group_name, 1));
                    }
                } else {
                    let dir_key = format!("dir:{group_name}:{dir}");
                    let dir_expanded = !collapsed.contains(&dir_key);
                    let dir_row = self.visible_rows.len();
                    let mut selected = 0;
                    for file in &dir_files {
                        self.locations.get_mut(&file.path).unwrap().directory_row = Some(dir_row);
                        selected += u32::from(self.selected_for_commit.contains(&file.path));
                    }
                    self.selected_by_dir_row.insert(dir_row, selected);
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
                        selected_for_commit: selected == dir_files.len() as u32,
                    });
                    if dir_expanded {
                        for file in dir_files {
                            let row_idx = self.visible_rows.len();
                            self.locations.get_mut(&file.path).unwrap().row = Some(row_idx);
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
            rows_revision: self.rows_revision,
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
    /// Resolve selection against the complete index, including collapsed and filtered rows.
    pub fn diff_scope(&self, repo_id: &str, path: &str, preferred: &str) -> &'static str {
        let guard = self.repos.read().unwrap_or_else(|e| e.into_inner());
        let Some((table, location)) = guard
            .get(repo_id)
            .and_then(|table| table.locations.get(path).map(|location| (table, location)))
        else {
            return "";
        };
        let categories = &table.files[location.index].categories;
        if categories.contains(&ChangeCategory::Staged)
            && (preferred == "index" || !categories.contains(&ChangeCategory::Unstaged))
        {
            "index"
        } else {
            "workingTree"
        }
    }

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
                rows_revision: 0,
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
        let Some(&location) = table.locations.get(path) else {
            return table.summary(repo_id);
        };
        let selected = !table.selected_for_commit.contains(path);
        if selected
            && table.files[location.index]
                .categories
                .contains(&ChangeCategory::Conflicted)
        {
            return table.summary(repo_id);
        }
        table.selection_initialized = true;
        table.rows_revision = table.rows_revision.wrapping_add(1);
        if selected {
            table.insert_selected(path.to_owned());
        } else {
            table.remove_selected(path);
        }
        if let Some(idx) = location.row {
            table.visible_rows[idx].selected_for_commit = selected;
        }
        if let Some(idx) = location.directory_row {
            let count = table.selected_by_dir_row.get_mut(&idx).unwrap();
            if selected {
                *count += 1;
            } else {
                *count -= 1;
            }
            let dir = &mut table.visible_rows[idx];
            dir.selected_for_commit = *count == dir.file_count;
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
        let collapsed = if table.filter_query.trim().is_empty() {
            &mut table.collapsed_keys
        } else {
            &mut table.filtered_collapsed_keys
        };
        if !collapsed.remove(row_id) {
            collapsed.insert(row_id.to_owned());
        }
        table.rebuild_visible_rows();
        table.summary(repo_id)
    }

    pub fn set_filter(&self, repo_id: &str, query: String, tree_mode: bool) -> StatusSummaryDto {
        let mut guard = self.repos.write().unwrap_or_else(|e| e.into_inner());
        let table = guard
            .entry(repo_id.to_owned())
            .or_insert_with(RepoStatusTable::new);
        if table.filter_query != query {
            table.filtered_collapsed_keys.clear();
        } else if table.tree_mode == tree_mode {
            return table.summary(repo_id);
        }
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
