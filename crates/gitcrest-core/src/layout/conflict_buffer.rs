use std::collections::{HashMap, HashSet};

const MAX_EDIT_DISTANCE: usize = 1500;
const MAX_WORD_MERGE_CHARS: usize = 8000;
const MAX_WORD_EDITS: usize = 400;

/// Metadata-only mixed line-ending signature (`'r'` for `\r\n`, `'n'` for `\n`).
/// Mirrors `src/features/workflows/model/editor-line-endings.ts`.
pub fn line_ending_signature(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut sig = String::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' && bytes.get(i + 1) == Some(&b'\n') {
            sig.push('r');
            i += 2;
        } else if bytes[i] == b'\n' {
            sig.push('n');
            i += 1;
        } else {
            i += 1;
        }
    }
    sig
}

fn dominant_eol_from_signature(signature: &str) -> &'static str {
    let mut crlf = 0usize;
    let mut lf = 0usize;
    for b in signature.bytes() {
        if b == b'r' {
            crlf += 1;
        } else if b == b'n' {
            lf += 1;
        }
    }
    if crlf > 0 && crlf >= lf {
        "\r\n"
    } else {
        "\n"
    }
}

/// Restore original per-line `CRLF` / `LF` endings from a signature while applying the dominant
/// original line ending to lines added beyond the original signature length.
pub fn restore_line_endings(text: &str, signature: &str) -> String {
    let sig_bytes = signature.as_bytes();
    let default_eol = dominant_eol_from_signature(signature);
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len() + sig_bytes.len());
    let mut sig_index = 0usize;
    let mut i = 0usize;
    let mut chunk_start = 0usize;

    while i < bytes.len() {
        let (is_crlf, is_lf) = if bytes[i] == b'\r' && bytes.get(i + 1) == Some(&b'\n') {
            (true, false)
        } else if bytes[i] == b'\n' {
            (false, true)
        } else {
            (false, false)
        };
        if is_crlf || is_lf {
            out.push_str(&text[chunk_start..i]);
            let replacement = if sig_index < sig_bytes.len() {
                if sig_bytes[sig_index] == b'r' {
                    "\r\n"
                } else {
                    "\n"
                }
            } else if sig_bytes.is_empty() {
                if is_crlf {
                    "\r\n"
                } else {
                    "\n"
                }
            } else {
                default_eol
            };
            sig_index += 1;
            out.push_str(replacement);
            i += if is_crlf { 2 } else { 1 };
            chunk_start = i;
        } else {
            i += 1;
        }
    }
    out.push_str(&text[chunk_start..]);
    out
}

/// Restore mixed line endings by aligning unchanged lines in `current_normalized` back to
/// `initial_normalized` so removing conflict markers never shifts later lines' original EOLs.
fn restore_line_endings_aligned(
    initial_normalized: &str,
    initial_signature: &str,
    current_normalized: &str,
) -> String {
    let sig_bytes = initial_signature.as_bytes();
    let has_crlf = sig_bytes.contains(&b'r');
    let has_lf = sig_bytes.contains(&b'n');
    let default_eol = dominant_eol_from_signature(initial_signature);

    // Pure-CRLF or pure-LF files do not need line-by-line alignment.
    if !(has_crlf && has_lf) {
        if has_crlf {
            return current_normalized.replace('\n', "\r\n");
        }
        return current_normalized.to_owned();
    }

    let initial_lines = split_lines(initial_normalized);
    let current_lines = split_lines(current_normalized);
    let mut line_eols: Vec<Option<&'static str>> = vec![None; current_lines.len()];

    if let Some(hunks) = diff_lines(&initial_lines, &current_lines, None) {
        let mut a = 0usize;
        let mut b = 0usize;
        for h in hunks {
            while a < h.a_start && b < h.b_start {
                if let Some(&sig_ch) = sig_bytes.get(a) {
                    line_eols[b] = Some(if sig_ch == b'r' { "\r\n" } else { "\n" });
                }
                a += 1;
                b += 1;
            }
            a = h.a_end;
            b = h.b_end;
        }
        while a < initial_lines.len() && b < current_lines.len() {
            if let Some(&sig_ch) = sig_bytes.get(a) {
                line_eols[b] = Some(if sig_ch == b'r' { "\r\n" } else { "\n" });
            }
            a += 1;
            b += 1;
        }
    }

    let bytes = current_normalized.as_bytes();
    let mut out = String::with_capacity(current_normalized.len() + current_lines.len());
    let mut line_idx = 0usize;
    let mut i = 0usize;
    let mut chunk_start = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            out.push_str(&current_normalized[chunk_start..i]);
            let eol = line_eols
                .get(line_idx)
                .and_then(|opt| *opt)
                .unwrap_or(default_eol);
            out.push_str(eol);
            line_idx += 1;
            i += 1;
            chunk_start = i;
        } else {
            i += 1;
        }
    }
    out.push_str(&current_normalized[chunk_start..]);
    out
}

