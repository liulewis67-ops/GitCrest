use std::collections::{HashMap, HashSet};

use regex::Regex;
use serde::{Deserialize, Serialize};
use tree_sitter::Node;

use crate::{
    highlight::parse_source,
    registry::{BuiltinLanguageId, SyntaxRegistry},
};

const MAX_TEXT_UNITS: usize = 300;
const MAX_NAME_UNITS: usize = 120;
const IMPORTS_KEY: &str = "imports:";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StructureKind {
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
}

/// 1-based, inclusive line range on one side of a diff.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineRange {
    pub start: u32,
    pub end: u32,
}

/// Named code declaration extracted from one side of a source file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceDeclaration {
    pub key: String,
    pub kind: StructureKind,
    pub name: String,
    pub parent_key: Option<String>,
    pub range: LineRange,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parameters: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parameters_range: Option<LineRange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub return_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub return_type_range: Option<LineRange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_start: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub segments: Option<Vec<LineRange>>,
    pub reliable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default)]
    pub ambiguous: bool,
}

/// Parse result including whether Tree-sitter had to recover from syntax errors.
#[derive(Clone, Debug)]
pub struct ExtractedDeclarations {
    pub declarations: Vec<SourceDeclaration>,
    pub recovered: bool,
}

/// Extract named source declarations for any built-in language (9 Tree-sitter grammars + Markdown).
pub fn extract_source_declarations(
    registry: &SyntaxRegistry,
    language: BuiltinLanguageId,
    source: &str,
) -> ExtractedDeclarations {
    if language == BuiltinLanguageId::Markdown {
        return ExtractedDeclarations {
            declarations: extract_markdown_sections(source),
            recovered: false,
        };
    }
    let Some(tree) = parse_source(registry, language, source) else {
        return ExtractedDeclarations {
            declarations: Vec::new(),
            recovered: false,
        };
    };
    let root = tree.root_node();
    let recovered = root.has_error();
    let declarations = match language {
        BuiltinLanguageId::Javascript
        | BuiltinLanguageId::Jsx
        | BuiltinLanguageId::Typescript
        | BuiltinLanguageId::Tsx => extract_script_declarations(root, source),
        BuiltinLanguageId::Rust => extract_rust_declarations(root, source),
        BuiltinLanguageId::Python => extract_with_rules(root, source, &python_rules()),
        BuiltinLanguageId::Go => extract_with_rules(root, source, &go_rules()),
        BuiltinLanguageId::Java => extract_with_rules(root, source, &java_rules()),
        BuiltinLanguageId::Csharp => extract_with_rules(root, source, &csharp_rules()),
        BuiltinLanguageId::Css => extract_with_rules(root, source, &css_rules()),
        BuiltinLanguageId::Json => extract_with_rules(root, source, &json_rules()),
        BuiltinLanguageId::Markdown => unreachable!(),
    };
    ExtractedDeclarations {
        declarations,
        recovered,
    }
}

struct DeclarationCollector {
    declarations: Vec<SourceDeclaration>,
    key_counts: HashMap<String, usize>,
    base_keys: Vec<Option<String>>,
    imports_index: Option<usize>,
}

struct NewDeclaration {
    base_key: String,
    kind: StructureKind,
    name: String,
    parent_key: Option<String>,
    range: LineRange,
    parameters: Option<String>,
    parameters_range: Option<LineRange>,
    return_type: Option<String>,
    return_type_range: Option<LineRange>,
    body_start: Option<u32>,
    reliable: bool,
}

impl DeclarationCollector {
    fn new() -> Self {
        Self {
            declarations: Vec::new(),
            key_counts: HashMap::new(),
            base_keys: Vec::new(),
            imports_index: None,
        }
    }

    fn add(&mut self, decl: NewDeclaration) -> String {
        let count = self
            .key_counts
            .entry(decl.base_key.clone())
            .and_modify(|c| *c += 1)
            .or_insert(1);
        let key = if *count == 1 {
            decl.base_key.clone()
        } else {
            format!("{}#{}", decl.base_key, *count)
        };
        let entry = SourceDeclaration {
            key: key.clone(),
            kind: decl.kind,
            name: decl.name,
            parent_key: decl.parent_key,
            range: decl.range,
            parameters: decl.parameters,
            parameters_range: decl.parameters_range,
            return_type: decl.return_type,
            return_type_range: decl.return_type_range,
            body_start: decl.body_start,
            segments: None,
            reliable: decl.reliable,
            detail: None,
            ambiguous: false,
        };
        self.declarations.push(entry);
        self.base_keys.push(Some(decl.base_key));
        key
    }

    fn add_import(&mut self, range: LineRange, reliable: bool) {
        if let Some(index) = self.imports_index {
            let entry = &mut self.declarations[index];
            entry.range = LineRange {
                start: entry.range.start.min(range.start),
                end: entry.range.end.max(range.end),
            };
            entry.segments.get_or_insert_with(Vec::new).push(range);
            entry.reliable = entry.reliable && reliable;
        } else {
            let index = self.declarations.len();
            self.declarations.push(SourceDeclaration {
                key: IMPORTS_KEY.to_owned(),
                kind: StructureKind::Imports,
                name: String::new(),
                parent_key: None,
                range,
                parameters: None,
                parameters_range: None,
                return_type: None,
                return_type_range: None,
                body_start: None,
                segments: Some(vec![range]),
                reliable,
                detail: None,
                ambiguous: false,
            });
            self.base_keys.push(None);
            self.imports_index = Some(index);
        }
    }

