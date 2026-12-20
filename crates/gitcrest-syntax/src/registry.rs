use std::path::Path;

use serde::{Deserialize, Serialize};
use tree_sitter::Language;

/// Built-in grammar identifier supported natively without WebAssembly.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BuiltinLanguageId {
    Javascript,
    Jsx,
    Typescript,
    Tsx,
    Rust,
    Python,
    Go,
    Java,
    Csharp,
    Css,
    Json,
    Markdown,
}

/// Plain-text traits of a language used by code-review descriptions (comments & debug patterns).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageSyntax {
    #[serde(default)]
    pub line_comments: Vec<String>,
    #[serde(default)]
    pub block_comments: Vec<(String, String)>,
    #[serde(default)]
    pub debug_patterns: Vec<String>,
}

/// Metadata for a third-party language plugin discovered inside the user plugin directory.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguagePluginManifest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub file_names: Vec<String>,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub grammar_file: Option<String>,
    #[serde(default)]
    pub syntax: Option<LanguageSyntax>,
}

#[derive(Clone, Debug)]
pub struct BuiltinLanguageInfo {
    pub id: BuiltinLanguageId,
    pub slug: &'static str,
    pub name: &'static str,
    pub extensions: &'static [&'static str],
    pub file_names: &'static [&'static str],
    pub version: &'static str,
}