/// Normalize all `\r\n` to `\n` for internal Rope/editor processing.
pub fn normalize_to_lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

// ---------- line-diff.ts port ----------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LineHunk {
    pub a_start: usize,
    pub a_end: usize,
    pub b_start: usize,
    pub b_end: usize,
}

pub fn split_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 0usize;
    for (idx, ch) in text.char_indices() {
        if ch == '\n' {
            out.push(text[start..=idx].to_owned());
            start = idx + 1;
        }
    }
    if start < text.len() {
        out.push(text[start..].to_owned());
    }
    out
}

pub fn diff_lines(a: &[String], b: &[String], max_edits: Option<usize>) -> Option<Vec<LineHunk>> {
    let max_edits = max_edits.unwrap_or(MAX_EDIT_DISTANCE);
    let mut prefix = 0usize;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix < a.len() - prefix
        && suffix < b.len() - prefix
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let mid_a = &a[prefix..a.len() - suffix];
    let mid_b = &b[prefix..b.len() - suffix];
    if mid_a.is_empty() && mid_b.is_empty() {
        return Some(Vec::new());
    }
    let moves = shortest_edit(mid_a, mid_b, max_edits)?;

    let mut hunks = Vec::new();
    let mut a_index = prefix;
    let mut b_index = prefix;
    let mut open: Option<LineHunk> = None;

    for mv in moves {
        match mv {
            Move::Equal => {
                if let Some(h) = open.take() {
                    hunks.push(h);
                }
                a_index += 1;
                b_index += 1;
            }
            Move::Delete => {
                let h = open.get_or_insert(LineHunk {
                    a_start: a_index,
                    a_end: a_index,
                    b_start: b_index,
                    b_end: b_index,
                });
                a_index += 1;
                h.a_end = a_index;
            }
            Move::Insert => {
                let h = open.get_or_insert(LineHunk {
                    a_start: a_index,
                    a_end: a_index,
                    b_start: b_index,
                    b_end: b_index,
                });
                b_index += 1;
                h.b_end = b_index;
            }
        }
    }
    if let Some(h) = open {
        hunks.push(h);
    }
    Some(hunks)
}

#[derive(Clone, Copy)]
enum Move {
    Equal,
    Delete,
    Insert,
}

fn shortest_edit(a: &[String], b: &[String], max_edits: usize) -> Option<Vec<Move>> {
    let n = a.len() as isize;
    let m = b.len() as isize;
    let limit = (a.len() + b.len()).min(max_edits) as isize;
    let offset = limit + 1;
    let mut frontier = vec![0isize; (2 * limit + 3) as usize];
    let mut trace: Vec<Vec<isize>> = Vec::new();

    for d in 0..=limit {
        trace.push(frontier.clone());
        let mut k = -d;
        while k <= d {
            let mut x = if k == -d
                || (k != d
                    && frontier[(offset + k - 1) as usize] < frontier[(offset + k + 1) as usize])
            {
                frontier[(offset + k + 1) as usize]
            } else {
                frontier[(offset + k - 1) as usize] + 1
            };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            frontier[(offset + k) as usize] = x;
            if x >= n && y >= m {
                return Some(backtrack(&trace, n, m, offset));
            }
            k += 2;
        }
    }
    None
}

fn backtrack(trace: &[Vec<isize>], n: isize, m: isize, offset: isize) -> Vec<Move> {
    let mut reversed = Vec::new();
    let mut x = n;
    let mut y = m;
    for d in (0..trace.len()).rev() {
        let d_i = d as isize;
        let frontier = &trace[d];
        let k = x - y;
        let prev_k = if k == -d_i
            || (k != d_i
                && frontier[(offset + k - 1) as usize] < frontier[(offset + k + 1) as usize])
        {
            k + 1
        } else {
            k - 1
        };
        let prev_x = frontier[(offset + prev_k) as usize];
        let prev_y = prev_x - prev_k;
        while x > prev_x && y > prev_y {
            reversed.push(Move::Equal);
            x -= 1;
            y -= 1;
        }
        if d > 0 {
            reversed.push(if x == prev_x {
                Move::Insert
            } else {
                Move::Delete
            });
        }
        x = prev_x;
        y = prev_y;
    }
    reversed.reverse();
    reversed
}

