use std::{
    fs,
    path::PathBuf,
    sync::{
        LazyLock, RwLock,
        atomic::{AtomicBool, Ordering},
    },
};

use gpui_kit::{Rgba, rgb, rgba};
use serde_json::Value;

/// Resolved native theme palette and density/typography settings shared across all 120Hz GPUI views
/// (`NativeDiffView`, `NativeCommitGraph`, `NativeConflictView`, `NativeLogConsole`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NativeThemePalette {
    pub is_dark: bool,
    pub canvas: u32,
    pub surface: u32,
    pub surface_raised: u32,
    pub surface_soft: u32,
    pub line: u32,
    pub line_strong: u32,
    pub text: u32,
    pub text_secondary: u32,
    pub text_muted: u32,
    pub accent: u32,
    pub accent_strong: u32,
    pub on_accent: u32,
    pub green: u32,
    pub amber: u32,
    pub danger: u32,
    pub git_added: u32,
    pub git_deleted: u32,
    pub syntax_keyword: u32,
    pub syntax_string: u32,
    pub syntax_number: u32,
    pub syntax_comment: u32,
    pub syntax_function: u32,
    pub syntax_type: u32,
    pub syntax_property: u32,
    pub syntax_constant: u32,
    pub syntax_tag: u32,
    pub graph_lanes: [u32; 6],
    pub graph_color_lanes: bool,
    pub graph_row_height: f32,
    pub ui_font_size: f32,
    pub code_font_size: f32,
    pub radius_scale: f32,
}

impl NativeThemePalette {
    pub const fn dark_default() -> Self {
        Self {
            is_dark: true,
            canvas: 0x0e1116,
            surface: 0x161b22,
            surface_raised: 0x212833,
            surface_soft: 0x1c222b,
            line: 0x2b3340,
            line_strong: 0x3d4859,
            text: 0xeef2f7,
            text_secondary: 0x9aa6b5,
            text_muted: 0x738194,
            accent: 0x4ea8ea,
            accent_strong: 0x75c2f8,
            on_accent: 0x07131e,
            green: 0x57c882,
            amber: 0xe5b567,
            danger: 0xf07178,
            git_added: 0x57c882,
            git_deleted: 0xf07178,
            syntax_keyword: 0xc099ff,
            syntax_string: 0x7fd49d,
            syntax_number: 0xe8b96f,
            syntax_comment: 0x738194,
            syntax_function: 0x75c2f8,
            syntax_type: 0x67d5d1,
            syntax_property: 0xd8a6cc,
            syntax_constant: 0xf0a372,
            syntax_tag: 0xec8c8c,
            graph_lanes: [0x4ea8ea, 0xc084fc, 0x57c882, 0xf29954, 0xf07178, 0x5eead4],
            graph_color_lanes: true,
            graph_row_height: 32.0,
            ui_font_size: 13.0,
            code_font_size: 13.0,
            radius_scale: 1.0,
        }
    }

    pub const fn light_default() -> Self {
        Self {
            is_dark: false,
            canvas: 0xe8edf3,
            surface: 0xf5f7fa,
            surface_raised: 0xffffff,
            surface_soft: 0xedf1f6,
            line: 0xd2dae4,
            line_strong: 0xb4c1d1,
            text: 0x111827,
            text_secondary: 0x435061,
            text_muted: 0x647285,
            accent: 0x0d6ebd,
            accent_strong: 0x09589c,
            on_accent: 0xffffff,
            green: 0x1d7f46,
            amber: 0x9a6209,
            danger: 0xc8373e,
            git_added: 0x1d7f46,
            git_deleted: 0xc8373e,
            syntax_keyword: 0x6e39b8,
            syntax_string: 0x1d7f46,
            syntax_number: 0x9a6209,
            syntax_comment: 0x647285,
            syntax_function: 0x09589c,
            syntax_type: 0x0c7270,
            syntax_property: 0x992d65,
            syntax_constant: 0xb55012,
            syntax_tag: 0xb83c3c,
            graph_lanes: [0x0d6ebd, 0x8b46d9, 0x1d7f46, 0xc25713, 0xc8373e, 0x0c7270],
            graph_color_lanes: true,
            graph_row_height: 32.0,
            ui_font_size: 13.0,
            code_font_size: 13.0,
            radius_scale: 1.0,
        }
    }

