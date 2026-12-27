use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use serde_json::{Map, Value, json};

static FILE_WRITE_LOCK: Mutex<()> = Mutex::new(());
static TMP_SEQ: AtomicU64 = AtomicU64::new(1);
static MIGRATION_CHECKED: AtomicBool = AtomicBool::new(false);

/// Atomically persist `bytes` to `path` across Windows (`MoveFileExW` with `REPLACE_EXISTING | WRITE_THROUGH`)
/// and Unix (`fs::rename` after `sync_all`). Never truncates the destination in place.
pub fn write_file_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let _guard = FILE_WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dir: {e}"))?;
    }
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config.json");
    let tmp_path = path.with_file_name(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to write temporary file: {err}"));
    }

    if let Err(err) = atomic_replace(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

fn atomic_replace(src: &Path, dst: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MoveFileExW(
                lp_existing_file_name: *const u16,
                lp_new_file_name: *const u16,
                dw_flags: u32,
            ) -> i32;
        }
        const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
        const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
        let to_wide = |p: &Path| -> Vec<u16> {
            p.as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        };
        let wide_src = to_wide(src);
        let wide_dst = to_wide(dst);
        let ok = unsafe {
            MoveFileExW(
                wide_src.as_ptr(),
                wide_dst.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok != 0 {
            return Ok(());
        }
        return Err(format!(
            "Failed to atomically replace {}: {}",
            dst.display(),
            std::io::Error::last_os_error()
        ));
    }
    #[cfg(not(windows))]
    {
        fs::rename(src, dst)
            .map_err(|e| format!("Failed to atomically rename to {}: {e}", dst.display()))
    }
}

fn preferences_file_path() -> PathBuf {
    if let Some(dir) = crate::theme::current_data_dir() {
        return dir.join("preferences.json");
    }
    PathBuf::from("preferences.json")
}

/// Run the one-time read-only Electron `v0.1.13` preference migration if `preferences.json`
/// does not exist yet in the configured data directory.
pub fn ensure_electron_migration() {
    let Some(dir) = crate::theme::current_data_dir() else {
        return;
    };
    if MIGRATION_CHECKED.swap(true, Ordering::AcqRel) {
        return;
    }
    let _ = migrate_from_electron_v0_1_13(&dir);
}

/// Read persisted `preferences.json` (triggering one-time Electron v0.1.13 migration if needed).
pub fn read_preferences_json() -> String {
    ensure_electron_migration();
    let path = preferences_file_path();
    fs::read_to_string(path).unwrap_or_default()
}

/// Atomically persist `preferences.json` beside `gitcrest.sqlite`.
pub fn write_preferences_json(json_str: &str) -> Result<bool, String> {
    let parsed: Value = serde_json::from_str(json_str)
        .map_err(|e| format!("Invalid preferences JSON payload: {e}"))?;
    if !parsed.is_object() {
        return Err("Preferences JSON must be an object".to_owned());
    }
    let path = preferences_file_path();
    write_file_atomic(&path, json_str.as_bytes())?;
    Ok(true)
}

/// One-time, strictly read-only migration of Electron `v0.1.13` settings into NSH `v0.2.0`:
/// 1. `<userData>/external-tools.json` -> `externalEditor` / `externalTerminal`
/// 2. `<userData>/Local Storage/leveldb/*.{ldb,log}` -> `gitcrest-appearance-v1` (seeds `appearance.json`),
///    `gitcrest-locale`, `gitcrest-shortcuts-v1`, `gitcrest-diff-view-v1`, `gitcrest-panels-v1`,
///    and workspace layout widths into `preferences.json`.
/// Never locks, writes, or modifies any Electron/Chromium file.
pub fn migrate_from_electron_v0_1_13(data_dir: &Path) -> bool {
    let prefs_path = data_dir.join("preferences.json");
    if prefs_path.exists() {
        return false;
    }

    let mut migrated_prefs = Map::new();
    let mut found_any = false;

    // 1. Import `<userData>/external-tools.json` if present.
    let ext_tools_path = data_dir.join("external-tools.json");
    if let Ok(raw) = fs::read_to_string(&ext_tools_path)
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
        && let Some(obj) = val.as_object()
    {
        if let Some(editor) = obj
            .get("editor")
            .or_else(|| obj.get("externalEditor"))
            .and_then(|v| {
                v.as_str()
                    .or_else(|| v.get("command").and_then(Value::as_str))
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            migrated_prefs.insert("externalEditor".to_owned(), json!(editor));
            found_any = true;
        }
        if let Some(term) = obj
            .get("terminal")
            .or_else(|| obj.get("externalTerminal"))
            .and_then(|v| {
                v.as_str()
                    .or_else(|| v.get("command").and_then(Value::as_str))
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            migrated_prefs.insert("externalTerminal".to_owned(), json!(term));
            found_any = true;
        }
    }

    // 2. Best-effort read-only scan of Chromium LevelDB `Local Storage/leveldb`.
    let leveldb_dir = data_dir.join("Local Storage").join("leveldb");
    let kv = read_chromium_local_storage_keys(&leveldb_dir);

    if let Some(locale) = kv.get("gitcrest-locale")
        && (locale == "en" || locale == "zh")
    {
        migrated_prefs.insert("locale".to_owned(), json!(locale));
        found_any = true;
    }

    if let Some(shortcuts_raw) = kv.get("gitcrest-shortcuts-v1")
        && let Ok(val) = serde_json::from_str::<Value>(shortcuts_raw)
        && val.is_object()
    {
        migrated_prefs.insert("shortcuts".to_owned(), val);
        found_any = true;
    }

    if let Some(diff_raw) = kv.get("gitcrest-diff-view-v1")
        && let Ok(Value::Object(diff_obj)) = serde_json::from_str::<Value>(diff_raw)
    {
        if let Some(layout) = diff_obj.get("layout").and_then(Value::as_str)
            && (layout == "split" || layout == "unified")
        {
            migrated_prefs.insert("diffLayout".to_owned(), json!(layout));
            found_any = true;
        }
        if let Some(full) = diff_obj
            .get("fullFileMode")
            .or_else(|| diff_obj.get("fullFile"))
            .and_then(Value::as_bool)
        {
            migrated_prefs.insert("fullFileDiffMode".to_owned(), json!(full));
            found_any = true;
        }
        if let Some(ws) = diff_obj.get("ignoreWhitespace").and_then(Value::as_bool) {
            migrated_prefs.insert("ignoreWhitespace".to_owned(), json!(ws));
            found_any = true;
        }
        if let Some(col) = diff_obj.get("collapseUnchanged").and_then(Value::as_bool) {
            migrated_prefs.insert("collapseUnchanged".to_owned(), json!(col));
            found_any = true;
        }
    }

    if let Some(panels_raw) = kv.get("gitcrest-panels-v1")
        && let Ok(Value::Object(panels)) = serde_json::from_str::<Value>(panels_raw)
    {
        if let Some(v) = panels.get("sidebarVisible").and_then(Value::as_bool) {
            migrated_prefs.insert("sidebarVisible".to_owned(), json!(v));
            found_any = true;
        }
        if let Some(v) = panels
            .get("detailsVisible")
            .or_else(|| panels.get("inspectorVisible"))
            .and_then(Value::as_bool)
        {
            migrated_prefs.insert("inspectorVisible".to_owned(), json!(v));
            found_any = true;
        }
    }

    for (ls_key, pref_key) in [
        ("gitcrest-sidebar-width", "leftRailWidth"),
        ("gitcrest-details-width", "inspectorWidth"),
        ("gitcrest-history-graph-height", "historyDiffHeight"),
    ] {
        if let Some(raw_num) = kv.get(ls_key)
            && let Ok(num) = raw_num.trim().parse::<f64>()
            && num.is_finite()
            && num > 100.0
            && num < 2000.0
        {
            migrated_prefs.insert(pref_key.to_owned(), json!(num.round()));
            found_any = true;
        }
    }

    // Seed `appearance.json` from `gitcrest-appearance-v1` if it doesn't already exist.
    let appearance_path = data_dir.join("appearance.json");
    if !appearance_path.exists()
        && let Some(app_raw) = kv.get("gitcrest-appearance-v1")
        && let Ok(mut app_val) = serde_json::from_str::<Value>(app_raw)
        && let Some(obj) = app_val.as_object_mut()
    {
        obj.insert("schemaVersion".to_owned(), json!(1));
        if let Ok(serialized) = serde_json::to_string_pretty(&app_val) {
            let _ = write_file_atomic(&appearance_path, serialized.as_bytes());
            found_any = true;
        }
    }

    if !found_any {
        return false;
    }

    migrated_prefs.insert("schemaVersion".to_owned(), json!(1));
    migrated_prefs.insert("migratedFromElectron".to_owned(), json!(true));
    if let Ok(serialized) = serde_json::to_string_pretty(&Value::Object(migrated_prefs)) {
        return write_file_atomic(&prefs_path, serialized.as_bytes()).is_ok();
    }
    false
}

const TARGET_LS_KEYS: &[&str] = &[
    "gitcrest-appearance-v1",
    "gitcrest-locale",
    "gitcrest-shortcuts-v1",
    "gitcrest-diff-view-v1",
    "gitcrest-panels-v1",
    "gitcrest-sidebar-width",
    "gitcrest-details-width",
    "gitcrest-history-graph-height",
];

fn read_chromium_local_storage_keys(leveldb_dir: &Path) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(entries) = fs::read_dir(leveldb_dir) else {
        return out;
    };
    let mut ldb_files: Vec<PathBuf> = Vec::new();
    let mut log_files: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        match p.extension().and_then(|e| e.to_str()) {
            Some("ldb") | Some("sst") => ldb_files.push(p),
            Some("log") => log_files.push(p),
            _ => {}
        }
    }
    ldb_files.sort();
    log_files.sort();

    // Read older SSTables first, then WAL `.log` files so latest writes win.
    for path in ldb_files {
        if let Ok(bytes) = fs::read(&path) {
            extract_keys_from_sst(&bytes, &mut out);
        }
    }
    for path in log_files {
        if let Ok(bytes) = fs::read(&path) {
            extract_keys_from_raw_buffer(&bytes, &mut out);
        }
    }
    out
}

/// Read LevelDB SSTable data blocks (decompressed via pure-Rust Snappy when block type == 1)
/// and scan for Chromium LocalStorage key/value pairs.
fn extract_keys_from_sst(bytes: &[u8], out: &mut HashMap<String, String>) {
    // Also scan raw bytes in case blocks are uncompressed.
    extract_keys_from_raw_buffer(bytes, out);
    // LevelDB SSTable footer is 48 bytes with magic `0xdb4775248b80fb57` at bytes [40..48].
    if bytes.len() < 48 {
        return;
    }
    let magic = &bytes[bytes.len() - 8..];
    if magic != [0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb] {
        return;
    }
    // Parse index block handle from footer (skip metaindex handle first).
    let footer = &bytes[bytes.len() - 48..bytes.len() - 8];
    let Some((_, rest)) = decode_varint(footer) else {
        return;
    };
    let Some((_, rest)) = decode_varint(rest) else {
        return;
    };
    let Some((index_offset, rest)) = decode_varint(rest) else {
        return;
    };
    let Some((index_size, _)) = decode_varint(rest) else {
        return;
    };
    let Some(index_block) = read_sst_block(bytes, index_offset as usize, index_size as usize)
    else {
        return;
    };

    // Walk index block entries to locate every data block handle.
    let handles = parse_leveldb_block_values(&index_block);
    for handle_bytes in handles {
        let Some((blk_off, rest)) = decode_varint(&handle_bytes) else {
            continue;
        };
        let Some((blk_size, _)) = decode_varint(rest) else {
            continue;
        };
        if let Some(data_block) = read_sst_block(bytes, blk_off as usize, blk_size as usize) {
            extract_keys_from_raw_buffer(&data_block, out);
        }
    }
}

fn read_sst_block(file: &[u8], offset: usize, size: usize) -> Option<Vec<u8>> {
    let end = offset.checked_add(size)?;
    let trailer = end.checked_add(5)?;
    if trailer > file.len() {
        return None;
    }
    let raw = &file[offset..end];
    match file[end] {
        0 => Some(raw.to_vec()),
        1 => snappy_decompress(raw),
        _ => None,
    }
}

fn parse_leveldb_block_values(block: &[u8]) -> Vec<Vec<u8>> {
    if block.len() < 4 {
        return Vec::new();
    }
    let num_restarts =
        u32::from_le_bytes(block[block.len() - 4..].try_into().unwrap_or([0; 4])) as usize;
    let limit = block.len().saturating_sub(4 + num_restarts * 4);
    let mut pos = 0usize;
    let mut values = Vec::new();
    while pos < limit {
        let Some((_, r1)) = decode_varint(&block[pos..limit]) else {
            break;
        };
        let Some((non_shared, r2)) = decode_varint(r1) else {
            break;
        };
        let Some((val_len, r3)) = decode_varint(r2) else {
            break;
        };
        let Ok(non_shared) = usize::try_from(non_shared) else {
            break;
        };
        let Ok(val_len) = usize::try_from(val_len) else {
            break;
        };
        let Some(need) = non_shared.checked_add(val_len) else {
            break;
        };
        if r3.len() < need {
            break;
        }
        let val = r3[non_shared..need].to_vec();
        values.push(val);
        let consumed = (block[pos..limit].len() - r3.len()) + need;
        pos += consumed;
    }
    values
}

/// Scan a decompressed LevelDB block or `.log` buffer for Chromium `Local Storage` entries:
/// `_<origin>\0\x01<ascii-key>` followed by varint-prefixed or length-prefixed `\x01<utf8>` or `\x00<utf16le>` value.
fn extract_keys_from_raw_buffer(buf: &[u8], out: &mut HashMap<String, String>) {
    for &key in TARGET_LS_KEYS {
        let needle = key.as_bytes();
        let mut search_from = 0usize;
        while search_from + needle.len() < buf.len() {
            let Some(rel) = find_subslice(&buf[search_from..], needle) else {
                break;
            };
            let key_start = search_from + rel;
            let after_key = key_start + needle.len();
            search_from = after_key;

            // Verify Chromium LocalStorage key prefix (`\x00\x01` immediately before key).
            if key_start < 2 || buf[key_start - 2] != 0x00 || buf[key_start - 1] != 0x01 {
                continue;
            }
            // In LevelDB `.log` WriteBatch: after key bytes comes varint value_len + value bytes.
            // In LevelDB data block: after key comes 8-byte internal sequence/type trailer, or directly value in uncompressed scans.
            for skip in [0usize, 8usize] {
                let pos = after_key + skip;
                if pos >= buf.len() {
                    continue;
                }
                if let Some((vlen, rest)) = decode_varint(&buf[pos..]) {
                    let vlen = vlen as usize;
                    if vlen >= 2 && vlen <= 512 * 1024 && rest.len() >= vlen {
                        if let Some(decoded) = decode_chromium_ls_value(&rest[..vlen])
                            && is_plausible_value_for_key(key, &decoded)
                        {
                            out.insert(key.to_owned(), decoded);
                            break;
                        }
                    }
                }
                // Fallback for LevelDB data blocks where `value_len` precedes the key:
                // inspect direct `\x01` UTF-8 marker immediately after 8-byte trailer.
                if skip == 8 && buf[pos] == 0x01 {
                    if let Some(decoded) = extract_delimited_utf8_for_key(key, &buf[pos + 1..]) {
                        out.insert(key.to_owned(), decoded);
                        break;
                    }
                }
            }
        }
    }
}

fn decode_chromium_ls_value(raw: &[u8]) -> Option<String> {
    let (&tag, payload) = raw.split_first()?;
    match tag {
        0x01 => std::str::from_utf8(payload).ok().map(str::to_owned),
        0x00 if payload.len().is_multiple_of(2) => {
            let units: Vec<u16> = payload
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            String::from_utf16(&units).ok()
        }
        _ => None,
    }
}

fn extract_delimited_utf8_for_key(key: &str, slice: &[u8]) -> Option<String> {
    if key == "gitcrest-locale" {
        if slice.starts_with(b"en") {
            return Some("en".to_owned());
        }
        if slice.starts_with(b"zh") {
            return Some("zh".to_owned());
        }
        return None;
    }
    if key.ends_with("-width") || key.ends_with("-height") {
        let digits: Vec<u8> = slice
            .iter()
            .copied()
            .take(8)
            .take_while(|b| b.is_ascii_digit() || *b == b'.')
            .collect();
        let s = String::from_utf8(digits).ok()?;
        return is_plausible_value_for_key(key, &s).then_some(s);
    }
    // JSON object payload: match balanced `{ ... }` respecting string escapes.
    if slice.first() != Some(&b'{') {
        return None;
    }
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escape = false;
    let limit = slice.len().min(512 * 1024);
    for (idx, &b) in slice[..limit].iter().enumerate() {
        if in_str {
            if escape {
                escape = false;
            } else if b == b'\\' {
                escape = true;
            } else if b == b'"' {
                in_str = false;
            }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    let s = std::str::from_utf8(&slice[..=idx]).ok()?.to_owned();
                    return is_plausible_value_for_key(key, &s).then_some(s);
                }
            }
            _ => {}
        }
    }
    None
}