const BUILTIN_LANGUAGES: &[BuiltinLanguageInfo] = &[
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Javascript,
        slug: "javascript",
        name: "JavaScript",
        extensions: &["js", "mjs", "cjs"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Jsx,
        slug: "jsx",
        name: "JSX",
        extensions: &["jsx"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Typescript,
        slug: "typescript",
        name: "TypeScript",
        extensions: &["ts", "mts", "cts"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Tsx,
        slug: "tsx",
        name: "TSX",
        extensions: &["tsx"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Rust,
        slug: "rust",
        name: "Rust",
        extensions: &["rs"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Python,
        slug: "python",
        name: "Python",
        extensions: &["py", "pyi", "pyw"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Go,
        slug: "go",
        name: "Go",
        extensions: &["go"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Java,
        slug: "java",
        name: "Java",
        extensions: &["java"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Csharp,
        slug: "csharp",
        name: "C#",
        extensions: &["cs"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Css,
        slug: "css",
        name: "CSS",
        extensions: &["css"],
        file_names: &[],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Json,
        slug: "json",
        name: "JSON",
        extensions: &["json", "jsonc"],
        file_names: &[".eslintrc", ".prettierrc", ".babelrc"],
        version: "builtin-1",
    },
    BuiltinLanguageInfo {
        id: BuiltinLanguageId::Markdown,
        slug: "markdown",
        name: "Markdown",
        extensions: &["md", "markdown", "mdx"],
        file_names: &[],
        version: "builtin-1",
    },
];

/// Central registry for built-in native Tree-sitter grammars and optional plugin manifests.
#[derive(Clone, Debug, Default)]
pub struct SyntaxRegistry {
    plugins: Vec<LanguagePluginManifest>,
}

impl SyntaxRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Scan a user `language-plugins` directory for plugin manifests (`manifest.json` or `*.json`).
    pub fn with_plugin_dir(plugin_dir: &Path) -> Self {
        Self {
            plugins: scan_plugin_directory(plugin_dir),
        }
    }

    pub fn builtin_languages(&self) -> &'static [BuiltinLanguageInfo] {
        BUILTIN_LANGUAGES
    }

    pub fn plugins(&self) -> &[LanguagePluginManifest] {
        &self.plugins
    }

    /// Resolve a built-in language from a repository-relative or full file path.
    pub fn detect_builtin(&self, path: &str) -> Option<BuiltinLanguageId> {
        let file_name = path
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(path)
            .to_ascii_lowercase();
        for info in BUILTIN_LANGUAGES {
            if info.file_names.iter().any(|name| *name == file_name) {
                return Some(info.id);
            }
        }
        let ext = file_name.rsplit_once('.')?.1;
        for info in BUILTIN_LANGUAGES {
            if info.extensions.iter().any(|candidate| *candidate == ext) {
                return Some(info.id);
            }
        }
        None
    }

    /// Return the native compiled Tree-sitter `Language` for the given built-in language.
    /// Markdown uses a dedicated line-based section parser and returns `None`.
    pub fn tree_sitter_language(&self, id: BuiltinLanguageId) -> Option<Language> {
        match id {
            BuiltinLanguageId::Javascript | BuiltinLanguageId::Jsx => {
                Some(tree_sitter_javascript::LANGUAGE.into())
            }
            BuiltinLanguageId::Typescript => {
                Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
            }
            BuiltinLanguageId::Tsx => Some(tree_sitter_typescript::LANGUAGE_TSX.into()),
            BuiltinLanguageId::Rust => Some(tree_sitter_rust::LANGUAGE.into()),
            BuiltinLanguageId::Python => Some(tree_sitter_python::LANGUAGE.into()),
            BuiltinLanguageId::Go => Some(tree_sitter_go::LANGUAGE.into()),
            BuiltinLanguageId::Java => Some(tree_sitter_java::LANGUAGE.into()),
            BuiltinLanguageId::Csharp => Some(tree_sitter_c_sharp::LANGUAGE.into()),
            BuiltinLanguageId::Css => Some(tree_sitter_css::LANGUAGE.into()),
            BuiltinLanguageId::Json => Some(tree_sitter_json::LANGUAGE.into()),
            BuiltinLanguageId::Markdown => None,
        }
    }

    /// Return plain-text comment and debug-output traits for code-review analysis.
    pub fn syntax_traits(&self, id: BuiltinLanguageId) -> LanguageSyntax {
        let c_comments = || {
            (
                vec!["//".to_owned()],
                vec![("/*".to_owned(), "*/".to_owned())],
            )
        };
        let script_debug = || {
            vec![
                r"\bconsole\.(?:log|debug|info|trace|dir|table)\s*\(".to_owned(),
                r"\bdebugger\b".to_owned(),
            ]
        };

        match id {
            BuiltinLanguageId::Javascript
            | BuiltinLanguageId::Jsx
            | BuiltinLanguageId::Typescript
            | BuiltinLanguageId::Tsx => {
                let (line_comments, block_comments) = c_comments();
                LanguageSyntax {
                    line_comments,
                    block_comments,
                    debug_patterns: script_debug(),
                }
            }
            BuiltinLanguageId::Rust => {
                let (line_comments, block_comments) = c_comments();
                LanguageSyntax {
                    line_comments,
                    block_comments,
                    debug_patterns: vec![
                        r"\bdbg!\s*\(".to_owned(),
                        r"\be?println!\s*\(".to_owned(),
                    ],
                }
            }
            BuiltinLanguageId::Python => LanguageSyntax {
                line_comments: vec!["#".to_owned()],
                block_comments: Vec::new(),
                debug_patterns: vec![
                    r"^\s*print\s*\(".to_owned(),
                    r"\bbreakpoint\s*\(".to_owned(),
                    r"\bpdb\.set_trace\s*\(".to_owned(),
                ],
            },
            BuiltinLanguageId::Go => {
                let (line_comments, block_comments) = c_comments();
                LanguageSyntax {
                    line_comments,
                    block_comments,
                    debug_patterns: vec![
                        r"\bfmt\.Print(?:ln|f)?\s*\(".to_owned(),
                        r"^\s*println\s*\(".to_owned(),
                    ],
                }
            }
            BuiltinLanguageId::Java => {
                let (line_comments, block_comments) = c_comments();
                LanguageSyntax {
                    line_comments,
                    block_comments,
                    debug_patterns: vec![
                        r"\bSystem\.(?:out|err)\.print(?:ln|f)?\s*\(".to_owned(),
                        r"\.printStackTrace\s*\(\s*\)".to_owned(),
                    ],
                }
            }
            BuiltinLanguageId::Csharp => {
                let (line_comments, block_comments) = c_comments();
                LanguageSyntax {
                    line_comments,
                    block_comments,
                    debug_patterns: vec![
                        r"\bConsole\.Write(?:Line)?\s*\(".to_owned(),
                        r"\bDebug\.Write(?:Line)?\s*\(".to_owned(),
                        r"\bDebugger\.Break\s*\(".to_owned(),
                    ],
                }
            }
            BuiltinLanguageId::Css => LanguageSyntax {
                line_comments: Vec::new(),
                block_comments: vec![("/*".to_owned(), "*/".to_owned())],
                debug_patterns: Vec::new(),
            },
            BuiltinLanguageId::Json => LanguageSyntax::default(),
            BuiltinLanguageId::Markdown => LanguageSyntax {
                line_comments: Vec::new(),
                block_comments: vec![("<!--".to_owned(), "-->".to_owned())],
                debug_patterns: Vec::new(),
            },
        }
    }
}

/// Safely discover language plugin manifests inside a user directory without escaping it.
pub fn scan_plugin_directory(plugin_dir: &Path) -> Vec<LanguagePluginManifest> {
    let Ok(entries) = std::fs::read_dir(plugin_dir) else {
        return Vec::new();
    };
    let mut manifests = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let manifest_path = if path.is_dir() {
            path.join("manifest.json")
        } else if path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        {
            path
        } else {
            continue;
        };
        let Ok(raw) = std::fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<LanguagePluginManifest>(&raw) else {
            continue;
        };
        if !manifest.id.trim().is_empty() && !manifest.name.trim().is_empty() {
            manifests.push(manifest);
        }
    }
    manifests.sort_by(|left, right| left.id.cmp(&right.id));
    manifests
}
