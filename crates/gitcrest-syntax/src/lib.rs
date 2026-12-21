pub mod highlight;
pub mod registry;
pub mod review_diff;
pub mod structure;

pub use highlight::{
    collect_tree_highlights, highlight_rope, highlight_source, parse_rope, parse_source,
    HighlightSpan, HighlightTokenKind,
};
pub use registry::{
    scan_plugin_directory, BuiltinLanguageId, BuiltinLanguageInfo, LanguagePluginManifest,
    LanguageSyntax, SyntaxRegistry,
};
pub use review_diff::{
    analyze_code_review, analyze_file_diff, row_key, structure_selection, ChangeFact,
    ChangeFactKind, CodeReviewAnalysis, CodeReviewInput, CodeReviewResult, DiffDocumentInput,
    DiffHunkInput, DiffRowInput, DiffSide, NoiseKind, ReviewAtom, ReviewStructure,
    ReviewStructureKind, RowSelection, SideLine, StructureChangeStatus, StructureSelectionResult,
    OTHER_STRUCTURE_ID,
};
pub use structure::{
    extract_markdown_sections, extract_source_declarations, ExtractedDeclarations, LineRange,
    SourceDeclaration, StructureKind,
};

#[cfg(test)]
mod tests {
    use ropey::Rope;

    use super::*;

    fn make_simple_full_diff(old: &str, new: &str) -> DiffDocumentInput {
        let old_lines: Vec<&str> = old.lines().collect();
        let new_lines: Vec<&str> = new.lines().collect();
        let max_len = old_lines.len().max(new_lines.len());
        let mut rows = Vec::with_capacity(max_len);
        for idx in 0..max_len {
            let o = old_lines.get(idx).copied();
            let n = new_lines.get(idx).copied();
            let is_change = o != n;
            rows.push(DiffRowInput {
                is_change,
                old_line: o.map(|_| idx as u32 + 1),
                new_line: n.map(|_| idx as u32 + 1),
                old_text: o.map(str::to_owned),
                new_text: n.map(str::to_owned),
            });
        }
        DiffDocumentInput {
            revision: "rev-1".to_owned(),
            hunks: vec![DiffHunkInput { rows }],
        }
    }

    #[test]
    fn detects_all_builtin_languages_and_highlights_rope_slices() {
        let registry = SyntaxRegistry::new();
        let samples: &[(&str, BuiltinLanguageId, &str)] = &[
            ("src/app.ts", BuiltinLanguageId::Typescript, "export function greet(name: string): string { return `hi ${name}`; }\n"),
            ("src/view.tsx", BuiltinLanguageId::Tsx, "export const App = () => <div className=\"x\">ok</div>;\n"),
            ("src/util.js", BuiltinLanguageId::Javascript, "function add(a, b) { return a + b; }\n"),
            ("src/lib.rs", BuiltinLanguageId::Rust, "pub struct User { id: u64 }\nimpl User { pub fn id(&self) -> u64 { self.id } }\n"),
            ("app.py", BuiltinLanguageId::Python, "class Service:\n    def run(self, x: int) -> int:\n        return x + 1\n"),
            ("main.go", BuiltinLanguageId::Go, "package main\ntype Server struct{}\nfunc (s *Server) Start() error { return nil }\n"),
            ("App.java", BuiltinLanguageId::Java, "public class App { public int run(int x) { return x; } }\n"),
            ("Program.cs", BuiltinLanguageId::Csharp, "public class Program { public int Run(int x) { return x; } }\n"),
            ("style.css", BuiltinLanguageId::Css, ".btn { color: red; }\n"),
            ("package.json", BuiltinLanguageId::Json, "{ \"name\": \"gitcrest\", \"version\": \"0.2.0\" }\n"),
            ("README.md", BuiltinLanguageId::Markdown, "# Title\n\n## Details\nBody text.\n"),
        ];

        for &(path, expected_lang, source) in samples {
            assert_eq!(
                registry.detect_builtin(path),
                Some(expected_lang),
                "path {path}"
            );
            let rope = Rope::from_str(source);
            let spans_str = highlight_source(&registry, expected_lang, source, None);
            let spans_rope = highlight_rope(&registry, expected_lang, &rope, None);
            assert!(!spans_str.is_empty(), "expected highlight spans for {path}");
            assert_eq!(
                spans_str, spans_rope,
                "rope and str highlights must match for {path}"
            );

            let extracted = extract_source_declarations(&registry, expected_lang, source);
            assert!(!extracted.recovered, "parse error in {path}");
            assert!(
                !extracted.declarations.is_empty(),
                "expected declarations for {path}"
            );
        }
    }