fn is_plausible_value_for_key(key: &str, val: &str) -> bool {
    match key {
        "gitcrest-locale" => val == "en" || val == "zh",
        "gitcrest-sidebar-width" | "gitcrest-details-width" | "gitcrest-history-graph-height" => {
            val.trim()
                .parse::<f64>()
                .is_ok_and(|n| n.is_finite() && n > 100.0 && n < 2000.0)
        }
        _ => serde_json::from_str::<Value>(val)
            .map(|v| v.is_object())
            .unwrap_or(false),
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn decode_varint(mut input: &[u8]) -> Option<(u64, &[u8])> {
    let mut result = 0u64;
    let mut shift = 0u32;
    while let Some((&byte, rest)) = input.split_first() {
        input = rest;
        result |= u64::from(byte & 0x7f) << shift;
        if (byte & 0x80) == 0 {
            return Some((result, input));
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
    None
}

/// Minimal pure-Rust Snappy block decompressor for reading Chromium LevelDB SSTables read-only.
fn snappy_decompress(input: &[u8]) -> Option<Vec<u8>> {
    let (uncompressed_len, mut src) = decode_varint(input)?;
    let target_len = usize::try_from(uncompressed_len).ok()?;
    if target_len > 16 * 1024 * 1024 {
        return None;
    }
    let mut out = Vec::with_capacity(target_len);
    while let Some((&tag, rest)) = src.split_first() {
        src = rest;
        match tag & 0x03 {
            0 => {
                // Literal
                let len_tag = (tag >> 2) as usize;
                let lit_len = if len_tag < 60 {
                    len_tag + 1
                } else {
                    let extra_bytes = len_tag - 59;
                    if src.len() < extra_bytes {
                        return None;
                    }
                    let mut n = 0usize;
                    for (i, &b) in src[..extra_bytes].iter().enumerate() {
                        n |= (b as usize) << (i * 8);
                    }
                    src = &src[extra_bytes..];
                    n.checked_add(1)?
                };
                if src.len() < lit_len || out.len().checked_add(lit_len)? > target_len {
                    return None;
                }
                out.extend_from_slice(&src[..lit_len]);
                src = &src[lit_len..];
            }
            1 => {
                // Copy with 1-byte offset
                if src.is_empty() {
                    return None;
                }
                let len = (((tag >> 2) & 0x07) as usize) + 4;
                let offset = (((tag as usize) & 0xe0) << 3) | (src[0] as usize);
                src = &src[1..];
                snappy_copy(&mut out, offset, len, target_len)?;
            }
            2 => {
                // Copy with 2-byte offset
                if src.len() < 2 {
                    return None;
                }
                let len = ((tag >> 2) as usize) + 1;
                let offset = u16::from_le_bytes([src[0], src[1]]) as usize;
                src = &src[2..];
                snappy_copy(&mut out, offset, len, target_len)?;
            }
            3 => {
                // Copy with 4-byte offset
                if src.len() < 4 {
                    return None;
                }
                let len = ((tag >> 2) as usize) + 1;
                let offset = u32::from_le_bytes([src[0], src[1], src[2], src[3]]) as usize;
                src = &src[4..];
                snappy_copy(&mut out, offset, len, target_len)?;
            }
            _ => unreachable!(),
        }
    }
    (out.len() == target_len).then_some(out)
}

fn snappy_copy(out: &mut Vec<u8>, offset: usize, len: usize, limit: usize) -> Option<()> {
    if offset == 0 || offset > out.len() || out.len().checked_add(len)? > limit {
        return None;
    }
    for _ in 0..len {
        let b = out[out.len() - offset];
        out.push(b);
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_existing_file_cleanly() {
        let dir =
            std::env::temp_dir().join(format!("gitcrest-atomic-write-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("preferences.json");
        write_file_atomic(&target, br#"{"schemaVersion":1,"locale":"en"}"#).unwrap();
        write_file_atomic(&target, br#"{"schemaVersion":1,"locale":"zh"}"#).unwrap();
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            r#"{"schemaVersion":1,"locale":"zh"}"#
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snappy_decompress_handles_literals_and_copies() {
        // Uncompressed length 10 ("abcdeabcde"): literal 5 bytes "abcde", then copy-1 len=5 offset=5.
        let compressed: Vec<u8> = vec![
            10,       // varint length = 10
            (4 << 2), // literal len=5
            b'a',
            b'b',
            b'c',
            b'd',
            b'e',
            (1 << 2) | 1, // copy-1 len=4+1=5, offset high=0
            5,            // offset low=5
        ];
        let out = snappy_decompress(&compressed).expect("decompress");
        assert_eq!(out, b"abcdeabcde");
    }

    #[test]
    fn migrates_electron_leveldb_log_and_external_tools_once() {
        let dir = std::env::temp_dir().join(format!(
            "gitcrest-electron-migrate-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let ldb = dir.join("Local Storage").join("leveldb");
        fs::create_dir_all(&ldb).unwrap();

        fs::write(
            dir.join("external-tools.json"),
            r#"{"editor":{"command":"cursor"},"terminal":"alacritty"}"#,
        )
        .unwrap();

        // Craft a realistic Chromium LevelDB `.log` chunk with UTF-8 (`0x01`) values.
        let mut wal = Vec::new();
        let push_entry = |buf: &mut Vec<u8>, key: &str, value: &str| {
            buf.extend_from_slice(b"_file://\x00\x01");
            buf.extend_from_slice(key.as_bytes());
            let vlen = 1 + value.len();
            // encode varint vlen
            let mut n = vlen;
            loop {
                let mut b = (n & 0x7f) as u8;
                n >>= 7;
                if n != 0 {
                    b |= 0x80;
                }
                buf.push(b);
                if n == 0 {
                    break;
                }
            }
            buf.push(0x01);
            buf.extend_from_slice(value.as_bytes());
        };
        push_entry(&mut wal, "gitcrest-locale", "en");
        push_entry(
            &mut wal,
            "gitcrest-appearance-v1",
            r#"{"version":1,"mode":"light","lightThemeId":"gitcrest-light","darkThemeId":"gitcrest-dark","customThemes":[]}"#,
        );
        push_entry(
            &mut wal,
            "gitcrest-diff-view-v1",
            r#"{"layout":"unified","fullFileMode":true,"ignoreWhitespace":true,"collapseUnchanged":false}"#,
        );
        push_entry(&mut wal, "gitcrest-sidebar-width", "312");
        fs::write(ldb.join("000003.log"), &wal).unwrap();

        assert!(migrate_from_electron_v0_1_13(&dir));
        // Second call is a strict no-op because preferences.json exists.
        assert!(!migrate_from_electron_v0_1_13(&dir));

        let prefs: Value =
            serde_json::from_str(&fs::read_to_string(dir.join("preferences.json")).unwrap())
                .unwrap();
        assert_eq!(prefs["schemaVersion"], 1);
        assert_eq!(prefs["locale"], "en");
        assert_eq!(prefs["externalEditor"], "cursor");
        assert_eq!(prefs["externalTerminal"], "alacritty");
        assert_eq!(prefs["diffLayout"], "unified");
        assert_eq!(prefs["fullFileDiffMode"], true);
        assert_eq!(prefs["leftRailWidth"], 312.0);

        let appearance: Value =
            serde_json::from_str(&fs::read_to_string(dir.join("appearance.json")).unwrap())
                .unwrap();
        assert_eq!(appearance["schemaVersion"], 1);
        assert_eq!(appearance["mode"], "light");

        let _ = fs::remove_dir_all(&dir);
    }
}