    pub fn rgb(color: u32) -> Rgba {
        rgb(color)
    }

    pub fn with_alpha(color: u32, alpha: u8) -> Rgba {
        rgba((color << 8) | (alpha as u32))
    }

    pub fn effective_lanes(&self) -> [u32; 6] {
        if self.graph_color_lanes {
            self.graph_lanes
        } else {
            [self.accent; 6]
        }
    }
}

impl Default for NativeThemePalette {
    fn default() -> Self {
        Self::dark_default()
    }
}

static NATIVE_PALETTE: LazyLock<RwLock<NativeThemePalette>> =
    LazyLock::new(|| RwLock::new(NativeThemePalette::dark_default()));

static IS_ZH_LOCALE: AtomicBool = AtomicBool::new(true);

static CODE_FONT_FAMILY: LazyLock<RwLock<Option<String>>> = LazyLock::new(|| RwLock::new(None));

static DATA_DIR: LazyLock<RwLock<Option<PathBuf>>> = LazyLock::new(|| RwLock::new(None));

/// Platform-appropriate monospace fallback matching `DESIGN.md`.
pub fn default_monospace_family() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "SF Mono"
    }
    #[cfg(target_os = "windows")]
    {
        "Consolas"
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        "monospace"
    }
}

/// Active monospace family: honors user-configured `codeFontFamily` from Appearance settings,
/// falling back to the platform default monospace font.
pub fn current_code_font_family() -> String {
    if let Ok(guard) = CODE_FONT_FAMILY.read()
        && let Some(ref custom) = *guard
        && !custom.trim().is_empty()
    {
        return custom.clone();
    }
    default_monospace_family().to_owned()
}

pub fn set_native_locale(locale: &str) {
    IS_ZH_LOCALE.store(locale.eq_ignore_ascii_case("zh"), Ordering::Relaxed);
}

pub fn is_zh_locale() -> bool {
    IS_ZH_LOCALE.load(Ordering::Relaxed)
}

pub fn ui_text<'a>(zh: &'a str, en: &'a str) -> &'a str {
    if is_zh_locale() { zh } else { en }
}

/// Configure the persistent application data directory (typically `%APPDATA%/GitCrest`)
/// where `appearance.json` and `preferences.json` are stored beside `gitcrest.sqlite`.
pub fn set_data_dir(dir: PathBuf) {
    if let Ok(mut guard) = DATA_DIR.write() {
        *guard = Some(dir);
    }
}

pub fn current_data_dir() -> Option<PathBuf> {
    DATA_DIR.read().ok().and_then(|guard| guard.clone())
}

fn appearance_file_path() -> PathBuf {
    if let Some(dir) = current_data_dir() {
        return dir.join("appearance.json");
    }
    PathBuf::from("appearance.json")
}

/// Read persisted appearance preferences JSON from disk (empty string if none exists yet).
pub fn read_appearance_json() -> String {
    let path = appearance_file_path();
    if !path.exists() {
        crate::preferences::ensure_electron_migration();
    }
    fs::read_to_string(path).unwrap_or_default()
}

/// Atomically persist appearance preferences JSON to disk across Windows/macOS/Linux.
pub fn write_appearance_json(json_str: &str) -> Result<bool, String> {
    let parsed: Value = serde_json::from_str(json_str)
        .map_err(|e| format!("Invalid appearance JSON payload: {e}"))?;
    if !parsed.is_object() {
        return Err("Appearance JSON must be an object".to_owned());
    }
    let path = appearance_file_path();
    crate::preferences::write_file_atomic(&path, json_str.as_bytes())?;
    Ok(true)
}