// ---------- merge3.ts port ----------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Merge3Region {
    Stable {
        lines: Vec<String>,
    },
    Ours {
        base: Vec<String>,
        ours: Vec<String>,
        theirs: Vec<String>,
    },
    Theirs {
        base: Vec<String>,
        ours: Vec<String>,
        theirs: Vec<String>,
    },
    Both {
        base: Vec<String>,
        ours: Vec<String>,
        theirs: Vec<String>,
    },
    Conflict {
        base: Vec<String>,
        ours: Vec<String>,
        theirs: Vec<String>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NonConflictingMode {
    All,
    Ours,
    Theirs,
}

#[derive(Clone, Copy)]
struct SideHunk {
    hunk: LineHunk,
    is_ours: bool,
}

pub fn merge3(base: &[String], ours: &[String], theirs: &[String]) -> Option<Vec<Merge3Region>> {
    let ours_hunks = diff_lines(base, ours, None)?;
    let theirs_hunks = diff_lines(base, theirs, None)?;
    let mut hunks: Vec<SideHunk> = ours_hunks
        .into_iter()
        .map(|hunk| SideHunk {
            hunk,
            is_ours: true,
        })
        .chain(theirs_hunks.into_iter().map(|hunk| SideHunk {
            hunk,
            is_ours: false,
        }))
        .collect();
    hunks.sort_by(|l, r| {
        l.hunk
            .a_start
            .cmp(&r.hunk.a_start)
            .then_with(|| l.hunk.a_end.cmp(&r.hunk.a_end))
    });

    let mut regions = Vec::new();
    let mut position = 0usize;
    let mut index = 0usize;
    while index < hunks.len() {
        let mut cluster = vec![hunks[index]];
        let cluster_start = hunks[index].hunk.a_start;
        let mut cluster_end = hunks[index].hunk.a_end;
        index += 1;
        while index < hunks.len() && hunks[index].hunk.a_start <= cluster_end {
            cluster_end = cluster_end.max(hunks[index].hunk.a_end);
            cluster.push(hunks[index]);
            index += 1;
        }
        if cluster_start > position {
            regions.push(Merge3Region::Stable {
                lines: base[position..cluster_start].to_vec(),
            });
        }
        let base_lines = base[cluster_start..cluster_end].to_vec();
        let ours_lines = apply_side(base, ours, &cluster, true, cluster_start, cluster_end);
        let theirs_lines = apply_side(base, theirs, &cluster, false, cluster_start, cluster_end);
        let has_ours = cluster.iter().any(|e| e.is_ours);
        let has_theirs = cluster.iter().any(|e| !e.is_ours);
        let region = match (has_ours, has_theirs) {
            (true, true) if ours_lines == theirs_lines => Merge3Region::Both {
                base: base_lines,
                ours: ours_lines,
                theirs: theirs_lines,
            },
            (true, true) => Merge3Region::Conflict {
                base: base_lines,
                ours: ours_lines,
                theirs: theirs_lines,
            },
            (true, false) => Merge3Region::Ours {
                base: base_lines,
                ours: ours_lines,
                theirs: theirs_lines,
            },
            (false, _) => Merge3Region::Theirs {
                base: base_lines,
                ours: ours_lines,
                theirs: theirs_lines,
            },
        };
        regions.push(region);
        position = cluster_end;
    }
    if position < base.len() {
        regions.push(Merge3Region::Stable {
            lines: base[position..].to_vec(),
        });
    }
    Some(regions)
}

pub fn count_conflicts(regions: &[Merge3Region]) -> usize {
    regions
        .iter()
        .filter(|r| matches!(r, Merge3Region::Conflict { .. }))
        .count()
}

pub fn with_eol(text: &str, line_ending: &str) -> String {
    if text.is_empty() || text.ends_with('\n') {
        text.to_owned()
    } else {
        format!("{text}{line_ending}")
    }
}

pub fn render_merge3(
    regions: &[Merge3Region],
    mode: NonConflictingMode,
    line_ending: &str,
) -> String {
    let mut out = String::new();
    for region in regions {
        match region {
            Merge3Region::Stable { lines } => {
                for l in lines {
                    out.push_str(l);
                }
            }
            Merge3Region::Both { ours, .. } => {
                for l in ours {
                    out.push_str(l);
                }
            }
            Merge3Region::Ours { base, ours, .. } => {
                let chosen = if mode == NonConflictingMode::Theirs {
                    base
                } else {
                    ours
                };
                for l in chosen {
                    out.push_str(l);
                }
            }
            Merge3Region::Theirs { base, theirs, .. } => {
                let chosen = if mode == NonConflictingMode::Ours {
                    base
                } else {
                    theirs
                };
                for l in chosen {
                    out.push_str(l);
                }
            }
            Merge3Region::Conflict { base, ours, theirs } => {
                let o = with_eol(&ours.concat(), line_ending);
                let b = with_eol(&base.concat(), line_ending);
                let t = with_eol(&theirs.concat(), line_ending);
                out.push_str(&format!(
                    "<<<<<<< ours{line_ending}{o}||||||| base{line_ending}{b}======={line_ending}{t}>>>>>>> theirs{line_ending}"
                ));
            }
        }
    }
    out
}

fn apply_side(
    base: &[String],
    side: &[String],
    cluster: &[SideHunk],
    want_ours: bool,
    start: usize,
    end: usize,
) -> Vec<String> {
    let mut out = Vec::new();
    let mut position = start;
    for entry in cluster {
        if entry.is_ours != want_ours {
            continue;
        }
        out.extend_from_slice(&base[position..entry.hunk.a_start]);
        out.extend_from_slice(&side[entry.hunk.b_start..entry.hunk.b_end]);
        position = entry.hunk.a_end;
    }
    out.extend_from_slice(&base[position..end]);
    out
}

// ---------- conflict-blocks.ts port ----------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConflictBlock {
    pub index: usize,
    pub id: String,
    pub start: usize,
    pub end: usize,
    pub ours: String,
    pub theirs: String,
    pub base: Option<String>,
    pub line: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockChoice {
    Ours,
    Theirs,
    Both,
}

pub fn find_conflict_blocks(content: &str) -> Vec<ConflictBlock> {
    let mut lines: Vec<(&str, usize, usize)> = Vec::new();
    let mut offset = 0usize;
    let bytes = content.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\r' && bytes.get(i + 1) == Some(&b'\n') {
            let end = i + 2;
            lines.push((&content[offset..end], offset, end));
            offset = end;
            i = end;
        } else if bytes[i] == b'\n' {
            let end = i + 1;
            lines.push((&content[offset..end], offset, end));
            offset = end;
            i = end;
        } else {
            i += 1;
        }
    }
    if offset < content.len() {
        lines.push((&content[offset..], offset, content.len()));
    }

    let mut blocks = Vec::new();
    let mut seen_ids: HashMap<String, usize> = HashMap::new();
    let mut start_idx = 0usize;
    while start_idx < lines.len() {
        let Some(marker_len) = conflict_start_marker_len(lines[start_idx].0) else {
            start_idx += 1;
            continue;
        };
        let mut sep_idx = None;
        for (idx, (line, _, _)) in lines.iter().enumerate().skip(start_idx + 1) {
            if conflict_start_marker_len(line).is_some() {
                break;
            }
            if is_conflict_separator(line, marker_len) {
                sep_idx = Some(idx);
                break;
            }
        }
        let Some(separator_index) = sep_idx else {
            start_idx += 1;
            continue;
        };
        let mut end_idx = None;
        for (idx, (line, _, _)) in lines.iter().enumerate().skip(separator_index + 1) {
            if conflict_start_marker_len(line).is_some() {
                break;
            }
            if is_conflict_end(line, marker_len) {
                end_idx = Some(idx);
                break;
            }
        }
        let Some(end_index) = end_idx else {
            start_idx += 1;
            continue;
        };
        let base_index = ((start_idx + 1)..separator_index)
            .find(|&idx| is_conflict_base(lines[idx].0, marker_len));
        let ours_end = base_index.unwrap_or(separator_index);
        let ours = content[lines[start_idx].2..lines[ours_end].1].to_owned();
        let theirs = content[lines[separator_index].2..lines[end_index].1].to_owned();
        let base = base_index.map(|b| content[lines[b].2..lines[separator_index].1].to_owned());

        let content_id = format!(
            "{}:{}:{}",
            ours.encode_utf16().count(),
            theirs.encode_utf16().count(),
            fnv1a_base36(&format!("{ours}\0{theirs}"))
        );
        let occurrence = seen_ids.entry(content_id.clone()).or_insert(0);
        let occ = *occurrence;
        *occurrence += 1;

        blocks.push(ConflictBlock {
            index: blocks.len() + 1,
            id: format!("{content_id}#{occ}"),
            start: lines[start_idx].1,
            end: lines[end_index].2,
            ours,
            theirs,
            base,
            line: start_idx + 1,
        });
        start_idx = end_index + 1;
    }
    blocks
}