    fn finish(mut self) -> Vec<SourceDeclaration> {
        let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
        for (idx, base_key) in self.base_keys.iter().enumerate() {
            if let Some(base) = base_key {
                if self.key_counts.get(base).copied().unwrap_or(0) >= 2 {
                    groups.entry(base.clone()).or_default().push(idx);
                }
            }
        }
        let mut ordered_groups: Vec<(String, Vec<usize>)> = groups.into_iter().collect();
        ordered_groups.sort_by_key(|(_, idxs)| idxs[0]);
        for (base_key, indices) in ordered_groups {
            let params: Vec<Option<String>> = indices
                .iter()
                .map(|&idx| self.declarations[idx].parameters.clone())
                .collect();
            let unique_params: HashSet<&str> = params.iter().filter_map(|p| p.as_deref()).collect();
            if params.iter().all(Option::is_some) && unique_params.len() == indices.len() {
                let renames: Vec<(String, String)> = indices
                    .iter()
                    .map(|&idx| {
                        let p = self.declarations[idx]
                            .parameters
                            .clone()
                            .unwrap_or_default();
                        self.declarations[idx].detail = Some(p.clone());
                        (self.declarations[idx].key.clone(), format!("{base_key}{p}"))
                    })
                    .collect();
                for (from, to) in renames {
                    self.rename(&from, &to);
                }
            } else {
                for idx in indices {
                    self.declarations[idx].ambiguous = true;
                }
            }
        }
        self.declarations
    }

    fn rename(&mut self, from: &str, to: &str) {
        let nested = format!("{from}/");
        for decl in &mut self.declarations {
            if decl.key == from {
                decl.key = to.to_owned();
            } else if let Some(rest) = decl.key.strip_prefix(&nested) {
                decl.key = format!("{to}/{rest}");
            }
            if decl.parent_key.as_deref() == Some(from) {
                decl.parent_key = Some(to.to_owned());
            } else if let Some(parent) = decl.parent_key.as_deref() {
                if let Some(rest) = parent.strip_prefix(&nested) {
                    decl.parent_key = Some(format!("{to}/{rest}"));
                }
            }
        }
    }
}

fn line_range(node: Node<'_>) -> LineRange {
    let start = node.start_position().row as u32 + 1;
    let end_pos = node.end_position();
    let end_row = if end_pos.column == 0 && end_pos.row > node.start_position().row {
        end_pos.row - 1
    } else {
        end_pos.row
    };
    LineRange {
        start,
        end: end_row as u32 + 1,
    }
}

fn node_text<'a>(node: Node<'_>, source: &'a str) -> &'a str {
    source.get(node.start_byte()..node.end_byte()).unwrap_or("")
}