/// Parse a `#rrggbb` or `#rgb` CSS hex string into a 24-bit `0xRRGGBB` integer.
pub fn parse_hex_rgb(raw: &str) -> Option<u32> {
    let hex = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    match hex.len() {
        6 => u32::from_str_radix(hex, 16).ok(),
        3 => {
            let mut chars = hex.chars();
            let r = chars.next()?.to_digit(16)?;
            let g = chars.next()?.to_digit(16)?;
            let b = chars.next()?.to_digit(16)?;
            Some(((r * 17) << 16) | ((g * 17) << 8) | (b * 17))
        }
        _ => None,
    }
}

fn read_hex(obj: &serde_json::Map<String, Value>, key: &str, fallback: u32) -> u32 {
    obj.get(key)
        .and_then(Value::as_str)
        .and_then(parse_hex_rgb)
        .unwrap_or(fallback)
}

/// Return a snapshot of the active native GPUI theme palette.
pub fn current_palette() -> NativeThemePalette {
    NATIVE_PALETTE
        .read()
        .map(|g| *g)
        .unwrap_or_else(|_| NativeThemePalette::dark_default())
}

/// Fallback helper when `set_native_theme(dark)` is invoked without a full custom palette.
pub fn set_default_for_mode(dark: bool) {
    if let Ok(mut guard) = NATIVE_PALETTE.write() {
        if guard.is_dark != dark {
            let mut next = if dark {
                NativeThemePalette::dark_default()
            } else {
                NativeThemePalette::light_default()
            };
            next.graph_color_lanes = guard.graph_color_lanes;
            next.graph_row_height = guard.graph_row_height;
            next.ui_font_size = guard.ui_font_size;
            next.code_font_size = guard.code_font_size;
            next.radius_scale = guard.radius_scale;
            *guard = next;
        }
    }
}