pub fn replace_conflict_block(content: &str, block: &ConflictBlock, replacement: &str) -> String {
    let mut out =
        String::with_capacity(content.len() - (block.end - block.start) + replacement.len());
    out.push_str(&content[..block.start]);
    out.push_str(replacement);
    out.push_str(&content[block.end..]);
    out
}

pub fn choice_text(block: &ConflictBlock, choice: BlockChoice) -> String {
    match choice {
        BlockChoice::Ours => block.ours.clone(),
        BlockChoice::Theirs => block.theirs.clone(),
        BlockChoice::Both => format!("{}{}", block.ours, block.theirs),
    }
}

pub fn base_for_block(block: &ConflictBlock, regions: Option<&[Merge3Region]>) -> Option<String> {
    if let Some(base) = &block.base {
        return Some(base.clone());
    }
    let regions = regions?;
    let ours = with_eol(&block.ours, "\n");
    let theirs = with_eol(&block.theirs, "\n");
    for region in regions {
        if let Merge3Region::Conflict {
            base,
            ours: r_ours,
            theirs: r_theirs,
        } = region
        {
            if with_eol(&r_ours.concat(), "\n") == ours
                && with_eol(&r_theirs.concat(), "\n") == theirs
            {
                return Some(base.concat());
            }
        }
    }
    None
}

fn strip_line_ending(line: &str) -> &str {
    line.strip_suffix("\r\n")
        .or_else(|| line.strip_suffix('\n'))
        .unwrap_or(line)
}

