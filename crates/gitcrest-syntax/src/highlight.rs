use std::ops::Range;

use ropey::Rope;
use serde::{Deserialize, Serialize};
use tree_sitter::{Node, Parser, Tree};

use crate::registry::{BuiltinLanguageId, SyntaxRegistry};

/// Theme-independent semantic token classes mapped to GPUI text styles by `<NativeDiffView />`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HighlightTokenKind {
    Comment,
    Keyword,
    String,
    Number,
    Type,
    Function,
    Property,
    Constant,
    Attribute,
    Tag,
    Operator,
    Punctuation,
}

/// Byte range highlight span inside a source buffer or `Rope`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightSpan {
    pub start_byte: usize,
    pub end_byte: usize,
    pub kind: HighlightTokenKind,
}

/// Parse an entire `&str` with native Tree-sitter.
pub fn parse_source(
    registry: &SyntaxRegistry,
    language: BuiltinLanguageId,
    source: &str,
) -> Option<Tree> {
    let ts_lang = registry.tree_sitter_language(language)?;
    let mut parser = Parser::new();
    parser.set_language(&ts_lang).ok()?;
    parser.parse(source, None)
}

/// Parse a `ropey::Rope` directly via chunk streaming (zero full-file String allocation).
pub fn parse_rope(
    registry: &SyntaxRegistry,
    language: BuiltinLanguageId,
    rope: &Rope,
    old_tree: Option<&Tree>,
) -> Option<Tree> {
    let ts_lang = registry.tree_sitter_language(language)?;
    let mut parser = Parser::new();
    parser.set_language(&ts_lang).ok()?;
    let total_bytes = rope.len_bytes();
    parser.parse_with_options(
        &mut |byte_offset, _position| {
            if byte_offset >= total_bytes {
                return &[][..];
            }
            let (chunk, chunk_start, _, _) = rope.chunk_at_byte(byte_offset);
            let rel = byte_offset - chunk_start;
            &chunk.as_bytes()[rel..]
        },
        old_tree,
        None,
    )
}

/// Highlight a byte window of a `&str` (or the entire buffer when `byte_window` is `None`).
pub fn highlight_source(
    registry: &SyntaxRegistry,
    language: BuiltinLanguageId,
    source: &str,
    byte_window: Option<Range<usize>>,
) -> Vec<HighlightSpan> {
    if language == BuiltinLanguageId::Markdown {
        return highlight_markdown_lines(source, byte_window);
    }
    let Some(tree) = parse_source(registry, language, source) else {
        return Vec::new();
    };
    let window = byte_window.unwrap_or(0..source.len());
    collect_tree_highlights(tree.root_node(), window)
}

/// Highlight a byte window of a `ropey::Rope` (ideal for 120Hz viewport rendering of 50k-line files).
pub fn highlight_rope(
    registry: &SyntaxRegistry,
    language: BuiltinLanguageId,
    rope: &Rope,
    byte_window: Option<Range<usize>>,
) -> Vec<HighlightSpan> {
    let window = byte_window.unwrap_or(0..rope.len_bytes());
    if language == BuiltinLanguageId::Markdown {
        let clamped_start = window.start.min(rope.len_bytes());
        let clamped_end = window.end.min(rope.len_bytes());
        if clamped_start >= clamped_end {
            return Vec::new();
        }
        let slice = rope.byte_slice(clamped_start..clamped_end).to_string();
        return highlight_markdown_lines(&slice, None)
            .into_iter()
            .map(|mut span| {
                span.start_byte += clamped_start;
                span.end_byte += clamped_start;
                span
            })
            .collect();
    }
    let Some(tree) = parse_rope(registry, language, rope, None) else {
        return Vec::new();
    };
    collect_tree_highlights(tree.root_node(), window)
}

/// Extract highlight spans from an already-parsed Tree-sitter AST within `byte_window`.
pub fn collect_tree_highlights(root: Node<'_>, byte_window: Range<usize>) -> Vec<HighlightSpan> {
    if byte_window.start >= byte_window.end {
        return Vec::new();
    }
    let mut spans = Vec::new();
    let mut cursor = root.walk();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        if node.end_byte() <= byte_window.start || node.start_byte() >= byte_window.end {
            continue;
        }
        if let Some(kind) = classify_whole_node(node) {
            let start = node.start_byte().max(byte_window.start);
            let end = node.end_byte().min(byte_window.end);
            if start < end {
                spans.push(HighlightSpan {
                    start_byte: start,
                    end_byte: end,
                    kind,
                });
            }
            continue;
        }
        if node.child_count() == 0 {
            if let Some(kind) = classify_leaf_node(node) {
                let start = node.start_byte().max(byte_window.start);
                let end = node.end_byte().min(byte_window.end);
                if start < end {
                    spans.push(HighlightSpan {
                        start_byte: start,
                        end_byte: end,
                        kind,
                    });
                }
            }
            continue;
        }
        let mut children: Vec<Node<'_>> = node.children(&mut cursor).collect();
        // Push in reverse so stack pops left-to-right in byte order.
        for child in children.drain(..).rev() {
            stack.push(child);
        }
    }
    spans
}