/// Apply a full resolved theme payload from JS (`{ isDark, palette: { ... }, graphColorLanes, graphRowHeight, codeFontSize }`).
/// Returns the resolved `is_dark` flag.
pub fn apply_native_palette_json(json_str: &str) -> Result<bool, String> {
    let root: Value =
        serde_json::from_str(json_str).map_err(|e| format!("Invalid native palette JSON: {e}"))?;
    let Some(obj) = root.as_object() else {
        return Err("Native palette payload must be a JSON object".to_owned());
    };
    let is_dark = obj.get("isDark").and_then(Value::as_bool).unwrap_or(true);
    let mut next = if is_dark {
        NativeThemePalette::dark_default()
    } else {
        NativeThemePalette::light_default()
    };

    if let Some(pal) = obj.get("palette").and_then(Value::as_object) {
        next.canvas = read_hex(pal, "canvas", next.canvas);
        next.surface = read_hex(pal, "surface", next.surface);
        next.surface_raised = read_hex(pal, "surfaceRaised", next.surface_raised);
        next.surface_soft = read_hex(pal, "surfaceSoft", next.surface_soft);
        next.line = read_hex(pal, "line", next.line);
        next.line_strong = read_hex(pal, "lineStrong", next.line_strong);
        next.text = read_hex(pal, "text", next.text);
        next.text_secondary = read_hex(pal, "textSecondary", next.text_secondary);
        next.text_muted = read_hex(pal, "textMuted", next.text_muted);
        next.accent = read_hex(pal, "accent", next.accent);
        next.accent_strong = read_hex(pal, "accentStrong", next.accent_strong);
        next.on_accent = read_hex(pal, "onAccent", next.on_accent);
        next.green = read_hex(pal, "green", next.green);
        next.amber = read_hex(pal, "amber", next.amber);
        next.danger = read_hex(pal, "danger", next.danger);
        next.git_added = read_hex(pal, "gitAdded", next.green);
        next.git_deleted = read_hex(pal, "gitDeleted", next.danger);
        next.syntax_keyword = read_hex(pal, "syntaxKeyword", next.syntax_keyword);
        next.syntax_string = read_hex(pal, "syntaxString", next.syntax_string);
        next.syntax_number = read_hex(pal, "syntaxNumber", next.syntax_number);
        next.syntax_comment = read_hex(pal, "syntaxComment", next.syntax_comment);
        next.syntax_function = read_hex(pal, "syntaxFunction", next.syntax_function);
        next.syntax_type = read_hex(pal, "syntaxType", next.syntax_type);
        next.syntax_property = read_hex(pal, "syntaxProperty", next.syntax_property);
        next.syntax_constant = read_hex(pal, "syntaxConstant", next.syntax_constant);
        next.syntax_tag = read_hex(pal, "syntaxTag", next.syntax_tag);
        next.graph_lanes = [
            read_hex(pal, "graphLane1", next.accent),
            read_hex(pal, "graphLane2", next.graph_lanes[1]),
            read_hex(pal, "graphLane3", next.graph_lanes[2]),
            read_hex(pal, "graphLane4", next.graph_lanes[3]),
            read_hex(pal, "graphLane5", next.graph_lanes[4]),
            read_hex(pal, "graphLane6", next.graph_lanes[5]),
        ];
    }

    if let Some(lanes) = obj.get("graphColorLanes").and_then(Value::as_bool) {
        next.graph_color_lanes = lanes;
    }
    if let Some(row_h) = obj.get("graphRowHeight").and_then(Value::as_f64) {
        next.graph_row_height = (row_h as f32).clamp(24.0, 48.0);
    }
    if let Some(ui_fs) = obj.get("uiFontSize").and_then(Value::as_f64) {
        next.ui_font_size = (ui_fs as f32).clamp(12.0, 18.0);
    }
    if let Some(code_fs) = obj.get("codeFontSize").and_then(Value::as_f64) {
        next.code_font_size = (code_fs as f32).clamp(10.0, 22.0);
    }
    if let Some(radius_scale) = obj.get("radiusScale").and_then(Value::as_f64) {
        next.radius_scale = (radius_scale as f32).clamp(0.0, 2.0);
    }
    if let Some(code_font) = obj.get("codeFontFamily").and_then(Value::as_str)
        && let Ok(mut font_guard) = CODE_FONT_FAMILY.write()
    {
        let trimmed = code_font.trim();
        *font_guard = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        };
    }
    if let Some(locale) = obj.get("locale").and_then(Value::as_str) {
        set_native_locale(locale);
    }

    if let Ok(mut guard) = NATIVE_PALETTE.write() {
        *guard = next;
    }
    Ok(is_dark)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_six_and_three_digit_hex() {
        assert_eq!(parse_hex_rgb("#171b21"), Some(0x171b21));
        assert_eq!(parse_hex_rgb("#fff"), Some(0xffffff));
        assert_eq!(parse_hex_rgb("086d98"), Some(0x086d98));
        assert_eq!(parse_hex_rgb("not-a-color"), None);
    }

    #[test]
    fn applies_palette_json_and_respects_graph_lane_toggle() {
        let payload = serde_json::json!({
            "isDark": true,
            "graphColorLanes": false,
            "graphRowHeight": 40.0,
            "codeFontSize": 15.0,
            "palette": {
                "canvas": "#191513",
                "accent": "#e09060",
                "graphLane1": "#e09060",
                "graphLane2": "#60b0e0"
            }
        })
        .to_string();
        let is_dark = apply_native_palette_json(&payload).unwrap();
        assert!(is_dark);
        let p = current_palette();
        assert_eq!(p.canvas, 0x191513);
        assert_eq!(p.accent, 0xe09060);
        assert_eq!(p.graph_row_height, 40.0);
        assert_eq!(p.code_font_size, 15.0);
        assert_eq!(p.effective_lanes(), [0xe09060; 6]);
        // Restore default for subsequent tests.
        let _ = apply_native_palette_json(
            r#"{"isDark":true,"graphColorLanes":true,"graphRowHeight":32,"codeFontSize":13}"#,
        );
    }
}