fn conflict_start_marker_len(line: &str) -> Option<usize> {
    let trimmed = strip_line_ending(line);
    let count = trimmed.bytes().take_while(|&b| b == b'<').count();
    if count < 7 {
        return None;
    }
    let rest = &trimmed[count..];
    (rest.is_empty() || rest.starts_with(' ')).then_some(count)
}

fn is_conflict_separator(line: &str, marker_len: usize) -> bool {
    let trimmed = strip_line_ending(line);
    trimmed.len() == marker_len && trimmed.bytes().all(|b| b == b'=')
}

fn is_conflict_end(line: &str, marker_len: usize) -> bool {
    let trimmed = strip_line_ending(line);
    if trimmed.len() < marker_len || !trimmed.as_bytes()[..marker_len].iter().all(|&b| b == b'>') {
        return false;
    }
    let rest = &trimmed[marker_len..];
    rest.is_empty() || rest.starts_with(' ')
}

fn is_conflict_base(line: &str, marker_len: usize) -> bool {
    let trimmed = strip_line_ending(line);
    if trimmed.len() < marker_len || !trimmed.as_bytes()[..marker_len].iter().all(|&b| b == b'|') {
        return false;
    }
    let rest = &trimmed[marker_len..];
    rest.is_empty() || rest.starts_with(' ')
}

fn fnv1a_base36(text: &str) -> String {
    let mut value: u32 = 0x811c_9dc5;
    for unit in text.encode_utf16() {
        value ^= unit as u32;
        value = value.wrapping_mul(0x0100_0193);
    }
    to_base36(value)
}

fn to_base36(mut value: u32) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut chars = Vec::new();
    while value > 0 {
        chars.push(DIGITS[(value % 36) as usize] as char);
        value /= 36;
    }
    chars.into_iter().rev().collect()
}

// ---------- smart-merge.ts port ----------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SmartMergeOutcome {
    Merged(String),
    Overlapping,
    Unknown,
}

#[derive(Clone, PartialEq, Eq)]
struct TokenEdit {
    a_start: usize,
    a_end: usize,
    tokens: Vec<String>,
}

pub fn smart_merge(base: &str, ours: &str, theirs: &str) -> Option<String> {
    if ours == theirs || theirs == base {
        return Some(ours.to_owned());
    }
    if ours == base {
        return Some(theirs.to_owned());
    }
    if let Some(by_line) = merge_tokens(
        &split_lines(base),
        &split_lines(ours),
        &split_lines(theirs),
        false,
        None,
    ) {
        return Some(by_line);
    }
    if base.len().max(ours.len()).max(theirs.len()) > MAX_WORD_MERGE_CHARS {
        return None;
    }
    merge_tokens(
        &tokenize_words(base),
        &tokenize_words(ours),
        &tokenize_words(theirs),
        true,
        Some(MAX_WORD_EDITS),
    )
}

pub fn smart_merge_block(
    block: &ConflictBlock,
    regions: Option<&[Merge3Region]>,
) -> SmartMergeOutcome {
    let ours = with_eol(&block.ours, "\n");
    let theirs = with_eol(&block.theirs, "\n");
    if ours == theirs {
        return SmartMergeOutcome::Merged(block.ours.clone());
    }
    if let Some(base) = &block.base {
        return match smart_merge(base, &block.ours, &block.theirs) {
            Some(text) => SmartMergeOutcome::Merged(text),
            None => SmartMergeOutcome::Overlapping,
        };
    }
    for region in regions.unwrap_or(&[]) {
        let Merge3Region::Conflict {
            base,
            ours: r_ours,
            theirs: r_theirs,
        } = region
        else {
            continue;
        };
        let prefix = common_prefix(r_ours, r_theirs);
        let suffix = common_suffix(r_ours, r_theirs, prefix);
        if with_eol(&r_ours[prefix..r_ours.len() - suffix].concat(), "\n") != ours {
            continue;
        }
        if with_eol(&r_theirs[prefix..r_theirs.len() - suffix].concat(), "\n") != theirs {
            continue;
        }
        let merged = smart_merge(&base.concat(), &r_ours.concat(), &r_theirs.concat());
        let head = r_ours[..prefix].concat();
        let tail = r_ours[r_ours.len() - suffix..].concat();
        if let Some(m) = merged {
            if m.len() >= head.len() + tail.len() && m.starts_with(&head) && m.ends_with(&tail) {
                return SmartMergeOutcome::Merged(m[head.len()..m.len() - tail.len()].to_owned());
            }
        }
        return SmartMergeOutcome::Overlapping;
    }
    SmartMergeOutcome::Unknown
}

pub fn apply_smart_merge(
    content: &str,
    blocks: &[ConflictBlock],
    outcomes: &[SmartMergeOutcome],
) -> (String, usize) {
    let mut next = content.to_owned();
    let mut merged = 0usize;
    for index in (0..blocks.len()).rev() {
        if let Some(SmartMergeOutcome::Merged(text)) = outcomes.get(index) {
            next = replace_conflict_block(&next, &blocks[index], text);
            merged += 1;
        }
    }
    (next, merged)
}