fn named_children(node: Node<'_>) -> Vec<Node<'_>> {
    let mut cursor = node.walk();
    node.named_children(&mut cursor).collect()
}

pub(crate) fn compact(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn child_key(parent_key: Option<&str>, kind: StructureKind, name: &str) -> String {
    let kind_str = match kind {
        StructureKind::Imports => "imports",
        StructureKind::Function => "function",
        StructureKind::Method => "method",
        StructureKind::Property => "property",
        StructureKind::Variable => "variable",
        StructureKind::Constant => "constant",
        StructureKind::Class => "class",
        StructureKind::Interface => "interface",
        StructureKind::Struct => "struct",
        StructureKind::Enum => "enum",
        StructureKind::Trait => "trait",
        StructureKind::Impl => "impl",
        StructureKind::Module => "module",
        StructureKind::Type => "type",
        StructureKind::Macro => "macro",
        StructureKind::Rule => "rule",
        StructureKind::Section => "section",
        StructureKind::Key => "key",
    };
    let own = format!("{kind_str}:{name}");
    match parent_key {
        Some(parent) => format!("{parent}/{own}"),
        None => own,
    }
}

fn for_each_member<'a, F>(container: Node<'a>, leading: &[&str], mut visit: F)
where
    F: FnMut(Node<'a>, u32),
{
    let mut trivia_start: Option<u32> = None;
    let mut previous_end: i64 = -1;
    for child in named_children(container) {
        let range = line_range(child);
        if leading.contains(&child.kind()) {
            let touches = trivia_start.is_some() && (range.start as i64) <= previous_end + 1;
            if !touches {
                trivia_start = if (range.start as i64) > previous_end {
                    Some(range.start)
                } else {
                    None
                };
            }
            previous_end = range.end as i64;
            continue;
        }
        let leading_start = match trivia_start {
            Some(start) if (range.start as i64) <= previous_end + 1 => start,
            _ => range.start,
        };
        visit(child, leading_start);
        trivia_start = None;
        previous_end = range.end as i64;
    }
}

fn with_leading(range: LineRange, leading_start: u32) -> LineRange {
    LineRange {
        start: range.start.min(leading_start),
        end: range.end,
    }
}

struct FunctionParts {
    parameters: Option<String>,
    parameters_range: Option<LineRange>,
    return_type: Option<String>,
    return_type_range: Option<LineRange>,
    body_start: Option<u32>,
}

fn function_parts_from_nodes(
    parameters: Option<Node<'_>>,
    return_type: Option<Node<'_>>,
    body: Option<Node<'_>>,
    source: &str,
) -> FunctionParts {
    FunctionParts {
        parameters: parameters.map(|n| compact(node_text(n, source))),
        parameters_range: parameters.map(line_range),
        return_type: return_type.map(|n| compact(node_text(n, source))),
        return_type_range: return_type.map(line_range),
        body_start: body.map(|n| n.start_position().row as u32 + 1),
    }
}

fn function_parts(node: Node<'_>, source: &str) -> FunctionParts {
    function_parts_from_nodes(
        node.child_by_field_name("parameters"),
        node.child_by_field_name("return_type"),
        node.child_by_field_name("body"),
        source,
    )
}

fn body_start_of(node: Node<'_>) -> Option<u32> {
    node.child_by_field_name("body")
        .map(|b| b.start_position().row as u32 + 1)
}

// ---------- JavaScript / TypeScript / TSX ----------

const SCRIPT_LEADING: &[&str] = &[
    "comment",
    "line_comment",
    "block_comment",
    "attribute_item",
    "decorator",
];
const SCRIPT_FUNCTIONS: &[&str] = &[
    "function_declaration",
    "generator_function_declaration",
    "function_signature",
];
const SCRIPT_CLASSES: &[&str] = &["class_declaration", "abstract_class_declaration"];
const SCRIPT_METHODS: &[&str] = &[
    "method_definition",
    "abstract_method_signature",
    "method_signature",
];
const SCRIPT_FUNCTION_VALUES: &[&str] = &[
    "arrow_function",
    "function_expression",
    "function",
    "generator_function",
];

fn extract_script_declarations(root: Node<'_>, source: &str) -> Vec<SourceDeclaration> {
    let mut collector = DeclarationCollector::new();
    collect_script(root, None, source, &mut collector);
    collector.finish()
}

fn collect_script(
    container: Node<'_>,
    parent_key: Option<&str>,
    source: &str,
    collector: &mut DeclarationCollector,
) {
    for_each_member(container, SCRIPT_LEADING, |node, leading_start| {
        collect_script_node(node, node, leading_start, parent_key, source, collector);
    });
}

fn collect_script_node(
    node: Node<'_>,
    outer: Node<'_>,
    leading_start: u32,
    parent_key: Option<&str>,
    source: &str,
    collector: &mut DeclarationCollector,
) {
    let range = with_leading(line_range(outer), leading_start);
    let reliable = !outer.has_error();
    let name = node
        .child_by_field_name("name")
        .map(|n| node_text(n, source))
        .unwrap_or("");
    let kind_str = node.kind();

    if kind_str == "import_statement"
        || (kind_str == "export_statement" && node.child_by_field_name("source").is_some())
    {
        if parent_key.is_none() {
            collector.add_import(range, reliable);
        }
        return;
    }
    if kind_str == "export_statement" {
        let declaration = node.child_by_field_name("declaration").or_else(|| {
            named_children(node).into_iter().find(|child| {
                SCRIPT_FUNCTIONS.contains(&child.kind()) || SCRIPT_CLASSES.contains(&child.kind())
            })
        });
        if let Some(decl) = declaration {
            collect_script_node(decl, outer, leading_start, parent_key, source, collector);
        } else if parent_key.is_none()
            && named_children(node)
                .iter()
                .any(|child| child.kind() == "export_clause")
        {
            collector.add_import(range, reliable);
        }
        return;
    }
    if kind_str == "expression_statement" {
        if let Some(inner) = named_children(node).into_iter().next() {
            if matches!(inner.kind(), "internal_module" | "module") {
                collect_script_node(inner, outer, leading_start, parent_key, source, collector);
            }
        }
        return;
    }
    if SCRIPT_FUNCTIONS.contains(&kind_str) && !name.is_empty() {
        let parts = function_parts(node, source);
        collector.add(NewDeclaration {
            base_key: child_key(parent_key, StructureKind::Function, name),
            kind: StructureKind::Function,
            name: name.to_owned(),
            parent_key: parent_key.map(str::to_owned),
            range,
            parameters: parts.parameters,
            parameters_range: parts.parameters_range,
            return_type: parts.return_type,
            return_type_range: parts.return_type_range,
            body_start: parts.body_start,
            reliable,
        });
        return;
    }
    if SCRIPT_CLASSES.contains(&kind_str) && !name.is_empty() {
        let key = collector.add(NewDeclaration {
            base_key: child_key(parent_key, StructureKind::Class, name),
            kind: StructureKind::Class,
            name: name.to_owned(),
            parent_key: parent_key.map(str::to_owned),
            range,
            parameters: None,
            parameters_range: None,
            return_type: None,
            return_type_range: None,
            body_start: body_start_of(node),
            reliable,
        });
        if let Some(body) = node.child_by_field_name("body") {
            collect_script_class_body(body, &key, source, collector);
        }
        return;
    }
    if matches!(kind_str, "internal_module" | "module") && !name.is_empty() {
        let key = collector.add(NewDeclaration {
            base_key: child_key(parent_key, StructureKind::Module, name),
            kind: StructureKind::Module,
            name: name.to_owned(),
            parent_key: parent_key.map(str::to_owned),
            range,
            parameters: None,
            parameters_range: None,
            return_type: None,
            return_type_range: None,
            body_start: body_start_of(node),
            reliable,
        });
        if let Some(body) = node.child_by_field_name("body") {
            collect_script(body, Some(&key), source, collector);
        }
        return;
    }
    if kind_str == "interface_declaration" && !name.is_empty() {
        collector.add(NewDeclaration {
            base_key: child_key(parent_key, StructureKind::Interface, name),
            kind: StructureKind::Interface,
            name: name.to_owned(),
            parent_key: parent_key.map(str::to_owned),
            range,
            parameters: None,
            parameters_range: None,
            return_type: None,
            return_type_range: None,
            body_start: None,
            reliable,
        });
        return;
    }
    if kind_str == "type_alias_declaration" && !name.is_empty() {
        collector.add(NewDeclaration {
            base_key: child_key(parent_key, StructureKind::Type, name),
            kind: StructureKind::Type,
            name: name.to_owned(),
            parent_key: parent_key.map(str::to_owned),
            range,
            parameters: None,
            parameters_range: None,
            return_type: None,
            return_type_range: None,
            body_start: None,
            reliable,
        });
        return;
    }
    if kind_str == "enum_declaration" && !name.is_empty() {
        collector.add(NewDeclaration {
            base_key: child_key(parent_key, StructureKind::Enum, name),
            kind: StructureKind::Enum,
            name: name.to_owned(),
            parent_key: parent_key.map(str::to_owned),
            range,
            parameters: None,
            parameters_range: None,
            return_type: None,
            return_type_range: None,
            body_start: None,
            reliable,
        });
        return;
    }
    if matches!(kind_str, "lexical_declaration" | "variable_declaration") {
        let declarators: Vec<Node<'_>> = named_children(node)
            .into_iter()
            .filter(|child| child.kind() == "variable_declarator")
            .collect();
        let names: Vec<&str> = declarators
            .iter()
            .filter_map(|decl| {
                decl.child_by_field_name("name")
                    .map(|n| node_text(n, source))
            })
            .filter(|n| !n.is_empty())
            .collect();
        if names.is_empty() {
            return;
        }
        let value = if declarators.len() == 1 {
            declarators[0].child_by_field_name("value")
        } else {
            None
        };
        if let Some(val) = value.filter(|v| SCRIPT_FUNCTION_VALUES.contains(&v.kind())) {
            let declared_name = names[0];
            let parts = function_parts(val, source);
            collector.add(NewDeclaration {
                base_key: child_key(parent_key, StructureKind::Function, declared_name),
                kind: StructureKind::Function,
                name: declared_name.to_owned(),
                parent_key: parent_key.map(str::to_owned),
                range,
                parameters: parts.parameters,
                parameters_range: parts.parameters_range,
                return_type: parts.return_type,
                return_type_range: parts.return_type_range,
                body_start: parts.body_start,
                reliable,
            });
            return;
        }
        let joined = names.join(", ");
        collector.add(NewDeclaration {
            base_key: child_key(parent_key, StructureKind::Constant, &joined),
            kind: StructureKind::Constant,
            name: joined,
            parent_key: parent_key.map(str::to_owned),
            range,
            parameters: None,
            parameters_range: None,
            return_type: None,
            return_type_range: None,
            body_start: None,
            reliable,
        });
    }
}

fn accessor_prefix(member_text: &str) -> &'static str {
    let re = Regex::new(
        r"^(?:@[^\n]*\n\s*)*(?:(?:public|private|protected|static|override|readonly|declare|abstract|async)\s+)*(get|set)\s",
    )
    .unwrap();
    match re
        .captures(member_text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
    {
        Some("get") => "get ",
        Some("set") => "set ",
        _ => "",
    }
}

fn collect_script_class_body(
    body: Node<'_>,
    parent_key: &str,
    source: &str,
    collector: &mut DeclarationCollector,
) {
    for_each_member(body, SCRIPT_LEADING, |member, leading_start| {
        let range = with_leading(line_range(member), leading_start);
        let name = member
            .child_by_field_name("name")
            .map(|n| node_text(n, source))
            .unwrap_or("");
        if name.is_empty() {
            return;
        }
        if SCRIPT_METHODS.contains(&member.kind()) {
            let label = format!("{}{name}", accessor_prefix(node_text(member, source)));
            let parts = function_parts(member, source);
            collector.add(NewDeclaration {
                base_key: child_key(Some(parent_key), StructureKind::Method, &label),
                kind: StructureKind::Method,
                name: label,
                parent_key: Some(parent_key.to_owned()),
                range,
                parameters: parts.parameters,
                parameters_range: parts.parameters_range,
                return_type: parts.return_type,
                return_type_range: parts.return_type_range,
                body_start: parts.body_start,
                reliable: !member.has_error(),
            });
        } else if matches!(
            member.kind(),
            "public_field_definition" | "field_definition"
        ) {
            let value = member.child_by_field_name("value");
            let parts = value
                .filter(|v| SCRIPT_FUNCTION_VALUES.contains(&v.kind()))
                .map(|v| function_parts(v, source));
            collector.add(NewDeclaration {
                base_key: child_key(Some(parent_key), StructureKind::Property, name),
                kind: StructureKind::Property,
                name: name.to_owned(),
                parent_key: Some(parent_key.to_owned()),
                range,
                parameters: parts.as_ref().and_then(|p| p.parameters.clone()),
                parameters_range: parts.as_ref().and_then(|p| p.parameters_range),
                return_type: parts.as_ref().and_then(|p| p.return_type.clone()),
                return_type_range: parts.as_ref().and_then(|p| p.return_type_range),
                body_start: parts.as_ref().and_then(|p| p.body_start),
                reliable: !member.has_error(),
            });
        }
    });
}

// ---------- Rust ----------

fn extract_rust_declarations(root: Node<'_>, source: &str) -> Vec<SourceDeclaration> {
    let mut collector = DeclarationCollector::new();
    collect_rust(root, None, None, source, &mut collector);
    collector.finish()
}

fn collect_rust(
    container: Node<'_>,
    parent_key: Option<&str>,
    parent_kind: Option<StructureKind>,
    source: &str,
    collector: &mut DeclarationCollector,
) {
    for_each_member(container, SCRIPT_LEADING, |node, leading_start| {
        let range = with_leading(line_range(node), leading_start);
        let reliable = !node.has_error();
        let name = node
            .child_by_field_name("name")
            .map(|n| node_text(n, source))
            .unwrap_or("");
        match node.kind() {
            "use_declaration" | "extern_crate_declaration" => {
                if parent_key.is_none() {
                    collector.add_import(range, reliable);
                }
            }
            "function_item" | "function_signature_item" => {
                if name.is_empty() {
                    return;
                }
                let kind = if matches!(
                    parent_kind,
                    Some(StructureKind::Impl | StructureKind::Trait)
                ) {
                    StructureKind::Method
                } else {
                    StructureKind::Function
                };
                let parts = function_parts(node, source);
                collector.add(NewDeclaration {
                    base_key: child_key(parent_key, kind, name),
                    kind,
                    name: name.to_owned(),
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: parts.parameters,
                    parameters_range: parts.parameters_range,
                    return_type: parts.return_type,
                    return_type_range: parts.return_type_range,
                    body_start: parts.body_start,
                    reliable,
                });
            }
            "struct_item" | "union_item" if !name.is_empty() => {
                collector.add(NewDeclaration {
                    base_key: child_key(parent_key, StructureKind::Struct, name),
                    kind: StructureKind::Struct,
                    name: name.to_owned(),
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: None,
                    parameters_range: None,
                    return_type: None,
                    return_type_range: None,
                    body_start: body_start_of(node),
                    reliable,
                });
            }
            "enum_item" if !name.is_empty() => {
                collector.add(NewDeclaration {
                    base_key: child_key(parent_key, StructureKind::Enum, name),
                    kind: StructureKind::Enum,
                    name: name.to_owned(),
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: None,
                    parameters_range: None,
                    return_type: None,
                    return_type_range: None,
                    body_start: body_start_of(node),
                    reliable,
                });
            }
            "type_item" if !name.is_empty() => {
                collector.add(NewDeclaration {
                    base_key: child_key(parent_key, StructureKind::Type, name),
                    kind: StructureKind::Type,
                    name: name.to_owned(),
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: None,
                    parameters_range: None,
                    return_type: None,
                    return_type_range: None,
                    body_start: body_start_of(node),
                    reliable,
                });
            }
            "const_item" | "static_item" if !name.is_empty() => {
                collector.add(NewDeclaration {
                    base_key: child_key(parent_key, StructureKind::Constant, name),
                    kind: StructureKind::Constant,
                    name: name.to_owned(),
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: None,
                    parameters_range: None,
                    return_type: None,
                    return_type_range: None,
                    body_start: body_start_of(node),
                    reliable,
                });
            }
            "macro_definition" if !name.is_empty() => {
                collector.add(NewDeclaration {
                    base_key: child_key(parent_key, StructureKind::Macro, name),
                    kind: StructureKind::Macro,
                    name: name.to_owned(),
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: None,
                    parameters_range: None,
                    return_type: None,
                    return_type_range: None,
                    body_start: body_start_of(node),
                    reliable,
                });
            }
            "impl_item" => {
                let Some(ty) = node
                    .child_by_field_name("type")
                    .map(|n| node_text(n, source))
                else {
                    return;
                };
                let label = match node
                    .child_by_field_name("trait")
                    .map(|n| node_text(n, source))
                {
                    Some(tr) => compact(&format!("{tr} for {ty}")),
                    None => compact(ty),
                };
                let key = collector.add(NewDeclaration {
                    base_key: child_key(parent_key, StructureKind::Impl, &label),
                    kind: StructureKind::Impl,
                    name: label,
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: None,
                    parameters_range: None,
                    return_type: None,
                    return_type_range: None,
                    body_start: body_start_of(node),
                    reliable,
                });
                if let Some(body) = node.child_by_field_name("body") {
                    collect_rust(
                        body,
                        Some(&key),
                        Some(StructureKind::Impl),
                        source,
                        collector,
                    );
                }
            }
            "trait_item" | "mod_item" if !name.is_empty() => {
                let kind = if node.kind() == "trait_item" {
                    StructureKind::Trait
                } else {
                    StructureKind::Module
                };
                let key = collector.add(NewDeclaration {
                    base_key: child_key(parent_key, kind, name),
                    kind,
                    name: name.to_owned(),
                    parent_key: parent_key.map(str::to_owned),
                    range,
                    parameters: None,
                    parameters_range: None,
                    return_type: None,
                    return_type_range: None,
                    body_start: body_start_of(node),
                    reliable,
                });
                if let Some(body) = node.child_by_field_name("body") {
                    collect_rust(body, Some(&key), Some(kind), source, collector);
                }
            }
            _ => {}
        }
    });
}

// ---------- Declarative Structure Rules (Python, Go, Java, C#, CSS, JSON) ----------

#[derive(Clone)]
enum NodeStep {
    Field(&'static str),
    Child(&'static str),
}

#[derive(Clone, Default)]
struct TextSource {
    path: Option<Vec<NodeStep>>,
    pattern: Option<&'static str>,
    unquote: bool,
    prefix: Option<&'static str>,
}

type KindFromRule = (Vec<NodeStep>, Vec<(&'static str, StructureKind)>);

#[derive(Clone)]
struct DeclarationRule {
    node: &'static str,
    kind: StructureKind,
    name: Option<TextSource>,
    kind_from: Option<KindFromRule>,
    kind_inside: Vec<(StructureKind, StructureKind)>,
    qualifier: Option<TextSource>,
    parameters: Option<Vec<NodeStep>>,
    return_type: Option<Vec<NodeStep>>,
    body: Option<Vec<NodeStep>>,
    members: bool,
}

struct StructureRules {
    imports: Vec<&'static str>,
    leading: Vec<&'static str>,
    transparent: Vec<&'static str>,
    wrappers: Vec<&'static str>,
    declarations: Vec<DeclarationRule>,
}

fn extract_with_rules(
    root: Node<'_>,
    source: &str,
    rules: &StructureRules,
) -> Vec<SourceDeclaration> {
    let mut collector = DeclarationCollector::new();
    let mut regex_cache: HashMap<&'static str, Regex> = HashMap::new();
    collect_with_rules(
        root,
        None,
        None,
        source,
        rules,
        &mut regex_cache,
        &mut collector,
    );
    collector.finish()
}

fn collect_with_rules(
    container: Node<'_>,
    parent_key: Option<&str>,
    parent_kind: Option<StructureKind>,
    source: &str,
    rules: &StructureRules,
    regex_cache: &mut HashMap<&'static str, Regex>,
    collector: &mut DeclarationCollector,
) {
    for_each_member(container, &rules.leading, |node, leading_start| {
        let range = with_leading(line_range(node), leading_start);
        visit_rule_node(
            node,
            range,
            parent_key,
            parent_kind,
            source,
            rules,
            regex_cache,
            collector,
        );
    });
}

#[allow(clippy::too_many_arguments)]
fn visit_rule_node(
    node: Node<'_>,
    range: LineRange,
    parent_key: Option<&str>,
    parent_kind: Option<StructureKind>,
    source: &str,
    rules: &StructureRules,
    regex_cache: &mut HashMap<&'static str, Regex>,
    collector: &mut DeclarationCollector,
) {
    let kind_name = node.kind();
    if rules.imports.contains(&kind_name) {
        if parent_key.is_none() {
            collector.add_import(range, !node.has_error());
        }
        return;
    }
    if rules.transparent.contains(&kind_name) {
        collect_with_rules(
            node,
            parent_key,
            parent_kind,
            source,
            rules,
            regex_cache,
            collector,
        );
        return;
    }
    if rules.wrappers.contains(&kind_name) {
        let inner: Vec<Node<'_>> = named_children(node)
            .into_iter()
            .filter(|child| {
                let ck = child.kind();
                rules.declarations.iter().any(|r| r.node == ck)
                    || rules.wrappers.contains(&ck)
                    || rules.imports.contains(&ck)
            })
            .collect();
        let single = inner.len() == 1;
        for child in inner {
            visit_rule_node(
                child,
                if single { range } else { line_range(child) },
                parent_key,
                parent_kind,
                source,
                rules,
                regex_cache,
                collector,
            );
        }
        return;
    }
    let Some(rule) = rules.declarations.iter().find(|r| r.node == kind_name) else {
        return;
    };
    let default_name = TextSource::default();
    let name_src = rule.name.as_ref().unwrap_or(&default_name);
    let Some(name) = read_rule_text(node, name_src, source, regex_cache) else {
        return;
    };
    let qualifier = rule
        .qualifier
        .as_ref()
        .and_then(|q| read_rule_text(node, q, source, regex_cache));
    let display_name = match qualifier {
        Some(q) => format!("{q}.{name}"),
        None => name,
    };
    let mut kind = rule.kind;
    if let Some((path, map)) = &rule.kind_from {
        if let Some(target) = follow_path(node, path) {
            if let Some((_, mapped)) = map.iter().find(|(k, _)| *k == target.kind()) {
                kind = *mapped;
            }
        }
    }
    if let Some(pk) = parent_kind {
        if let Some((_, inside_kind)) = rule.kind_inside.iter().find(|(p, _)| *p == pk) {
            kind = *inside_kind;
        }
    }
    let body = rule.body.as_deref().and_then(|p| follow_path(node, p));
    let parts = function_parts_from_nodes(
        rule.parameters
            .as_deref()
            .and_then(|p| follow_path(node, p)),
        rule.return_type
            .as_deref()
            .and_then(|p| follow_path(node, p)),
        body,
        source,
    );
    let key = collector.add(NewDeclaration {
        base_key: child_key(parent_key, kind, &display_name),
        kind,
        name: display_name,
        parent_key: parent_key.map(str::to_owned),
        range,
        parameters: parts.parameters,
        parameters_range: parts.parameters_range,
        return_type: parts.return_type,
        return_type_range: parts.return_type_range,
        body_start: if rule.parameters.is_some() || rule.members {
            parts.body_start
        } else {
            None
        },
        reliable: !node.has_error(),
    });
    if rule.members {
        if let Some(body_node) = body {
            collect_with_rules(
                body_node,
                Some(&key),
                Some(kind),
                source,
                rules,
                regex_cache,
                collector,
            );
        }
    }
}

fn follow_path<'a>(node: Node<'a>, steps: &[NodeStep]) -> Option<Node<'a>> {
    let mut current = node;
    for step in steps {
        current = match step {
            NodeStep::Field(field) => current.child_by_field_name(field)?,
            NodeStep::Child(child_type) => named_children(current)
                .into_iter()
                .find(|child| child.kind() == *child_type)?,
        };
    }
    Some(current)
}

fn read_rule_text(
    node: Node<'_>,
    text_source: &TextSource,
    source: &str,
    regex_cache: &mut HashMap<&'static str, Regex>,
) -> Option<String> {
    let default_steps = [NodeStep::Field("name")];
    let steps = text_source.path.as_deref().unwrap_or(&default_steps);
    let target = follow_path(node, steps)?;
    let raw = node_text(target, source);
    let truncated: String = raw.chars().take(MAX_TEXT_UNITS * 4).collect();
    let mut text: String = compact(&truncated).chars().take(MAX_TEXT_UNITS).collect();
    if let Some(pattern) = text_source.pattern {
        let re = regex_cache
            .entry(pattern)
            .or_insert_with(|| Regex::new(pattern).expect("builtin rule regex must compile"));
        let caps = re.captures(&text)?;
        let matched = caps.get(1).or_else(|| caps.get(0))?;
        text = matched.as_str().trim().to_owned();
    }
    if text_source.unquote {
        let chars: Vec<char> = text.chars().collect();
        if chars.len() >= 2
            && chars[0] == chars[chars.len() - 1]
            && matches!(chars[0], '"' | '\'' | '`')
        {
            text = chars[1..chars.len() - 1].iter().collect();
        }
    }
    if text.is_empty() {
        return None;
    }
    let named = match text_source.prefix {
        Some(prefix) => format!("{prefix}{text}"),
        None => text,
    };
    if named.chars().count() > MAX_NAME_UNITS {
        let shortened: String = named.chars().take(MAX_NAME_UNITS - 1).collect();
        Some(format!("{shortened}…"))
    } else {
        Some(named)
    }
}

fn python_rules() -> StructureRules {
    StructureRules {
        imports: vec![
            "import_statement",
            "import_from_statement",
            "future_import_statement",
        ],
        leading: vec!["comment"],
        transparent: vec![],
        wrappers: vec!["decorated_definition"],
        declarations: vec![
            DeclarationRule {
                node: "class_definition",
                kind: StructureKind::Class,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "function_definition",
                kind: StructureKind::Function,
                name: None,
                kind_from: None,
                kind_inside: vec![(StructureKind::Class, StructureKind::Method)],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("return_type")]),
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "expression_statement",
                kind: StructureKind::Variable,
                name: Some(TextSource {
                    path: Some(vec![NodeStep::Child("assignment"), NodeStep::Field("left")]),
                    pattern: Some(r"^([A-Za-z_][A-Za-z0-9_]*)$"),
                    unquote: false,
                    prefix: None,
                }),
                kind_from: None,
                kind_inside: vec![(StructureKind::Class, StructureKind::Property)],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
        ],
    }
}

fn go_rules() -> StructureRules {
    StructureRules {
        imports: vec!["package_clause", "import_declaration"],
        leading: vec!["comment"],
        transparent: vec![],
        wrappers: vec!["type_declaration", "const_declaration", "var_declaration"],
        declarations: vec![
            DeclarationRule {
                node: "function_declaration",
                kind: StructureKind::Function,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("result")]),
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "method_declaration",
                kind: StructureKind::Method,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: Some(TextSource {
                    path: Some(vec![NodeStep::Field("receiver")]),
                    pattern: Some(r"([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\)$"),
                    unquote: false,
                    prefix: None,
                }),
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("result")]),
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "type_spec",
                kind: StructureKind::Type,
                name: None,
                kind_from: Some((
                    vec![NodeStep::Field("type")],
                    vec![
                        ("struct_type", StructureKind::Struct),
                        ("interface_type", StructureKind::Interface),
                    ],
                )),
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("type")]),
                members: true,
            },
            DeclarationRule {
                node: "type_alias",
                kind: StructureKind::Type,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "method_elem",
                kind: StructureKind::Method,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("result")]),
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "const_spec",
                kind: StructureKind::Constant,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "var_spec",
                kind: StructureKind::Variable,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
        ],
    }
}

