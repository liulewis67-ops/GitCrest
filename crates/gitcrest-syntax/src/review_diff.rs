use std::collections::{BTreeMap, HashMap, HashSet};

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::{
    registry::{BuiltinLanguageId, LanguageSyntax, SyntaxRegistry},
    structure::{extract_source_declarations, LineRange, SourceDeclaration, StructureKind},
};

pub const OTHER_STRUCTURE_ID: &str = "other:";
const IMPORTS_ID: &str = "imports:";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffSide {
    Old,
    New,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideLine {
    pub side: DiffSide,
    pub line: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeFactKind {
    Added,
    Removed,
    Parameters,
    ReturnType,
    Body,
    Declaration,
    Modifiers,
    Annotations,
    Comments,
    Formatting,
    Content,
    Value,
    Debug,
    Members,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFact {
    pub kind: ChangeFactKind,
    pub at: SideLine,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowSelection {
    pub hunk_index: usize,
    pub row_index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side: Option<DiffSide>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewStructureKind {
    Imports,
    Function,
    Method,
    Property,
    Variable,
    Constant,
    Class,
    Interface,
    Struct,
    Enum,
    Trait,
    Impl,
    Module,
    Type,
    Macro,
    Rule,
    Section,
    Key,
    Other,
}

impl From<StructureKind> for ReviewStructureKind {
    fn from(kind: StructureKind) -> Self {
        match kind {
            StructureKind::Imports => Self::Imports,
            StructureKind::Function => Self::Function,
            StructureKind::Method => Self::Method,
            StructureKind::Property => Self::Property,
            StructureKind::Variable => Self::Variable,
            StructureKind::Constant => Self::Constant,
            StructureKind::Class => Self::Class,
            StructureKind::Interface => Self::Interface,
            StructureKind::Struct => Self::Struct,
            StructureKind::Enum => Self::Enum,
            StructureKind::Trait => Self::Trait,
            StructureKind::Impl => Self::Impl,
            StructureKind::Module => Self::Module,
            StructureKind::Type => Self::Type,
            StructureKind::Macro => Self::Macro,
            StructureKind::Rule => Self::Rule,
            StructureKind::Section => Self::Section,
            StructureKind::Key => Self::Key,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StructureChangeStatus {
    Added,
    Removed,
    Modified,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoiseKind {
    Formatting,
    Comments,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAtom {
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub owners: Vec<String>,
    pub old_owners: Vec<String>,
    pub new_owners: Vec<String>,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    pub debug: bool,
    pub introduces: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selection: Option<RowSelection>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewStructure {
    pub id: String,
    pub kind: ReviewStructureKind,
    pub name: String,
    pub parent_id: Option<String>,
    pub depth: usize,
    pub status: StructureChangeStatus,
    pub facts: Vec<ChangeFact>,
    pub atoms: Vec<usize>,
    pub shared_atoms: Vec<usize>,
    pub member_atoms: Vec<usize>,
    pub reliable: bool,
    pub anchor: SideLine,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise: Option<NoiseKind>,
    pub fingerprint: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeReviewAnalysis {
    pub revision: String,
    pub structures: Vec<ReviewStructure>,
    pub atoms: Vec<ReviewAtom>,
    pub row_atoms: BTreeMap<String, usize>,
    pub partial: bool,
    pub debug_atoms: Vec<usize>,
    pub definers: BTreeMap<String, Vec<usize>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CodeReviewResult {
    Ready(CodeReviewAnalysis),
    Stale,
}

/// Language-agnostic diff row input (matches `gitcrest_core::DiffRow`).
#[derive(Clone, Debug)]
pub struct DiffRowInput {
    pub is_change: bool,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
}

#[derive(Clone, Debug)]
pub struct DiffHunkInput {
    pub rows: Vec<DiffRowInput>,
}

#[derive(Clone, Debug)]
pub struct DiffDocumentInput {
    pub revision: String,
    pub hunks: Vec<DiffHunkInput>,
}

pub struct CodeReviewInput<'a> {
    pub full_document: &'a DiffDocumentInput,
    pub hunks_document: Option<&'a DiffDocumentInput>,
    pub old_declarations: &'a [SourceDeclaration],
    pub new_declarations: &'a [SourceDeclaration],
    pub recovered: bool,
    pub syntax: Option<&'a LanguageSyntax>,
}

pub fn row_key(hunk_index: usize, row_index: usize) -> String {
    format!("{hunk_index}:{row_index}")
}

/// Convenience helper: parse both sides of `full_document` with native Tree-sitter and analyze.
pub fn analyze_file_diff(
    registry: &SyntaxRegistry,
    language: BuiltinLanguageId,
    full_document: &DiffDocumentInput,
    hunks_document: Option<&DiffDocumentInput>,
) -> CodeReviewResult {
    let (old_source, new_source) = reconstruct_sources(full_document);
    let old_extracted = extract_source_declarations(registry, language, &old_source);
    let new_extracted = extract_source_declarations(registry, language, &new_source);
    let syntax = registry.syntax_traits(language);
    analyze_code_review(CodeReviewInput {
        full_document,
        hunks_document,
        old_declarations: &old_extracted.declarations,
        new_declarations: &new_extracted.declarations,
        recovered: old_extracted.recovered || new_extracted.recovered,
        syntax: Some(&syntax),
    })
}

fn reconstruct_sources(full_document: &DiffDocumentInput) -> (String, String) {
    let mut old_lines: Vec<String> = Vec::new();
    let mut new_lines: Vec<String> = Vec::new();
    for hunk in &full_document.hunks {
        for row in &hunk.rows {
            if let (Some(line), Some(text)) = (row.old_line, &row.old_text) {
                let idx = line as usize;
                if old_lines.len() < idx {
                    old_lines.resize(idx, String::new());
                }
                old_lines[idx - 1] = text.clone();
            }
            if let (Some(line), Some(text)) = (row.new_line, &row.new_text) {
                let idx = line as usize;
                if new_lines.len() < idx {
                    new_lines.resize(idx, String::new());
                }
                new_lines[idx - 1] = text.clone();
            }
        }
    }
    (old_lines.join("\n"), new_lines.join("\n"))
}

pub fn analyze_code_review(input: CodeReviewInput<'_>) -> CodeReviewResult {
    let mut atoms: Vec<ReviewAtom> = Vec::new();
    let mut atom_texts: Vec<String> = Vec::new();
    let mut block_of_atom: Vec<i64> = Vec::new();
    let mut old_text_by_line: HashMap<u32, &str> = HashMap::new();
    let mut new_text_by_line: HashMap<u32, &str> = HashMap::new();
    let mut block: i64 = -1;

    for hunk in &input.full_document.hunks {
        let mut previous_was_change = false;
        for row in &hunk.rows {
            if let (Some(line), Some(text)) = (row.old_line, row.old_text.as_deref()) {
                old_text_by_line.insert(line, text);
            }
            if let (Some(line), Some(text)) = (row.new_line, row.new_text.as_deref()) {
                new_text_by_line.insert(line, text);
            }
            if !row.is_change {
                previous_was_change = false;
                continue;
            }
            if !previous_was_change {
                block += 1;
            }
            previous_was_change = true;
            atoms.push(ReviewAtom {
                old_line: row.old_line,
                new_line: row.new_line,
                owners: Vec::new(),
                old_owners: Vec::new(),
                new_owners: Vec::new(),
                old_text: row.old_text.clone(),
                new_text: row.new_text.clone(),
                debug: false,
                introduces: Vec::new(),
                selection: None,
            });
            atom_texts.push(format!(
                "{}\0{}",
                row.old_text.as_deref().unwrap_or(""),
                row.new_text.as_deref().unwrap_or("")
            ));
            block_of_atom.push(block);
        }
    }

    let mut row_atoms: BTreeMap<String, usize> = BTreeMap::new();
    if let Some(hunks_doc) = input.hunks_document {
        let mut atom_by_lines: HashMap<(Option<u32>, Option<u32>), usize> =
            HashMap::with_capacity(atoms.len());
        for (index, atom) in atoms.iter().enumerate() {
            atom_by_lines.insert((atom.old_line, atom.new_line), index);
        }
        let mut matched = 0usize;
        for (hunk_index, hunk) in hunks_doc.hunks.iter().enumerate() {
            for (row_index, row) in hunk.rows.iter().enumerate() {
                if let Some(old_line) = row.old_line {
                    if old_text_by_line.get(&old_line).copied() != row.old_text.as_deref() {
                        return CodeReviewResult::Stale;
                    }
                }
                if let Some(new_line) = row.new_line {
                    if new_text_by_line.get(&new_line).copied() != row.new_text.as_deref() {
                        return CodeReviewResult::Stale;
                    }
                }
                if !row.is_change {
                    continue;
                }
                let Some(&atom_index) = atom_by_lines.get(&(row.old_line, row.new_line)) else {
                    return CodeReviewResult::Stale;
                };
                if atoms[atom_index].selection.is_some() {
                    return CodeReviewResult::Stale;
                }
                atoms[atom_index].selection = Some(RowSelection {
                    hunk_index,
                    row_index,
                    side: None,
                });
                row_atoms.insert(row_key(hunk_index, row_index), atom_index);
                matched += 1;
            }
        }
        if matched != atoms.len() {
            return CodeReviewResult::Stale;
        }
    }

    let old_declarations = reconcile_overloads(input.old_declarations, input.new_declarations);
    let old_owners = paint_owners(&old_declarations);
    let new_owners = paint_owners(input.new_declarations);
    let mut partial = input.recovered;

    for atom in &mut atoms {
        atom.old_owners = match atom.old_line {
            None => Vec::new(),
            Some(line) => old_owners
                .get(&line)
                .cloned()
                .unwrap_or_else(|| vec![OTHER_STRUCTURE_ID.to_owned()]),
        };
        atom.new_owners = match atom.new_line {
            None => Vec::new(),
            Some(line) => new_owners
                .get(&line)
                .cloned()
                .unwrap_or_else(|| vec![OTHER_STRUCTURE_ID.to_owned()]),
        };
        let mut combined = Vec::new();
        for owner in atom.old_owners.iter().chain(atom.new_owners.iter()) {
            if !combined.contains(owner) {
                combined.push(owner.clone());
            }
        }
        atom.owners = combined;
    }
    adopt_blank_lines(&mut atoms, &atom_texts, &block_of_atom);

    let syntax = input.syntax;
    let debug_patterns = compile_patterns(syntax.map(|s| s.debug_patterns.as_slice()));
    let mut old_words: HashSet<String> = HashSet::new();
    for text in old_text_by_line.values() {
        for word in words(text, syntax) {
            old_words.insert(word);
        }
    }
    let mut debug_atoms = Vec::new();
    for (index, atom) in atoms.iter_mut().enumerate() {
        let Some(new_text) = atom.new_text.as_deref() else {
            continue;
        };
        let stripped = strip_comments(new_text, syntax);
        atom.debug = debug_patterns.iter().any(|re| re.is_match(&stripped));
        if atom.debug {
            debug_atoms.push(index);
        }
        let mut introduced = Vec::new();
        for word in words(new_text, syntax) {
            if !old_words.contains(&word) && !introduced.contains(&word) {
                introduced.push(word);
            }
        }
        atom.introduces = introduced;
    }

    let merged = merge_declarations(&old_declarations, input.new_declarations);
    let merged_by_key: HashMap<&str, usize> = merged
        .iter()
        .enumerate()
        .map(|(i, m)| (m.key.as_str(), i))
        .collect();

    let mut own_atoms: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, atom) in atoms.iter().enumerate() {
        for owner in &atom.owners {
            own_atoms.entry(owner.clone()).or_default().push(index);
        }
    }

    let mut listed: HashSet<String> = HashSet::new();
    for owner in own_atoms.keys() {
        let mut current = Some(owner.as_str());
        while let Some(key) = current {
            if let Some(&idx) = merged_by_key.get(key) {
                if !listed.insert(key.to_owned()) {
                    break;
                }
                current = merged[idx].parent_key.as_deref();
            } else {
                break;
            }
        }
    }

    let mut member_atoms: HashMap<String, HashSet<usize>> = HashMap::new();
    for (owner, indices) in &own_atoms {
        let mut parent = merged_by_key
            .get(owner.as_str())
            .and_then(|&idx| merged[idx].parent_key.as_deref());
        while let Some(parent_key) = parent {
            let entry = member_atoms.entry(parent_key.to_owned()).or_default();
            for &idx in indices {
                entry.insert(idx);
            }
            parent = merged_by_key
                .get(parent_key)
                .and_then(|&idx| merged[idx].parent_key.as_deref());
        }
    }

    let mut structures: Vec<ReviewStructure> = Vec::new();
    for entry in &merged {
        if !listed.contains(&entry.key) {
            continue;
        }
        let own = own_atoms.get(&entry.key).cloned().unwrap_or_default();
        let own_set: HashSet<usize> = own.iter().copied().collect();
        let mut members: Vec<usize> = member_atoms
            .get(&entry.key)
            .into_iter()
            .flat_map(|set| set.iter().copied())
            .filter(|idx| !own_set.contains(idx))
            .collect();
        members.sort_unstable();

        let reliable = entry.old.as_ref().is_none_or(|d| d.reliable)
            && entry.new.as_ref().is_none_or(|d| d.reliable);
        if !reliable && !own.is_empty() {
            partial = true;
        }
        let noise = if reliable && entry.old.is_some() && entry.new.is_some() && !entry.ambiguous {
            noise_of(&own, &atoms, syntax)
        } else {
            None
        };
        let raw_facts = if reliable {
            describe(entry, &own, &members, &atoms, syntax)
        } else {
            Vec::new()
        };
        let debug_atom = own
            .iter()
            .filter_map(|&idx| atoms.get(idx))
            .find(|atom| atom.debug);

        let mut facts = Vec::new();
        if let (Some(noise_kind), Some(&first_own)) = (noise, own.first()) {
            facts.push(ChangeFact {
                kind: match noise_kind {
                    NoiseKind::Formatting => ChangeFactKind::Formatting,
                    NoiseKind::Comments => ChangeFactKind::Comments,
                },
                at: atom_line(&atoms[first_own]),
            });
        } else {
            facts.extend(
                raw_facts
                    .iter()
                    .copied()
                    .filter(|fact| fact.kind != ChangeFactKind::Members),
            );
        }
        if let Some(dbg) = debug_atom {
            facts.push(ChangeFact {
                kind: ChangeFactKind::Debug,
                at: atom_line(dbg),
            });
        }
        facts.extend(
            raw_facts
                .iter()
                .copied()
                .filter(|fact| fact.kind == ChangeFactKind::Members),
        );

        let status = match (&entry.old, &entry.new) {
            (Some(_), Some(_)) => StructureChangeStatus::Modified,
            (None, Some(_)) => {
                if entry.ambiguous {
                    StructureChangeStatus::Modified
                } else {
                    StructureChangeStatus::Added
                }
            }
            (Some(_), None) => {
                if entry.ambiguous {
                    StructureChangeStatus::Modified
                } else {
                    StructureChangeStatus::Removed
                }
            }
            (None, None) => StructureChangeStatus::Modified,
        };
        let shared_atoms = own
            .iter()
            .copied()
            .filter(|&idx| atoms[idx].owners.len() > 1)
            .collect();
        let anchor_indexes = if !own.is_empty() { &own } else { &members };
        let anchor = anchor_of(Some(entry), anchor_indexes, &atoms);
        let own_texts: Vec<&str> = own.iter().map(|&idx| atom_texts[idx].as_str()).collect();
        let fp = fingerprint(&own_texts);
        let detail = entry
            .new
            .as_ref()
            .and_then(|d| d.detail.clone())
            .or_else(|| entry.old.as_ref().and_then(|d| d.detail.clone()));

        structures.push(ReviewStructure {
            id: entry.key.clone(),
            kind: entry.kind.into(),
            name: entry.name.clone(),
            parent_id: entry.parent_key.clone(),
            depth: entry.depth,
            status,
            facts,
            atoms: own,
            shared_atoms,
            member_atoms: members,
            reliable,
            anchor,
            detail,
            noise,
            fingerprint: fp,
        });
    }

    if let Some(other) = own_atoms.get(OTHER_STRUCTURE_ID).filter(|v| !v.is_empty()) {
        let shared_atoms = other
            .iter()
            .copied()
            .filter(|&idx| atoms[idx].owners.len() > 1)
            .collect();
        let texts: Vec<&str> = other.iter().map(|&idx| atom_texts[idx].as_str()).collect();
        structures.push(ReviewStructure {
            id: OTHER_STRUCTURE_ID.to_owned(),
            kind: ReviewStructureKind::Other,
            name: String::new(),
            parent_id: None,
            depth: 0,
            status: StructureChangeStatus::Modified,
            facts: Vec::new(),
            atoms: other.clone(),
            shared_atoms,
            member_atoms: Vec::new(),
            reliable: true,
            anchor: anchor_of(None, other, &atoms),
            detail: None,
            noise: None,
            fingerprint: fingerprint(&texts),
        });
    }

    let mut definers: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut define = |name: &str, index: usize| {
        let list = definers.entry(name.to_owned()).or_default();
        if !list.contains(&index) {
            list.push(index);
        }
    };
    for (index, atom) in atoms.iter().enumerate() {
        if atom.new_owners.iter().any(|o| o == IMPORTS_ID) {
            for name in &atom.introduces {
                define(name, index);
            }
        }
    }
    for entry in &merged {
        if entry.old.is_some() || entry.ambiguous {
            continue;
        }
        let Some(new_decl) = &entry.new else {
            continue;
        };
        let header = LineRange {
            start: new_decl.range.start,
            end: new_decl.body_start.unwrap_or(new_decl.range.end),
        };
        if let Some(indices) = own_atoms.get(&entry.key) {
            for &index in indices {
                let atom = &atoms[index];
                if atom.new_line.is_some_and(|line| within(line, Some(header)))
                    && atom.introduces.iter().any(|w| w == &entry.name)
                {
                    define(&entry.name, index);
                }
            }
        }
    }

    CodeReviewResult::Ready(CodeReviewAnalysis {
        revision: input.hunks_document.map_or_else(
            || input.full_document.revision.clone(),
            |d| d.revision.clone(),
        ),
        structures,
        atoms,
        row_atoms,
        partial,
        debug_atoms,
        definers,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StructureSelectionResult {
    pub rows: Vec<RowSelection>,
    pub touched: Vec<RowSelection>,
    pub withheld: usize,
    pub halves: usize,
}

/// Compute row selections to stage or unstage a structure (with optional nested members).
pub fn structure_selection(
    analysis: &CodeReviewAnalysis,
    id: &str,
    include_members: bool,
) -> StructureSelectionResult {
    let mut ids: HashSet<&str> = HashSet::from([id]);
    if include_members {
        for structure in &analysis.structures {
            if let Some(parent) = structure.parent_id.as_deref() {
                if ids.contains(parent) {
                    ids.insert(structure.id.as_str());
                }
            }
        }
    }
    let owned =
        |owners: &[String]| !owners.is_empty() && owners.iter().all(|o| ids.contains(o.as_str()));
    let shares = |owners: &[String]| owners.iter().any(|o| ids.contains(o.as_str()));

    let mut rows = Vec::new();
    let mut touched = Vec::new();
    let mut withheld = 0usize;
    let mut halves = 0usize;

    for atom in &analysis.atoms {
        if !shares(&atom.owners) {
            continue;
        }
        let takes_old = atom.old_line.is_some() && owned(&atom.old_owners);
        let takes_new = atom.new_line.is_some() && owned(&atom.new_owners);
        let whole_row =
            (atom.old_line.is_none() || takes_old) && (atom.new_line.is_none() || takes_new);
        let side = if whole_row {
            None
        } else if takes_old {
            Some(DiffSide::Old)
        } else if takes_new {
            Some(DiffSide::New)
        } else {
            None
        };
        if let Some(selection) = atom.selection {
            let shares_old = atom.old_line.is_some() && shares(&atom.old_owners);
            let shares_new = atom.new_line.is_some() && shares(&atom.new_owners);
            let touched_side = if (atom.old_line.is_none() || shares_old)
                && (atom.new_line.is_none() || shares_new)
            {
                None
            } else if shares_old {
                Some(DiffSide::Old)
            } else if shares_new {
                Some(DiffSide::New)
            } else {
                None
            };
            touched.push(RowSelection {
                side: touched_side,
                ..selection
            });
        }
        if !whole_row && side.is_none() {
            withheld += 1;
            continue;
        }
        if side.is_some() {
            halves += 1;
        }
        if let Some(selection) = atom.selection {
            rows.push(RowSelection { side, ..selection });
        }
    }
    StructureSelectionResult {
        rows,
        touched,
        withheld,
        halves,
    }
}

// ---------- Internal helpers (ported 1:1 from code-text.ts & code-review-analysis.ts) ----------

struct MergedDeclaration {
    key: String,
    kind: StructureKind,
    name: String,
    parent_key: Option<String>,
    depth: usize,
    ambiguous: bool,
    old: Option<SourceDeclaration>,
    new: Option<SourceDeclaration>,
}

fn span(range: LineRange) -> u32 {
    range.end.saturating_sub(range.start) + 1
}

fn paint_owners(declarations: &[SourceDeclaration]) -> HashMap<u32, Vec<String>> {
    let mut owners: HashMap<u32, (u32, Vec<String>)> = HashMap::new();
    let mut ordered: Vec<&SourceDeclaration> = declarations.iter().collect();
    ordered.sort_by_key(|a| std::cmp::Reverse(span(a.range)));
    for decl in ordered {
        let size = span(decl.range);
        let default_ranges = [decl.range];
        let ranges = decl.segments.as_deref().unwrap_or(&default_ranges);
        for range in ranges {
            for line in range.start..=range.end {
                match owners.get_mut(&line) {
                    None => {
                        owners.insert(line, (size, vec![decl.key.clone()]));
                    }
                    Some((cur_span, keys)) if *cur_span > size => {
                        *cur_span = size;
                        keys.clear();
                        keys.push(decl.key.clone());
                    }
                    Some((cur_span, keys)) if *cur_span == size && !keys.contains(&decl.key) => {
                        keys.push(decl.key.clone());
                    }
                    _ => {}
                }
            }
        }
    }
    owners
        .into_iter()
        .map(|(line, (_, keys))| (line, keys))
        .collect()
}

fn is_blank_pair(text: &str) -> bool {
    text.chars().all(|c| c.is_whitespace() || c == '\0')
}

fn adopt_blank_lines(atoms: &mut [ReviewAtom], texts: &[String], blocks: &[i64]) {
    let mut block_owners: HashMap<i64, HashSet<String>> = HashMap::new();
    for (index, atom) in atoms.iter().enumerate() {
        if is_blank_pair(&texts[index]) {
            continue;
        }
        let set = block_owners.entry(blocks[index]).or_default();
        for owner in &atom.owners {
            set.insert(owner.clone());
        }
    }
    for (index, atom) in atoms.iter_mut().enumerate() {
        if !is_blank_pair(&texts[index])
            || atom.owners.len() != 1
            || atom.owners[0] != OTHER_STRUCTURE_ID
        {
            continue;
        }
        if let Some(owners) = block_owners.get(&blocks[index]) {
            if owners.len() == 1 {
                let only = owners.iter().next().unwrap().clone();
                if only != OTHER_STRUCTURE_ID {
                    atom.owners = vec![only.clone()];
                    if atom.old_line.is_some() {
                        atom.old_owners = vec![only.clone()];
                    }
                    if atom.new_line.is_some() {
                        atom.new_owners = vec![only];
                    }
                }
            }
        }
    }
}

fn reconcile_overloads(
    old_declarations: &[SourceDeclaration],
    new_declarations: &[SourceDeclaration],
) -> Vec<SourceDeclaration> {
    let old_keys: HashSet<&str> = old_declarations.iter().map(|d| d.key.as_str()).collect();
    let new_keys: HashSet<&str> = new_declarations.iter().map(|d| d.key.as_str()).collect();
    fn base_of(d: &SourceDeclaration) -> &str {
        match &d.detail {
            Some(detail) => d.key.strip_suffix(detail.as_str()).unwrap_or(&d.key),
            None => &d.key,
        }
    }
    let mut renames: Vec<(String, String)> = Vec::new();
    for decl in old_declarations {
        if new_keys.contains(decl.key.as_str()) || decl.parameters.is_none() {
            continue;
        }
        let candidates: Vec<&SourceDeclaration> = new_declarations
            .iter()
            .filter(|cand| {
                !old_keys.contains(cand.key.as_str())
                    && (cand.detail.is_some() || decl.detail.is_some())
                    && base_of(cand) == base_of(decl)
                    && cand.parameters == decl.parameters
            })
            .collect();
        if candidates.len() == 1 {
            renames.push((decl.key.clone(), candidates[0].key.clone()));
        }
    }
    if renames.is_empty() {
        return old_declarations.to_vec();
    }
    let rekey = |key: &str| -> String {
        for (from, to) in &renames {
            if key == from {
                return to.clone();
            }
            if let Some(rest) = key.strip_prefix(&format!("{from}/")) {
                return format!("{to}/{rest}");
            }
        }
        key.to_owned()
    };
    old_declarations
        .iter()
        .map(|decl| {
            let mut copy = decl.clone();
            copy.key = rekey(&decl.key);
            copy.parent_key = decl.parent_key.as_deref().map(rekey);
            copy
        })
        .collect()
}

fn merge_declarations(
    old_declarations: &[SourceDeclaration],
    new_declarations: &[SourceDeclaration],
) -> Vec<MergedDeclaration> {
    let old_by_key: HashMap<&str, (usize, &SourceDeclaration)> = old_declarations
        .iter()
        .enumerate()
        .map(|(idx, d)| (d.key.as_str(), (idx, d)))
        .collect();
    let new_by_key: HashMap<&str, &SourceDeclaration> = new_declarations
        .iter()
        .map(|d| (d.key.as_str(), d))
        .collect();

    let mut order: Vec<&SourceDeclaration> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    let mut old_cursor = 0usize;

    for decl in new_declarations {
        if let Some(&(stop, _)) = old_by_key.get(decl.key.as_str()) {
            while old_cursor < stop {
                let old = &old_declarations[old_cursor];
                if !new_by_key.contains_key(old.key.as_str()) && seen.insert(old.key.as_str()) {
                    order.push(old);
                }
                old_cursor += 1;
            }
            old_cursor = old_cursor.max(stop + 1);
        }
        if seen.insert(decl.key.as_str()) {
            order.push(decl);
        }
    }
    for old in old_declarations {
        if seen.insert(old.key.as_str()) {
            order.push(old);
        }
    }

    let merged: Vec<MergedDeclaration> = order
        .into_iter()
        .map(|decl| {
            let old = old_by_key.get(decl.key.as_str()).map(|(_, d)| (*d).clone());
            let new = new_by_key.get(decl.key.as_str()).map(|d| (*d).clone());
            let ambiguous = decl.key.contains('#')
                || old.as_ref().is_some_and(|d| d.ambiguous)
                || new.as_ref().is_some_and(|d| d.ambiguous);
            MergedDeclaration {
                key: decl.key.clone(),
                kind: decl.kind,
                name: decl.name.clone(),
                parent_key: decl.parent_key.clone(),
                depth: 0,
                ambiguous,
                old,
                new,
            }
        })
        .collect();
    sort_tree(merged)
}

fn sort_tree(merged: Vec<MergedDeclaration>) -> Vec<MergedDeclaration> {
    let key_set: HashSet<String> = merged.iter().map(|m| m.key.clone()).collect();
    let mut children_of: HashMap<Option<String>, Vec<MergedDeclaration>> = HashMap::new();
    for entry in merged {
        let parent = entry
            .parent_key
            .as_ref()
            .filter(|p| key_set.contains(*p))
            .cloned();
        children_of.entry(parent).or_default().push(entry);
    }
    let mut sorted = Vec::new();
    fn visit(
        parent: Option<String>,
        depth: usize,
        children_of: &mut HashMap<Option<String>, Vec<MergedDeclaration>>,
        sorted: &mut Vec<MergedDeclaration>,
    ) {
        if let Some(entries) = children_of.remove(&parent) {
            for mut entry in entries {
                let key = entry.key.clone();
                entry.depth = depth;
                sorted.push(entry);
                visit(Some(key), depth + 1, children_of, sorted);
            }
        }
    }
    visit(None, 0, &mut children_of, &mut sorted);
    sorted
}

fn is_container_kind(kind: StructureKind) -> bool {
    matches!(
        kind,
        StructureKind::Class
            | StructureKind::Impl
            | StructureKind::Trait
            | StructureKind::Module
            | StructureKind::Interface
            | StructureKind::Struct
    )
}

fn describe(
    entry: &MergedDeclaration,
    own: &[usize],
    members: &[usize],
    atoms: &[ReviewAtom],
    syntax: Option<&LanguageSyntax>,
) -> Vec<ChangeFact> {
    if entry.ambiguous {
        return Vec::new();
    }
    if entry.old.is_none() {
        if let Some(after) = &entry.new {
            return vec![ChangeFact {
                kind: ChangeFactKind::Added,
                at: SideLine {
                    side: DiffSide::New,
                    line: after.range.start,
                },
            }];
        }
    }
    if entry.new.is_none() {
        if let Some(before) = &entry.old {
            return vec![ChangeFact {
                kind: ChangeFactKind::Removed,
                at: SideLine {
                    side: DiffSide::Old,
                    line: before.range.start,
                },
            }];
        }
    }
    let (Some(before), Some(after)) = (&entry.old, &entry.new) else {
        return Vec::new();
    };

    let mut facts = Vec::new();
    if before.parameters != after.parameters
        && (before.parameters.is_some() || after.parameters.is_some())
    {
        facts.push(ChangeFact {
            kind: ChangeFactKind::Parameters,
            at: range_line(after.parameters_range, DiffSide::New)
                .or_else(|| range_line(before.parameters_range, DiffSide::Old))
                .unwrap_or(SideLine {
                    side: DiffSide::New,
                    line: after.range.start,
                }),
        });
    }
    if before.return_type != after.return_type {
        facts.push(ChangeFact {
            kind: ChangeFactKind::ReturnType,
            at: range_line(after.return_type_range, DiffSide::New)
                .or_else(|| range_line(before.return_type_range, DiffSide::Old))
                .unwrap_or(SideLine {
                    side: DiffSide::New,
                    line: after.range.start,
                }),
        });
    }

    let is_function = before.parameters.is_some() || after.parameters.is_some();
    let has_body = !is_container_kind(entry.kind)
        && is_function
        && (before.body_start.is_some() || after.body_start.is_some());
    let in_body = |atom: &ReviewAtom| {
        atom.old_line
            .zip(before.body_start)
            .is_some_and(|(l, b)| l >= b)
            || atom
                .new_line
                .zip(after.body_start)
                .is_some_and(|(l, b)| l >= b)
    };
    let in_signature = |atom: &ReviewAtom| {
        atom.old_line.is_some_and(|l| {
            within(l, before.parameters_range) || within(l, before.return_type_range)
        }) || atom.new_line.is_some_and(|l| {
            within(l, after.parameters_range) || within(l, after.return_type_range)
        })
    };
    let one_line = has_body
        && after.body_start.is_some_and(|b| {
            after.range.end == b && after.parameters_range.is_some_and(|r| r.start == b)
        });
    let is_body =
        |atom: &ReviewAtom| has_body && in_body(atom) && (one_line || !in_signature(atom));

    let own_atoms: Vec<&ReviewAtom> = own.iter().filter_map(|&idx| atoms.get(idx)).collect();
    let body_atom = own_atoms.iter().copied().find(|atom| is_body(atom));
    let header: Vec<&ReviewAtom> = own_atoms
        .iter()
        .copied()
        .filter(|atom| !is_body(atom))
        .collect();
    let own_change = match entry.kind {
        StructureKind::Section => ChangeFactKind::Content,
        StructureKind::Key => ChangeFactKind::Value,
        _ => ChangeFactKind::Declaration,
    };

    if let Some(first_header) = header.first() {
        let explained = token_difference(
            &format!(
                "{} {}",
                before.parameters.as_deref().unwrap_or(""),
                before.return_type.as_deref().unwrap_or("")
            ),
            &format!(
                "{} {}",
                after.parameters.as_deref().unwrap_or(""),
                after.return_type.as_deref().unwrap_or("")
            ),
            None,
        );
        let kinds = if own_change == ChangeFactKind::Declaration {
            header_changes(&header, syntax, &explained)
        } else {
            vec![own_change]
        };
        for kind in kinds {
            facts.push(ChangeFact {
                kind,
                at: atom_line(first_header),
            });
        }
    }
    if let Some(body) = body_atom {
        facts.push(ChangeFact {
            kind: ChangeFactKind::Body,
            at: atom_line(body),
        });
    }
    if facts.is_empty() {
        if let Some(first) = own_atoms.first() {
            facts.push(ChangeFact {
                kind: if body_atom.is_some() {
                    ChangeFactKind::Body
                } else {
                    own_change
                },
                at: atom_line(first),
            });
        }
    }
    if let Some(&first_member) = members.first() {
        if let Some(atom) = atoms.get(first_member) {
            facts.push(ChangeFact {
                kind: ChangeFactKind::Members,
                at: atom_line(atom),
            });
        }
    }
    facts
}

fn noise_of(
    own: &[usize],
    atoms: &[ReviewAtom],
    syntax: Option<&LanguageSyntax>,
) -> Option<NoiseKind> {
    if own.is_empty() {
        return None;
    }
    let before = own
        .iter()
        .filter_map(|&idx| atoms[idx].old_text.as_deref())
        .collect::<Vec<_>>()
        .join("\n");
    let after = own
        .iter()
        .filter_map(|&idx| atoms[idx].new_text.as_deref())
        .collect::<Vec<_>>()
        .join("\n");
    if before == after {
        return None;
    }
    if same_tokens(&before, &after) {
        return Some(NoiseKind::Formatting);
    }
    if let Some(syn) = syntax {
        if same_tokens(
            &strip_comments(&before, Some(syn)),
            &strip_comments(&after, Some(syn)),
        ) {
            return Some(NoiseKind::Comments);
        }
    }
    None
}

fn token_difference(
    before: &str,
    after: &str,
    syntax: Option<&LanguageSyntax>,
) -> HashMap<String, i32> {
    let mut counts: HashMap<String, i32> = HashMap::new();
    for token in tokens(&strip_comments(before, syntax)) {
        *counts.entry(token).or_insert(0) -= 1;
    }
    for token in tokens(&strip_comments(after, syntax)) {
        *counts.entry(token).or_insert(0) += 1;
    }
    counts.retain(|_, count| *count != 0);
    counts
}

fn header_changes(
    header: &[&ReviewAtom],
    syntax: Option<&LanguageSyntax>,
    explained: &HashMap<String, i32>,
) -> Vec<ChangeFactKind> {
    let before = header
        .iter()
        .filter_map(|a| a.old_text.as_deref())
        .collect::<Vec<_>>()
        .join("\n");
    let after = header
        .iter()
        .filter_map(|a| a.new_text.as_deref())
        .collect::<Vec<_>>()
        .join("\n");
    if before == after {
        return Vec::new();
    }
    let has_comments =
        syntax.is_some_and(|s| !s.line_comments.is_empty() || !s.block_comments.is_empty());
    let mut code = token_difference(&before, &after, if has_comments { syntax } else { None });
    for (token, count) in explained {
        let next = code.get(token).copied().unwrap_or(0) - *count;
        if next == 0 {
            code.remove(token);
        } else {
            code.insert(token.clone(), next);
        }
    }
    let changed_lines: Vec<&str> = header
        .iter()
        .filter(|a| a.old_text != a.new_text)
        .flat_map(|a| [a.old_text.as_deref(), a.new_text.as_deref()])
        .flatten()
        .filter(|t| !t.trim().is_empty())
        .collect();

    let mut kinds = Vec::new();
    if !code.is_empty() {
        if code.keys().all(|token| is_modifier_word(token)) {
            kinds.push(ChangeFactKind::Modifiers);
        } else if !changed_lines.is_empty()
            && changed_lines.iter().all(|line| is_annotation_line(line))
        {
            kinds.push(ChangeFactKind::Annotations);
        } else {
            kinds.push(ChangeFactKind::Declaration);
        }
    }
    if has_comments
        && !same_tokens(
            &split_comments(&before, syntax).1,
            &split_comments(&after, syntax).1,
        )
    {
        kinds.push(ChangeFactKind::Comments);
    }
    kinds
}

fn within(line: u32, range: Option<LineRange>) -> bool {
    range.is_some_and(|r| line >= r.start && line <= r.end)
}

fn range_line(range: Option<LineRange>, side: DiffSide) -> Option<SideLine> {
    range.map(|r| SideLine {
        side,
        line: r.start,
    })
}

fn atom_line(atom: &ReviewAtom) -> SideLine {
    if let Some(new_line) = atom.new_line {
        SideLine {
            side: DiffSide::New,
            line: new_line,
        }
    } else {
        SideLine {
            side: DiffSide::Old,
            line: atom.old_line.unwrap_or(1),
        }
    }
}

fn anchor_of(
    entry: Option<&MergedDeclaration>,
    indexes: &[usize],
    atoms: &[ReviewAtom],
) -> SideLine {
    if let Some(&first) = indexes.first() {
        if let Some(atom) = atoms.get(first) {
            return atom_line(atom);
        }
    }
    if let Some(decl) = entry.and_then(|e| e.new.as_ref()) {
        return SideLine {
            side: DiffSide::New,
            line: decl.range.start,
        };
    }
    if let Some(decl) = entry.and_then(|e| e.old.as_ref()) {
        return SideLine {
            side: DiffSide::Old,
            line: decl.range.start,
        };
    }
    SideLine {
        side: DiffSide::New,
        line: 1,
    }
}

/// FNV-1a over UTF-16 code units matching `code-review-analysis.ts` `fingerprint()`.
fn fingerprint(texts: &[&str]) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for text in texts {
        for unit in text.encode_utf16() {
            hash ^= unit as u32;
            hash = hash.wrapping_mul(0x0100_0193);
        }
        hash ^= 0x0a;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{}:{:x}", texts.len(), hash)
}

// ---------- code-text.ts equivalents ----------

fn tokens(text: &str) -> Vec<String> {
    let re = Regex::new(
        r#""(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]"#,
    )
    .unwrap();
    re.find_iter(text).map(|m| m.as_str().to_owned()).collect()
}

fn same_tokens(left: &str, right: &str) -> bool {
    tokens(left) == tokens(right)
}

fn words(text: &str, syntax: Option<&LanguageSyntax>) -> Vec<String> {
    let re = Regex::new(r"[\p{L}_$][\p{L}\p{N}_$]*").unwrap();
    let stripped = strip_comments(text, syntax);
    re.find_iter(&stripped)
        .map(|m| m.as_str().to_owned())
        .collect()
}

fn strip_comments(text: &str, syntax: Option<&LanguageSyntax>) -> String {
    split_comments(text, syntax).0
}

fn split_comments(text: &str, syntax: Option<&LanguageSyntax>) -> (String, String) {
    let Some(syntax) = syntax else {
        return (text.to_owned(), String::new());
    };
    if syntax.line_comments.is_empty() && syntax.block_comments.is_empty() {
        return (text.to_owned(), String::new());
    }
    let mut code = String::with_capacity(text.len());
    let mut comments = String::new();
    let mut index = 0usize;
    let mut quote: Option<char> = None;

    while index < text.len() {
        let rest = &text[index..];
        let ch = rest.chars().next().unwrap();
        if let Some(q) = quote {
            code.push(ch);
            index += ch.len_utf8();
            if ch == '\\' {
                if let Some(next_ch) = text[index..].chars().next() {
                    code.push(next_ch);
                    index += next_ch.len_utf8();
                }
                continue;
            }
            if ch == q || ch == '\n' {
                quote = None;
            }
            continue;
        }
        if matches!(ch, '"' | '\'' | '`') {
            quote = Some(ch);
            code.push(ch);
            index += ch.len_utf8();
            continue;
        }
        if let Some((open, close)) = syntax
            .block_comments
            .iter()
            .find(|(open, _)| rest.starts_with(open.as_str()))
        {
            let after_open = index + open.len();
            let end = text[after_open..]
                .find(close.as_str())
                .map_or(text.len(), |pos| after_open + pos + close.len());
            let slice = &text[index..end];
            comments.push_str(slice);
            comments.push('\n');
            for c in slice.chars() {
                code.push(if c == '\n' { '\n' } else { ' ' });
            }
            index = end;
            continue;
        }
        if syntax
            .line_comments
            .iter()
            .any(|marker| rest.starts_with(marker.as_str()))
        {
            let end = rest.find('\n').map_or(text.len(), |pos| index + pos);
            comments.push_str(&text[index..end]);
            comments.push('\n');
            index = end;
            continue;
        }
        code.push(ch);
        index += ch.len_utf8();
    }
    (code, comments)
}

fn compile_patterns(patterns: Option<&[String]>) -> Vec<Regex> {
    patterns
        .unwrap_or(&[])
        .iter()
        .filter_map(|pattern| Regex::new(pattern).ok())
        .collect()
}

fn is_modifier_word(token: &str) -> bool {
    matches!(
        token,
        "public"
            | "private"
            | "protected"
            | "internal"
            | "static"
            | "async"
            | "export"
            | "default"
            | "abstract"
            | "final"
            | "override"
            | "readonly"
            | "const"
            | "pub"
            | "unsafe"
            | "virtual"
            | "sealed"
            | "extern"
            | "inline"
            | "mut"
            | "crate"
            | "synchronized"
            | "transient"
            | "volatile"
            | "native"
            | "partial"
            | "new"
            | "open"
            | "suspend"
            | "declare"
            | "required"
    )
}

fn is_annotation_line(text: &str) -> bool {
    let re = Regex::new(r"^\s*(?:@[\p{L}_$]|#!?\[|\[[\p{L}_])").unwrap();
    re.is_match(text)
}