fn tokenize_words(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '\r' {
            if chars.get(i + 1) == Some(&'\n') {
                tokens.push("\r\n".to_owned());
                i += 2;
            } else {
                tokens.push("\r".to_owned());
                i += 1;
            }
        } else if ch == '\n' {
            tokens.push("\n".to_owned());
            i += 1;
        } else if ch.is_whitespace() {
            let start = i;
            while i < chars.len()
                && chars[i].is_whitespace()
                && chars[i] != '\r'
                && chars[i] != '\n'
            {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
        } else if ch.is_alphanumeric() || ch == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
        } else {
            tokens.push(ch.to_string());
            i += 1;
        }
    }
    tokens
}

fn merge_tokens(
    base: &[String],
    ours: &[String],
    theirs: &[String],
    separated: bool,
    max_edits: Option<usize>,
) -> Option<String> {
    let ours_hunks = diff_lines(base, ours, max_edits)?;
    let theirs_hunks = diff_lines(base, theirs, max_edits)?;
    let ours_edits: Vec<TokenEdit> = ours_hunks
        .into_iter()
        .map(|h| TokenEdit {
            a_start: h.a_start,
            a_end: h.a_end,
            tokens: ours[h.b_start..h.b_end].to_vec(),
        })
        .collect();
    let theirs_edits: Vec<TokenEdit> = theirs_hunks
        .into_iter()
        .map(|h| TokenEdit {
            a_start: h.a_start,
            a_end: h.a_end,
            tokens: theirs[h.b_start..h.b_end].to_vec(),
        })
        .collect();

    let mut edits = ours_edits.clone();
    for edit in theirs_edits {
        if ours_edits.contains(&edit) {
            continue;
        }
        if ours_edits
            .iter()
            .any(|other| clashes(&edit, other, separated))
        {
            return None;
        }
        edits.push(edit);
    }
    edits.sort_by_key(|e| e.a_start);
    let mut out = String::new();
    let mut position = 0usize;
    for edit in edits {
        for tok in &base[position..edit.a_start] {
            out.push_str(tok);
        }
        for tok in &edit.tokens {
            out.push_str(tok);
        }
        position = edit.a_end;
    }
    for tok in &base[position..] {
        out.push_str(tok);
    }
    Some(out)
}

fn clashes(left: &TokenEdit, right: &TokenEdit, separated: bool) -> bool {
    let touching = left.a_start <= right.a_end && right.a_start <= left.a_end;
    if separated || left.a_start == left.a_end || right.a_start == right.a_end {
        return touching;
    }
    left.a_start < right.a_end && right.a_start < left.a_end
}

fn common_prefix(left: &[String], right: &[String]) -> usize {
    left.iter()
        .zip(right.iter())
        .take_while(|(a, b)| a == b)
        .count()
}

fn common_suffix(left: &[String], right: &[String], prefix: usize) -> usize {
    let max = (left.len() - prefix).min(right.len() - prefix);
    let mut count = 0;
    while count < max && left[left.len() - 1 - count] == right[right.len() - 1 - count] {
        count += 1;
    }
    count
}

// ---------- ConflictBuffer: Unified Transaction Undo/Redo + Byte-Exact EOL Preservation ----------

/// Stateful 3-pane conflict editor buffer owned by Rust and bound to `<NativeConflictView />`.
/// All programmatic block accepts and manual edits share one Undo/Redo stack, and `serialize_for_disk()`
/// restores original mixed `CRLF`/`LF` line endings byte-for-byte.
#[derive(Clone, Debug)]
pub struct ConflictBuffer {
    pub ours_normalized: String,
    pub theirs_normalized: String,
    pub base_normalized: Option<String>,
    pub merged_normalized: String,
    original_signature: String,
    original_had_eof_newline: bool,
    initial_merged_normalized: String,
    regions: Option<Vec<Merge3Region>>,
    undo_stack: Vec<String>,
    redo_stack: Vec<String>,
    revision: u64,
}

impl ConflictBuffer {
    pub fn new(ours_raw: &str, theirs_raw: &str, base_raw: Option<&str>, merged_raw: &str) -> Self {
        let original_signature = line_ending_signature(merged_raw);
        let original_had_eof_newline = merged_raw.ends_with('\n');
        let ours_normalized = normalize_to_lf(ours_raw);
        let theirs_normalized = normalize_to_lf(theirs_raw);
        let base_normalized = base_raw.map(normalize_to_lf);
        let merged_normalized = normalize_to_lf(merged_raw);
        let regions = base_normalized.as_deref().and_then(|b| {
            merge3(
                &split_lines(b),
                &split_lines(&ours_normalized),
                &split_lines(&theirs_normalized),
            )
        });
        Self {
            ours_normalized,
            theirs_normalized,
            base_normalized,
            initial_merged_normalized: merged_normalized.clone(),
            merged_normalized,
            original_signature,
            original_had_eof_newline,
            regions,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            revision: 0,
        }
    }