fn classify_whole_node(node: Node<'_>) -> Option<HighlightTokenKind> {
    let kind = node.kind();
    if kind.contains("comment") {
        return Some(HighlightTokenKind::Comment);
    }
    match kind {
        "string"
        | "string_literal"
        | "raw_string_literal"
        | "interpreted_string_literal"
        | "template_string"
        | "char_literal"
        | "character_literal"
        | "string_value"
        | "string_fragment" => Some(HighlightTokenKind::String),
        "attribute_item" | "inner_attribute_item" | "decorator" | "attribute" => {
            Some(HighlightTokenKind::Attribute)
        }
        _ => None,
    }
}

fn classify_leaf_node(node: Node<'_>) -> Option<HighlightTokenKind> {
    let kind = node.kind();
    if kind.contains("comment") {
        return Some(HighlightTokenKind::Comment);
    }
    if matches!(
        kind,
        "number"
            | "integer_literal"
            | "float_literal"
            | "decimal_integer_literal"
            | "hex_integer_literal"
            | "int_literal"
            | "integer"
            | "float"
            | "number_value"
    ) {
        return Some(HighlightTokenKind::Number);
    }
    if matches!(
        kind,
        "true" | "false" | "null" | "nil" | "none" | "None" | "True" | "False" | "boolean"
    ) {
        return Some(HighlightTokenKind::Constant);
    }
    if matches!(
        kind,
        "type_identifier"
            | "primitive_type"
            | "predefined_type"
            | "integral_type"
            | "floating_point_type"
            | "void_type"
            | "boolean_type"
            | "builtin_type"
    ) {
        return Some(HighlightTokenKind::Type);
    }
    if matches!(
        kind,
        "property_identifier"
            | "field_identifier"
            | "shorthand_property_identifier"
            | "property_name"
    ) {
        return Some(HighlightTokenKind::Property);
    }
    if matches!(
        kind,
        "tag_name" | "jsx_opening_element" | "jsx_closing_element"
    ) {
        return Some(HighlightTokenKind::Tag);
    }
    if matches!(kind, "identifier" | "shorthand_field_identifier") {
        if let Some(parent) = node.parent() {
            let parent_kind = parent.kind();
            if parent
                .child_by_field_name("name")
                .is_some_and(|n| n.id() == node.id())
            {
                if parent_kind.contains("function")
                    || parent_kind.contains("method")
                    || parent_kind.contains("macro")
                {
                    return Some(HighlightTokenKind::Function);
                }
                if parent_kind.contains("class")
                    || parent_kind.contains("struct")
                    || parent_kind.contains("enum")
                    || parent_kind.contains("interface")
                    || parent_kind.contains("trait")
                    || parent_kind.contains("type")
                {
                    return Some(HighlightTokenKind::Type);
                }
            }
            if matches!(
                parent_kind,
                "call_expression" | "method_invocation" | "invocation_expression"
            ) && parent
                .child_by_field_name("function")
                .is_some_and(|n| n.id() == node.id())
            {
                return Some(HighlightTokenKind::Function);
            }
        }
        return None;
    }
    if !node.is_named() {
        if kind.chars().all(|ch| ch.is_ascii_alphabetic() || ch == '_') && !kind.is_empty() {
            return Some(HighlightTokenKind::Keyword);
        }
        if matches!(
            kind,
            "+" | "-"
                | "*"
                | "/"
                | "%"
                | "="
                | "=="
                | "!="
                | "==="
                | "!=="
                | "<"
                | ">"
                | "<="
                | ">="
                | "&&"
                | "||"
                | "!"
                | "=>"
                | "->"
                | "::"
                | ".."
                | "..="
                | "&"
                | "|"
                | "^"
                | "?"
        ) {
            return Some(HighlightTokenKind::Operator);
        }
        if matches!(
            kind,
            "(" | ")" | "{" | "}" | "[" | "]" | "," | ";" | ":" | "."
        ) {
            return Some(HighlightTokenKind::Punctuation);
        }
    }
    None
}

fn highlight_markdown_lines(source: &str, byte_window: Option<Range<usize>>) -> Vec<HighlightSpan> {
    let window = byte_window.unwrap_or(0..source.len());
    let mut spans = Vec::new();
    let mut offset = 0usize;
    let mut in_fence = false;
    for line in source.split_inclusive('\n') {
        let line_start = offset;
        let line_end = offset + line.len();
        offset = line_end;
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            push_clamped(
                &mut spans,
                line_start,
                line_end,
                &window,
                HighlightTokenKind::Comment,
            );
            continue;
        }
        if in_fence {
            push_clamped(
                &mut spans,
                line_start,
                line_end,
                &window,
                HighlightTokenKind::String,
            );
        } else if trimmed.starts_with('#') {
            push_clamped(
                &mut spans,
                line_start,
                line_end,
                &window,
                HighlightTokenKind::Keyword,
            );
        } else if trimmed.starts_with('>') {
            push_clamped(
                &mut spans,
                line_start,
                line_end,
                &window,
                HighlightTokenKind::Comment,
            );
        }
    }
    spans
}

fn push_clamped(
    spans: &mut Vec<HighlightSpan>,
    start: usize,
    end: usize,
    window: &Range<usize>,
    kind: HighlightTokenKind,
) {
    let clamped_start = start.max(window.start);
    let clamped_end = end.min(window.end);
    if clamped_start < clamped_end {
        spans.push(HighlightSpan {
            start_byte: clamped_start,
            end_byte: clamped_end,
            kind,
        });
    }
}