fn java_rules() -> StructureRules {
    StructureRules {
        imports: vec!["package_declaration", "import_declaration"],
        leading: vec!["line_comment", "block_comment"],
        transparent: vec![],
        wrappers: vec!["enum_body_declarations"],
        declarations: vec![
            DeclarationRule {
                node: "class_declaration",
                kind: StructureKind::Class,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "record_declaration",
                kind: StructureKind::Class,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "interface_declaration",
                kind: StructureKind::Interface,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "annotation_type_declaration",
                kind: StructureKind::Interface,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "enum_declaration",
                kind: StructureKind::Enum,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "method_declaration",
                kind: StructureKind::Method,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("type")]),
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "constructor_declaration",
                kind: StructureKind::Method,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "field_declaration",
                kind: StructureKind::Property,
                name: Some(TextSource {
                    path: Some(vec![NodeStep::Field("declarator"), NodeStep::Field("name")]),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "constant_declaration",
                kind: StructureKind::Constant,
                name: Some(TextSource {
                    path: Some(vec![NodeStep::Field("declarator"), NodeStep::Field("name")]),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
        ],
    }
}

fn csharp_rules() -> StructureRules {
    StructureRules {
        imports: vec!["using_directive", "extern_alias_directive"],
        leading: vec!["comment"],
        transparent: vec![],
        wrappers: vec![],
        declarations: vec![
            DeclarationRule {
                node: "namespace_declaration",
                kind: StructureKind::Module,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "file_scoped_namespace_declaration",
                kind: StructureKind::Module,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "class_declaration",
                kind: StructureKind::Class,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "record_declaration",
                kind: StructureKind::Class,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "struct_declaration",
                kind: StructureKind::Struct,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "interface_declaration",
                kind: StructureKind::Interface,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: true,
            },
            DeclarationRule {
                node: "enum_declaration",
                kind: StructureKind::Enum,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "delegate_declaration",
                kind: StructureKind::Type,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("type")]),
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "method_declaration",
                kind: StructureKind::Method,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("returns")]),
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "constructor_declaration",
                kind: StructureKind::Method,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "destructor_declaration",
                kind: StructureKind::Method,
                name: Some(TextSource {
                    path: Some(vec![NodeStep::Field("name")]),
                    prefix: Some("~"),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: None,
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "operator_declaration",
                kind: StructureKind::Method,
                name: Some(TextSource {
                    path: Some(vec![NodeStep::Field("operator")]),
                    prefix: Some("operator "),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: Some(vec![NodeStep::Field("parameters")]),
                return_type: Some(vec![NodeStep::Field("type")]),
                body: Some(vec![NodeStep::Field("body")]),
                members: false,
            },
            DeclarationRule {
                node: "property_declaration",
                kind: StructureKind::Property,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "event_declaration",
                kind: StructureKind::Property,
                name: None,
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "field_declaration",
                kind: StructureKind::Property,
                name: Some(TextSource {
                    path: Some(vec![
                        NodeStep::Child("variable_declaration"),
                        NodeStep::Child("variable_declarator"),
                        NodeStep::Field("name"),
                    ]),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
        ],
    }
}

fn css_rules() -> StructureRules {
    StructureRules {
        imports: vec![
            "import_statement",
            "charset_statement",
            "namespace_statement",
        ],
        leading: vec!["comment"],
        transparent: vec![],
        wrappers: vec![],
        declarations: vec![
            DeclarationRule {
                node: "rule_set",
                kind: StructureKind::Rule,
                name: Some(TextSource {
                    path: Some(vec![NodeStep::Child("selectors")]),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Child("block")]),
                members: true,
            },
            DeclarationRule {
                node: "media_statement",
                kind: StructureKind::Rule,
                name: Some(TextSource {
                    path: Some(vec![]),
                    pattern: Some(r"^(@media[^{]*?)\s*\{"),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Child("block")]),
                members: true,
            },
            DeclarationRule {
                node: "supports_statement",
                kind: StructureKind::Rule,
                name: Some(TextSource {
                    path: Some(vec![]),
                    pattern: Some(r"^(@supports[^{]*?)\s*\{"),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Child("block")]),
                members: true,
            },
            DeclarationRule {
                node: "keyframes_statement",
                kind: StructureKind::Rule,
                name: Some(TextSource {
                    path: Some(vec![NodeStep::Child("keyframes_name")]),
                    prefix: Some("@keyframes "),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: None,
                members: false,
            },
            DeclarationRule {
                node: "at_rule",
                kind: StructureKind::Rule,
                name: Some(TextSource {
                    path: Some(vec![]),
                    pattern: Some(r"^(@[\w-]+[^{;]*?)\s*[{;]"),
                    ..TextSource::default()
                }),
                kind_from: None,
                kind_inside: vec![],
                qualifier: None,
                parameters: None,
                return_type: None,
                body: Some(vec![NodeStep::Child("block")]),
                members: true,
            },
        ],
    }
}

fn json_rules() -> StructureRules {
    StructureRules {
        imports: vec![],
        leading: vec![],
        transparent: vec!["object"],
        wrappers: vec![],
        declarations: vec![DeclarationRule {
            node: "pair",
            kind: StructureKind::Key,
            name: Some(TextSource {
                path: Some(vec![NodeStep::Field("key")]),
                unquote: true,
                ..TextSource::default()
            }),
            kind_from: None,
            kind_inside: vec![],
            qualifier: None,
            parameters: None,
            return_type: None,
            body: Some(vec![NodeStep::Field("value")]),
            members: true,
        }],
    }
}

// ---------- Markdown ----------

struct Heading {
    level: usize,
    name: String,
    start: u32,
    end: u32,
}

pub fn extract_markdown_sections(text: &str) -> Vec<SourceDeclaration> {
    let lines: Vec<&str> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect();
    let headings = find_markdown_headings(&lines);
    let mut collector = DeclarationCollector::new();
    let mut open: Vec<(usize, String)> = Vec::new();
    let trailing_empty = usize::from(lines.last().copied() == Some(""));
    let last_line = lines.len().saturating_sub(trailing_empty).max(1) as u32;

    for (index, heading) in headings.iter().enumerate() {
        while open
            .last()
            .is_some_and(|(level, _)| *level >= heading.level)
        {
            open.pop();
        }
        let parent_key = open.last().map(|(_, key)| key.as_str());
        let next = headings[index + 1..]
            .iter()
            .find(|candidate| candidate.level <= heading.level);
        let end = next.map_or(last_line, |n| n.start.saturating_sub(1));
        let own_key = format!("section:{}", heading.name);
        let base_key = match parent_key {
            Some(parent) => format!("{parent}/{own_key}"),
            None => own_key,
        };
        let key = collector.add(NewDeclaration {
            base_key,
            kind: StructureKind::Section,
            name: heading.name.clone(),
            parent_key: parent_key.map(str::to_owned),
            range: LineRange {
                start: heading.start,
                end: end.max(heading.end),
            },
            parameters: None,
            parameters_range: None,
            return_type: None,
            return_type_range: None,
            body_start: Some(heading.end + 1),
            reliable: true,
        });
        open.push((heading.level, key));
    }
    collector.finish()
}

fn find_markdown_headings(lines: &[&str]) -> Vec<Heading> {
    let atx_re = Regex::new(r"^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$").unwrap();
    let setext_re = Regex::new(r"^ {0,3}(=+|-+)[ \t]*$").unwrap();
    let fence_re = Regex::new(r"^ {0,3}(`{3,}|~{3,})").unwrap();
    let list_or_quote_re = Regex::new(r"^ {0,3}(?:[-*+>]|\d+[.)])\s").unwrap();

    let mut headings: Vec<Heading> = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut index = 0usize;

    if lines.first().is_some_and(|line| line.trim() == "---") {
        if let Some(close) = lines
            .iter()
            .enumerate()
            .skip(1)
            .find_map(|(i, line)| matches!(line.trim(), "---" | "...").then_some(i))
        {
            index = close + 1;
        }
    }

    while index < lines.len() {
        let line = lines[index];
        let fence_match = fence_re
            .captures(line)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str());
        if let Some((marker, len)) = fence {
            if let Some(m) = fence_match {
                if m.starts_with(marker) && m.len() >= len && line.trim() == m {
                    fence = None;
                }
            }
            index += 1;
            continue;
        }
        if let Some(m) = fence_match {
            fence = Some((m.chars().next().unwrap_or('`'), m.len()));
            index += 1;
            continue;
        }
        if let Some(caps) = atx_re.captures(line) {
            let hashes = caps.get(1).map_or("", |m| m.as_str());
            let title = caps.get(2).map_or("", |m| m.as_str());
            headings.push(Heading {
                level: hashes.len(),
                name: heading_name(title),
                start: index as u32 + 1,
                end: index as u32 + 1,
            });
            index += 1;
            continue;
        }
        if let Some(next_line) = lines.get(index + 1) {
            if let Some(caps) = setext_re.captures(next_line) {
                let underline = caps.get(1).map_or("", |m| m.as_str());
                let prev_end = headings.last().map(|h| h.end);
                if !line.trim().is_empty()
                    && !list_or_quote_re.is_match(line)
                    && prev_end != Some(index as u32)
                {
                    headings.push(Heading {
                        level: if underline.starts_with('=') { 1 } else { 2 },
                        name: heading_name(line),
                        start: index as u32 + 1,
                        end: index as u32 + 2,
                    });
                    index += 2;
                    continue;
                }
            }
        }
        index += 1;
    }
    headings
}

fn heading_name(text: &str) -> String {
    let compacted = compact(text);
    let name = if compacted.is_empty() {
        "#".to_owned()
    } else {
        compacted
    };
    if name.chars().count() > MAX_NAME_UNITS {
        let shortened: String = name.chars().take(MAX_NAME_UNITS - 1).collect();
        format!("{shortened}…")
    } else {
        name
    }
}