    #[test]
    fn extracts_rust_impl_methods_and_analyzes_signature_body_and_debug_facts() {
        let registry = SyntaxRegistry::new();
        let old = "\
use std::fmt;

pub struct Client {
    timeout: u64,
}

impl Client {
    pub fn fetch(&self, url: &str) -> bool {
        url.starts_with(\"https\")
    }
}
";
        let new = "\
use std::fmt;

pub struct Client {
    timeout: u64,
}

impl Client {
    pub fn fetch(&self, url: &str, retries: u8) -> Result<bool, fmt::Error> {
        dbg!(retries);
        Ok(url.starts_with(\"https\"))
    }
}
";
        let doc = make_simple_full_diff(old, new);
        let CodeReviewResult::Ready(analysis) =
            analyze_file_diff(&registry, BuiltinLanguageId::Rust, &doc, None)
        else {
            panic!("expected ready review analysis");
        };

        let fetch = analysis
            .structures
            .iter()
            .find(|s| s.id == "impl:Client/method:fetch")
            .expect("expected impl:Client/method:fetch structure");
        assert_eq!(fetch.status, StructureChangeStatus::Modified);
        assert!(fetch
            .facts
            .iter()
            .any(|f| f.kind == ChangeFactKind::Parameters));
        assert!(fetch
            .facts
            .iter()
            .any(|f| f.kind == ChangeFactKind::ReturnType));
        assert!(fetch.facts.iter().any(|f| f.kind == ChangeFactKind::Body));
        assert!(fetch.facts.iter().any(|f| f.kind == ChangeFactKind::Debug));
        assert!(!analysis.debug_atoms.is_empty());
    }

    #[test]
    fn detects_formatting_and_comment_only_noise_and_markdown_sections() {
        let registry = SyntaxRegistry::new();
        let old_ts = "export function sum(a: number, b: number) {\n  return a + b;\n}\n";
        let new_ts = "export function sum(a: number, b: number) {\n  // add both numbers\n  return a + b;\n}\n";
        let doc = make_simple_full_diff(old_ts, new_ts);
        let CodeReviewResult::Ready(analysis) =
            analyze_file_diff(&registry, BuiltinLanguageId::Typescript, &doc, None)
        else {
            panic!("expected ready analysis");
        };
        let sum = analysis
            .structures
            .iter()
            .find(|s| s.id == "function:sum")
            .expect("expected function:sum");
        assert_eq!(sum.noise, Some(NoiseKind::Comments));

        let md = "---\ntitle: Spec\n---\n# Overview\nIntro\n```md\n# Not a heading\n```\n## Goals\nFast\n";
        let sections = extract_markdown_sections(md);
        assert_eq!(sections.len(), 2);
        assert_eq!(sections[0].key, "section:Overview");
        assert_eq!(sections[1].key, "section:Overview/section:Goals");
    }

    #[test]
    fn structure_selection_handles_parent_and_member_inclusion() {
        let registry = SyntaxRegistry::new();
        let old = "class Repo {\n  open() { return 1; }\n}\n";
        let new = "class Repo {\n  open() { return 2; }\n}\n";
        let doc = make_simple_full_diff(old, new);
        let CodeReviewResult::Ready(analysis) =
            analyze_file_diff(&registry, BuiltinLanguageId::Typescript, &doc, Some(&doc))
        else {
            panic!("expected ready analysis");
        };
        let sel = structure_selection(&analysis, "class:Repo", true);
        assert_eq!(sel.rows.len(), 1);
        assert_eq!(sel.withheld, 0);
    }
}
