use gitcrest_core::{
    BlameDocument, CommitDetail, CommitMessageSuggestion, CommitPatch, CompareResult, CreatedTag,
    IgnoreRule, ImageDiffPair, ReflogPage, SubmoduleEntry, SubmoduleState, TagPage, WorktreeInfo,
};
use nsh_core::prelude::JsObject;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DiffOpenResultDto {
    pub session_id: String,
    pub path: String,
    pub scope: String,
    pub rows: u32,
    pub added_count: u32,
    pub removed_count: u32,
    pub build_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ImageDiffDto {
    pub path: String,
    pub media_type: String,
    pub old_data_uri: String,
    pub new_data_uri: String,
    pub old_bytes: u32,
    pub new_bytes: u32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct BlameLineDto {
    pub line_number: u32,
    pub commit_oid: String,
    pub short_oid: String,
    pub author_name: String,
    pub committed_at_ms: f64,
    pub summary: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommitFileStatDto {
    pub path: String,
    pub additions: i32,
    pub deletions: i32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommitDetailDto {
    pub repo_id: String,
    pub oid: String,
    pub short_oid: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub committed_at_ms: f64,
    pub message: String,
    pub files_changed: u32,
    pub insertions: u32,
    pub deletions: u32,
    pub files: Vec<CommitFileStatDto>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommitPatchDto {
    pub oid: String,
    pub suggested_filename: String,
    pub content: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct IgnoreRuleDto {
    pub repo_id: String,
    pub line: String,
    pub file: String,
    pub already_present: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommitSuggestionDto {
    pub text: String,
    pub source: String,
    pub model: String,
    pub file_count: u32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct WorktreeDto {
    pub path: String,
    pub head: String,
    pub branch: String,
    pub detached: bool,
    pub locked: bool,
    pub prunable: bool,
    pub is_current: bool,
    pub is_main: bool,
    pub is_dirty: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct TagDto {
    pub name: String,
    pub target_oid: String,
    pub short_oid: String,
    pub annotated: bool,
    pub tagger_name: String,
    pub created_at_ms: f64,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ReflogEntryDto {
    pub index: u32,
    pub oid: String,
    pub short_oid: String,
    pub selector: String,
    pub message: String,
    pub created_at_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct BackupRefDto {
    pub reference: String,
    pub oid: String,
    pub short_oid: String,
    pub kind: String,
    pub subject: String,
    pub created_at_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ReflogPageDto {
    pub reference: String,
    pub next_offset: i32,
    pub entries: Vec<ReflogEntryDto>,
    pub backups: Vec<BackupRefDto>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SubmoduleDto {
    pub name: String,
    pub path: String,
    pub url: String,
    pub recorded_oid: String,
    pub checked_out_oid: String,
    pub state: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CompareCommitDto {
    pub oid: String,
    pub short_oid: String,
    pub subject: String,
    pub author_name: String,
    pub authored_at_ms: f64,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CompareFileDto {
    pub path: String,
    pub original_path: String,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CompareResultDto {
    pub base: String,
    pub head: String,
    pub base_oid: String,
    pub head_oid: String,
    pub from_oid: String,
    pub merge_base_oid: String,
    pub only_in_base: Vec<CompareCommitDto>,
    pub only_in_head: Vec<CompareCommitDto>,
    pub files: Vec<CompareFileDto>,
}

pub fn commit_detail_to_dto(detail: CommitDetail) -> CommitDetailDto {
    let short_oid = detail.oid.chars().take(7).collect();
    CommitDetailDto {
        repo_id: detail.repo_id,
        oid: detail.oid,
        short_oid,
        parents: detail.parents,
        author_name: detail.author_name,
        author_email: detail.author_email,
        committed_at_ms: detail.committed_at_ms as f64,
        message: detail.message,
        files_changed: detail.stats.files_changed as u32,
        insertions: detail.stats.insertions as u32,
        deletions: detail.stats.deletions as u32,
        files: detail
            .files
            .into_iter()
            .map(|f| CommitFileStatDto {
                path: f.path,
                additions: f.additions.map(|v| v as i32).unwrap_or(-1),
                deletions: f.deletions.map(|v| v as i32).unwrap_or(-1),
            })
            .collect(),
    }
}

pub fn commit_patch_to_dto(patch: CommitPatch) -> CommitPatchDto {
    CommitPatchDto {
        oid: patch.oid,
        suggested_filename: patch.suggested_filename,
        content: patch.content,
    }
}

pub fn ignore_rule_to_dto(rule: IgnoreRule) -> IgnoreRuleDto {
    IgnoreRuleDto {
        repo_id: rule.repo_id,
        line: rule.line,
        file: rule.file,
        already_present: rule.already_present,
    }
}

pub fn suggestion_to_dto(s: CommitMessageSuggestion) -> CommitSuggestionDto {
    CommitSuggestionDto {
        text: s.text,
        source: s.source,
        model: s.model,
        file_count: s.file_count as u32,
    }
}

pub fn blame_to_dtos(doc: BlameDocument) -> Vec<BlameLineDto> {
    doc.lines
        .into_iter()
        .map(|l| BlameLineDto {
            line_number: l.line_number,
            short_oid: l.commit_oid.chars().take(7).collect(),
            commit_oid: l.commit_oid,
            author_name: l.author_name,
            committed_at_ms: l.committed_at_ms as f64,
            summary: l.summary,
        })
        .collect()
}

pub fn image_diff_to_dto(pair: ImageDiffPair) -> ImageDiffDto {
    let old_bytes = pair.old_bytes.as_ref().map(|b| b.len() as u32).unwrap_or(0);
    let new_bytes = pair.new_bytes.as_ref().map(|b| b.len() as u32).unwrap_or(0);
    let old_data_uri = pair
        .old_bytes
        .as_deref()
        .map(|b| format!("data:{};base64,{}", pair.media_type, base64_encode(b)))
        .unwrap_or_default();
    let new_data_uri = pair
        .new_bytes
        .as_deref()
        .map(|b| format!("data:{};base64,{}", pair.media_type, base64_encode(b)))
        .unwrap_or_default();
    ImageDiffDto {
        path: pair.path,
        media_type: pair.media_type,
        old_data_uri,
        new_data_uri,
        old_bytes,
        new_bytes,
    }
}

pub fn worktree_to_dto(w: WorktreeInfo) -> WorktreeDto {
    WorktreeDto {
        path: w.path,
        head: w.head.unwrap_or_default(),
        branch: w.branch.unwrap_or_default(),
        detached: w.detached,
        locked: w.locked,
        prunable: w.prunable,
        is_current: w.is_current,
        is_main: w.is_main,
        is_dirty: w.is_dirty,
    }
}

pub fn tag_page_to_dtos(page: TagPage) -> Vec<TagDto> {
    page.tags
        .into_iter()
        .map(|t| TagDto {
            name: t.name,
            short_oid: t.target_oid.chars().take(7).collect(),
            target_oid: t.target_oid,
            annotated: t.annotated,
            tagger_name: t.tagger_name.unwrap_or_default(),
            created_at_ms: t.created_at_ms.unwrap_or(0) as f64,
            message: t.message.unwrap_or_default(),
        })
        .collect()
}

pub fn created_tag_to_dto(tag: CreatedTag) -> TagDto {
    TagDto {
        name: tag.name,
        short_oid: tag.oid.chars().take(7).collect(),
        target_oid: tag.oid,
        annotated: false,
        tagger_name: String::new(),
        created_at_ms: 0.0,
        message: String::new(),
    }
}

pub fn reflog_page_to_dto(page: ReflogPage) -> ReflogPageDto {
    ReflogPageDto {
        reference: page.r#ref,
        next_offset: page.next_offset.map(|n| n as i32).unwrap_or(-1),
        entries: page
            .entries
            .into_iter()
            .map(|e| ReflogEntryDto {
                index: e.index as u32,
                short_oid: e.oid.chars().take(7).collect(),
                oid: e.oid,
                selector: e.selector,
                message: e.message,
                created_at_ms: e.created_at_ms as f64,
            })
            .collect(),
        backups: page
            .backups
            .into_iter()
            .map(|b| BackupRefDto {
                reference: b.reference,
                short_oid: b.oid.chars().take(7).collect(),
                oid: b.oid,
                kind: b.kind,
                subject: b.subject,
                created_at_ms: b.created_at_ms as f64,
            })
            .collect(),
    }
}

pub fn submodule_to_dto(s: SubmoduleEntry) -> SubmoduleDto {
    let state = match s.state {
        SubmoduleState::Uninitialized => "uninitialized",
        SubmoduleState::UpToDate => "upToDate",
        SubmoduleState::OutOfDate => "outOfDate",
        SubmoduleState::Conflicted => "conflicted",
    };
    SubmoduleDto {
        name: s.name,
        path: s.path,
        url: s.url.unwrap_or_default(),
        recorded_oid: s.recorded_oid.unwrap_or_default(),
        checked_out_oid: s.checked_out_oid.unwrap_or_default(),
        state: state.to_owned(),
    }
}

pub fn compare_result_to_dto(res: CompareResult) -> CompareResultDto {
    CompareResultDto {
        base: res.base,
        head: res.head.unwrap_or_else(|| "WORKTREE".to_owned()),
        base_oid: res.base_oid,
        head_oid: res.head_oid.unwrap_or_default(),
        from_oid: res.from_oid,
        merge_base_oid: res.merge_base_oid.unwrap_or_default(),
        only_in_base: res
            .only_in_base
            .items
            .into_iter()
            .map(|c| CompareCommitDto {
                oid: c.oid,
                short_oid: c.short_oid,
                subject: c.subject,
                author_name: c.author_name,
                authored_at_ms: c.authored_at_ms as f64,
            })
            .collect(),
        only_in_head: res
            .only_in_head
            .items
            .into_iter()
            .map(|c| CompareCommitDto {
                oid: c.oid,
                short_oid: c.short_oid,
                subject: c.subject,
                author_name: c.author_name,
                authored_at_ms: c.authored_at_ms as f64,
            })
            .collect(),
        files: res
            .files
            .items
            .into_iter()
            .map(|f| CompareFileDto {
                path: f.path,
                original_path: f.original_path.unwrap_or_default(),
                kind: f.kind.to_owned(),
            })
            .collect(),
    }
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut chunks = input.chunks_exact(3);
    for chunk in chunks.by_ref() {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
    }
    let rem = chunks.remainder();
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}