    pub fn blocks(&self) -> Vec<ConflictBlock> {
        find_conflict_blocks(&self.merged_normalized)
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// Return 0-based line indices highlighted in `ours_normalized` and `theirs_normalized`
    /// for changed/conflicting regions, plus 0-based `(ours_line, theirs_line)` anchors per conflict region.
    pub fn side_highlights(&self) -> (HashSet<usize>, HashSet<usize>, Vec<(usize, usize)>) {
        let mut ours_set = HashSet::new();
        let mut theirs_set = HashSet::new();
        let mut conflict_anchors = Vec::new();
        if let Some(ref regions) = self.regions {
            let mut o_line = 0usize;
            let mut t_line = 0usize;
            for region in regions {
                match region {
                    Merge3Region::Stable { lines } => {
                        o_line += lines.len();
                        t_line += lines.len();
                    }
                    Merge3Region::Ours { ours, theirs, .. } => {
                        for i in o_line..o_line + ours.len() {
                            ours_set.insert(i);
                        }
                        o_line += ours.len();
                        t_line += theirs.len();
                    }
                    Merge3Region::Theirs { ours, theirs, .. } => {
                        for i in t_line..t_line + theirs.len() {
                            theirs_set.insert(i);
                        }
                        o_line += ours.len();
                        t_line += theirs.len();
                    }
                    Merge3Region::Both { ours, theirs, .. } => {
                        for i in o_line..o_line + ours.len() {
                            ours_set.insert(i);
                        }
                        for i in t_line..t_line + theirs.len() {
                            theirs_set.insert(i);
                        }
                        o_line += ours.len();
                        t_line += theirs.len();
                    }
                    Merge3Region::Conflict { ours, theirs, .. } => {
                        conflict_anchors.push((o_line, t_line));
                        for i in o_line..o_line + ours.len() {
                            ours_set.insert(i);
                        }
                        for i in t_line..t_line + theirs.len() {
                            theirs_set.insert(i);
                        }
                        o_line += ours.len();
                        t_line += theirs.len();
                    }
                }
            }
            return (ours_set, theirs_set, conflict_anchors);
        }
        let o_lines = split_lines(&self.ours_normalized);
        let t_lines = split_lines(&self.theirs_normalized);
        if let Some(hunks) = diff_lines(&o_lines, &t_lines, None) {
            for h in hunks {
                conflict_anchors.push((h.a_start, h.b_start));
                for i in h.a_start..h.a_end {
                    ours_set.insert(i);
                }
                for i in h.b_start..h.b_end {
                    theirs_set.insert(i);
                }
            }
        }
        (ours_set, theirs_set, conflict_anchors)
    }

    pub fn is_dirty(&self) -> bool {
        self.merged_normalized != self.initial_merged_normalized
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    /// Record a manual or programmatic replacement as a single Undo/Redo transaction.
    pub fn apply_text(&mut self, next_text: String) {
        let next_normalized = normalize_to_lf(&next_text);
        if next_normalized == self.merged_normalized {
            return;
        }
        let prev = std::mem::replace(&mut self.merged_normalized, next_normalized);
        self.undo_stack.push(prev);
        self.redo_stack.clear();
        self.revision = self.revision.wrapping_add(1);
    }

    /// Accept `Ours`, `Theirs`, or `Both` for the 1-based conflict block `block_index`
    /// (`0` targets the first remaining unresolved conflict block).
    pub fn accept_block(&mut self, block_index: usize, choice: BlockChoice) -> bool {
        let blocks = self.blocks();
        let block = if block_index == 0 {
            blocks.first()
        } else {
            blocks.iter().find(|b| b.index == block_index)
        };
        let Some(block) = block else {
            return false;
        };
        let replacement = choice_text(block, choice);
        let next = replace_conflict_block(&self.merged_normalized, block, &replacement);
        self.apply_text(next);
        true
    }

    /// Attempt Smart Merge on the 1-based conflict block `block_index`
    /// (`0` targets the first remaining unresolved conflict block).
    pub fn smart_merge_block_at(&mut self, block_index: usize) -> SmartMergeOutcome {
        let blocks = self.blocks();
        let block = if block_index == 0 {
            blocks.first()
        } else {
            blocks.iter().find(|b| b.index == block_index)
        };
        let Some(block) = block else {
            return SmartMergeOutcome::Unknown;
        };
        let outcome = smart_merge_block(block, self.regions.as_deref());
        if let SmartMergeOutcome::Merged(ref text) = outcome {
            let next = replace_conflict_block(&self.merged_normalized, block, text);
            self.apply_text(next);
        }
        outcome
    }

    pub fn undo(&mut self) -> bool {
        let Some(prev) = self.undo_stack.pop() else {
            return false;
        };
        let current = std::mem::replace(&mut self.merged_normalized, prev);
        self.redo_stack.push(current);
        self.revision = self.revision.wrapping_add(1);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(next) = self.redo_stack.pop() else {
            return false;
        };
        let current = std::mem::replace(&mut self.merged_normalized, next);
        self.undo_stack.push(current);
        self.revision = self.revision.wrapping_add(1);
        true
    }

    /// Serialize the merged buffer back to disk preserving original mixed `CRLF`/`LF` line endings
    /// and EOF trailing-newline fidelity.
    pub fn serialize_for_disk(&self) -> String {
        let mut restored = restore_line_endings_aligned(
            &self.initial_merged_normalized,
            &self.original_signature,
            &self.merged_normalized,
        );
        if !self.original_had_eof_newline && !self.merged_normalized.ends_with('\n') {
            // Preserve absence of trailing newline.
            while restored.ends_with('\n') || restored.ends_with('\r') {
                restored.pop();
            }
        }
        restored
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revision_tracks_edits_and_history_but_not_noops() {
        let mut buf = ConflictBuffer::new("one", "two", None, "one");
        buf.apply_text("one".into());
        assert_eq!(buf.revision(), 0);
        buf.apply_text("two".into());
        assert_eq!(buf.revision(), 1);
        assert!(buf.undo());
        assert_eq!(buf.revision(), 2);
        assert!(buf.redo());
        assert_eq!(buf.revision(), 3);
        assert!(!buf.redo());
        assert_eq!(buf.revision(), 3);
    }

    #[test]
    fn mixed_crlf_lf_and_eof_newline_survive_conflict_resolution_round_trip() {
        let raw_merged = "line1\r\n<<<<<<< ours\r\nours_val\r\n=======\r\ntheirs_val\r\n>>>>>>> theirs\r\nline_lf\nlast_no_eol";
        let mut buf = ConflictBuffer::new(
            "line1\r\nours_val\r\nline_lf\nlast_no_eol",
            "line1\r\ntheirs_val\r\nline_lf\nlast_no_eol",
            Some("line1\r\nbase_val\r\nline_lf\nlast_no_eol"),
            raw_merged,
        );
        assert_eq!(buf.blocks().len(), 1);
        assert!(!buf.is_dirty());

        // Accept ours -> enters unified undo stack.
        assert!(buf.accept_block(1, BlockChoice::Ours));
        assert!(buf.is_dirty());
        assert_eq!(buf.blocks().len(), 0);
        let on_disk = buf.serialize_for_disk();
        assert_eq!(on_disk, "line1\r\nours_val\r\nline_lf\nlast_no_eol");
        assert!(!on_disk.ends_with('\n'));

        // Single Ctrl+Z reverts the programmatic block accept cleanly.
        assert!(buf.undo());
        assert_eq!(buf.blocks().len(), 1);
        assert!(!buf.is_dirty());
        assert!(buf.redo());
        assert_eq!(buf.blocks().len(), 0);
    }

    #[test]
    fn pure_crlf_added_lines_and_crlf_apply_text_stay_consistent() {
        let raw_merged = "a\r\n<<<<<<< ours\r\nb1\r\n=======\r\nb2\r\n>>>>>>> theirs\r\nc\r\n";
        let mut buf = ConflictBuffer::new(
            "a\r\nb1\r\nc\r\n",
            "a\r\nb2\r\nc\r\n",
            Some("a\r\nb0\r\nc\r\n"),
            raw_merged,
        );
        // Feeding CRLF text matching initial content via apply_text must normalize and stay clean.
        buf.apply_text(raw_merged.to_owned());
        assert!(!buf.is_dirty());

        // Adding more lines than the original conflicted file must preserve CRLF on all lines.
        buf.apply_text(
            "a\r\nnew1\r\nnew2\r\nnew3\r\nnew4\r\nnew5\r\nnew6\r\nnew7\r\nc\r\n".to_owned(),
        );
        assert!(buf.is_dirty());
        let serialized = buf.serialize_for_disk();
        assert_eq!(
            serialized,
            "a\r\nnew1\r\nnew2\r\nnew3\r\nnew4\r\nnew5\r\nnew6\r\nnew7\r\nc\r\n"
        );
    }

    #[test]
    fn smart_merge_combines_non_overlapping_word_and_adjacent_line_edits() {
        let base = "alpha = 1\nbeta = 2\n";
        let ours = "alpha = 10\nbeta = 2\n";
        let theirs = "alpha = 1\nbeta = 20\n";
        assert_eq!(
            smart_merge(base, ours, theirs).as_deref(),
            Some("alpha = 10\nbeta = 20\n")
        );

        let line_base = "call(foo, bar, baz)\n";
        let line_ours = "call(FOO, bar, baz)\n";
        let line_theirs = "call(foo, bar, BAZ)\n";
        assert_eq!(
            smart_merge(line_base, line_ours, line_theirs).as_deref(),
            Some("call(FOO, bar, BAZ)\n")
        );
    }
}
