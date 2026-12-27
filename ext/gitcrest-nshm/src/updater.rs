use std::{
    path::{Path, PathBuf},
    sync::RwLock,
    time::Duration,
};

use base64::Engine as _;
use nsh_core::prelude::JsObject;
use ring::signature::{ED25519, UnparsedPublicKey};
use semver::Version;
use serde_json::Value;

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_GITHUB_REPO: &str = "liulewis67-ops/GitCrest";
const LINUX_SIGNATURE_VERSION: u64 = 1;
/// Standard ASN.1 DER SubjectPublicKeyInfo header for a 32-byte Ed25519 public key.
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct UpdateStatusDto {
    pub state: String,
    pub current_version: String,
    pub latest_version: String,
    pub release_url: String,
    pub platform: String,
    pub signature_verified: bool,
    pub message: String,
}

impl UpdateStatusDto {
    pub fn idle() -> Self {
        Self {
            state: "idle".to_owned(),
            current_version: CURRENT_VERSION.to_owned(),
            latest_version: CURRENT_VERSION.to_owned(),
            release_url: format!("https://github.com/{DEFAULT_GITHUB_REPO}/releases"),
            platform: current_platform_name().to_owned(),
            signature_verified: false,
            message: String::new(),
        }
    }
}

static LAST_STATUS: RwLock<Option<UpdateStatusDto>> = RwLock::new(None);

pub fn current_platform_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

pub fn get_cached_update_status() -> UpdateStatusDto {
    LAST_STATUS
        .read()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(UpdateStatusDto::idle)
}

fn store_status(status: &UpdateStatusDto) {
    if let Ok(mut guard) = LAST_STATUS.write() {
        *guard = Some(status.clone());
    }
}

/// Compare two version strings (optional leading `v`) using SemVer rules.
pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    let parse = |raw: &str| -> Option<Version> {
        Version::parse(raw.trim().trim_start_matches(['v', 'V'])).ok()
    };
    match (parse(current), parse(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

/// Canonicalize a Linux update manifest identically to `scripts/update-manifest-signature-policy.mjs`.
pub fn canonicalize_linux_update_manifest(manifest: &Value) -> Option<String> {
    let obj = manifest.as_object()?;
    if obj.get("gitcrestSignatureVersion").and_then(Value::as_u64) != Some(LINUX_SIGNATURE_VERSION)
    {
        return None;
    }
    let mut signed = serde_json::Map::new();
    for (key, value) in obj {
        if key != "gitcrestSignature" {
            signed.insert(key.clone(), value.clone());
        }
    }
    let canonical = canonicalize_json_value(&Value::Object(signed))?;
    Some(format!(
        "gitcrest-linux-update-manifest-v{LINUX_SIGNATURE_VERSION}\n{canonical}"
    ))
}

fn canonicalize_json_value(value: &Value) -> Option<String> {
    match value {
        Value::Null => Some("null".to_owned()),
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_owned()),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else if let Some(f) = n.as_f64() {
                if f.is_finite() {
                    serde_json::to_string(n).ok()
                } else {
                    None
                }
            } else {
                None
            }
        }
        Value::String(s) => serde_json::to_string(s).ok(),
        Value::Array(items) => {
            let mut encoded = Vec::with_capacity(items.len());
            for item in items {
                encoded.push(canonicalize_json_value(item)?);
            }
            Some(format!("[{}]", encoded.join(",")))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut pairs = Vec::with_capacity(keys.len());
            for key in keys {
                let k = serde_json::to_string(key).ok()?;
                let v = canonicalize_json_value(&map[key])?;
                pairs.push(format!("{k}:{v}"));
            }
            Some(format!("{{{}}}", pairs.join(",")))
        }
    }
}

fn decode_canonical_base64(input: &str) -> Option<Vec<u8>> {
    let trimmed = input.trim();
    if trimmed.is_empty()
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return None;
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .ok()?;
    if base64::engine::general_purpose::STANDARD.encode(&decoded) != trimmed {
        return None;
    }
    Some(decoded)
}

/// Verify an Ed25519 signature over a canonical Linux update manifest JSON/YAML object.
pub fn verify_linux_update_manifest_signature(manifest: &Value, public_key_spki_b64: &str) -> bool {
    let Some(sig_b64) = manifest.get("gitcrestSignature").and_then(Value::as_str) else {
        return false;
    };
    let Some(payload) = canonicalize_linux_update_manifest(manifest) else {
        return false;
    };
    let Some(sig_bytes) = decode_canonical_base64(sig_b64) else {
        return false;
    };
    if sig_bytes.len() != 64 {
        return false;
    }
    let Some(spki_der) = decode_canonical_base64(public_key_spki_b64) else {
        return false;
    };
    if spki_der.len() != ED25519_SPKI_PREFIX.len() + 32
        || spki_der[..ED25519_SPKI_PREFIX.len()] != ED25519_SPKI_PREFIX
    {
        return false;
    }
    let raw_key = &spki_der[ED25519_SPKI_PREFIX.len()..];
    UnparsedPublicKey::new(&ED25519, raw_key)
        .verify(payload.as_bytes(), &sig_bytes)
        .is_ok()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinuxManifestVerifyOutcome {
    Verified,
    UnsupportedVersion(u64),
    Invalid,
}

/// Verify an Ed25519 signature over a canonical Linux update manifest JSON/YAML object
/// against one or more trusted SPKI base64 public keys (supporting key rotation).
pub fn verify_linux_update_manifest_with_keys(
    manifest: &Value,
    public_keys: &[String],
) -> LinuxManifestVerifyOutcome {
    let Some(obj) = manifest.as_object() else {
        return LinuxManifestVerifyOutcome::Invalid;
    };
    let Some(version) = obj.get("gitcrestSignatureVersion").and_then(Value::as_u64) else {
        return LinuxManifestVerifyOutcome::Invalid;
    };
    if version != LINUX_SIGNATURE_VERSION {
        return LinuxManifestVerifyOutcome::UnsupportedVersion(version);
    }
    for raw_entry in public_keys {
        let key_b64 = raw_entry
            .split_once(':')
            .map(|(_, k)| k.trim())
            .unwrap_or_else(|| raw_entry.trim());
        if verify_linux_update_manifest_signature(manifest, key_b64) {
            return LinuxManifestVerifyOutcome::Verified;
        }
    }
    LinuxManifestVerifyOutcome::Invalid
}

/// Parse a flat/nested YAML release manifest (e.g. `latest-linux.yml`) or JSON into `serde_json::Value`.
pub fn parse_linux_update_manifest(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('{') {
        return serde_json::from_str(trimmed).ok();
    }

    fn parse_scalar(raw_val: &str) -> Value {
        let s = raw_val.trim();
        if s.is_empty() || s == "null" || s == "~" {
            return Value::Null;
        }
        if s == "true" {
            return Value::Bool(true);
        }
        if s == "false" {
            return Value::Bool(false);
        }
        if s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2 {
            return Value::String(s[1..s.len() - 1].replace("''", "'"));
        }
        if s.starts_with('"') && s.ends_with('"') && s.len() >= 2 {
            if let Ok(unquoted) = serde_json::from_str::<String>(s) {
                return Value::String(unquoted);
            }
            return Value::String(s[1..s.len() - 1].to_owned());
        }
        if let Ok(i) = s.parse::<i64>() {
            return Value::Number(i.into());
        }
        if let Ok(u) = s.parse::<u64>() {
            return Value::Number(u.into());
        }
        Value::String(s.to_owned())
    }

    let mut root = serde_json::Map::new();
    let mut current_list_key: Option<String> = None;
    let mut current_list: Vec<Value> = Vec::new();
    let mut current_item: Option<serde_json::Map<String, Value>> = None;

    let flush_list = |root: &mut serde_json::Map<String, Value>,
                      list_key: &mut Option<String>,
                      list: &mut Vec<Value>,
                      item: &mut Option<serde_json::Map<String, Value>>| {
        if let Some(map) = item.take() {
            list.push(Value::Object(map));
        }
        if let Some(key) = list_key.take() {
            root.insert(key, Value::Array(std::mem::take(list)));
        }
    };

    for raw_line in raw.lines() {
        let trimmed_line = raw_line.trim();
        if trimmed_line.is_empty() || trimmed_line.starts_with('#') {
            continue;
        }
        let indent = raw_line.bytes().take_while(|b| *b == b' ').count();
        if indent == 0 {
            flush_list(
                &mut root,
                &mut current_list_key,
                &mut current_list,
                &mut current_item,
            );
            let (key, val) = trimmed_line.split_once(':')?;
            let key = key.trim().to_owned();
            let val_trimmed = val.trim();
            if val_trimmed.is_empty() {
                current_list_key = Some(key);
            } else {
                root.insert(key, parse_scalar(val_trimmed));
            }
        } else if current_list_key.is_some() {
            if let Some(rest) = trimmed_line.strip_prefix("- ") {
                if let Some(map) = current_item.take() {
                    current_list.push(Value::Object(map));
                }
                if let Some((k, v)) = rest.split_once(':') {
                    let mut map = serde_json::Map::new();
                    map.insert(k.trim().to_owned(), parse_scalar(v));
                    current_item = Some(map);
                } else {
                    current_list.push(parse_scalar(rest));
                }
            } else if let Some((k, v)) = trimmed_line.split_once(':') {
                let map = current_item.get_or_insert_with(serde_json::Map::new);
                map.insert(k.trim().to_owned(), parse_scalar(v));
            }
        }
    }
    flush_list(
        &mut root,
        &mut current_list_key,
        &mut current_list,
        &mut current_item,
    );
    Some(Value::Object(root))
}

/// Locate packaged Linux Ed25519 public key(s), checking `GITCREST_RESOURCES_DIR` first.
pub fn read_embedded_linux_public_keys() -> Vec<String> {
    if let Ok(res_dir) = std::env::var("GITCREST_RESOURCES_DIR")
        && !res_dir.trim().is_empty()
    {
        let keys = read_embedded_linux_public_keys_from_dir(Path::new(res_dir.trim()));
        if !keys.is_empty() {
            return keys;
        }
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        return read_embedded_linux_public_keys_from_dir(dir);
    }
    Vec::new()
}

pub fn read_embedded_linux_public_keys_from_dir(dir: &Path) -> Vec<String> {
    let candidates: [PathBuf; 2] = [
        dir.join("resources").join("gitcrest-update-public-key"),
        dir.join("gitcrest-update-public-key"),
    ];
    for candidate in candidates {
        if let Ok(content) = std::fs::read_to_string(&candidate) {
            let keys: Vec<String> = content
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty() && !line.starts_with('#'))
                .map(str::to_owned)
                .collect();
            if !keys.is_empty() {
                return keys;
            }
        }
    }
    Vec::new()
}

/// Locate the primary packaged Linux Ed25519 public key, if bundled.
pub fn read_embedded_linux_public_key() -> Option<String> {
    read_embedded_linux_public_keys().into_iter().next()
}

pub fn read_embedded_linux_public_key_from_dir(dir: &Path) -> Option<String> {
    read_embedded_linux_public_keys_from_dir(dir)
        .into_iter()
        .next()
}

pub fn is_valid_github_repo(repo: &str) -> bool {
    let Some((owner, name)) = repo.split_once('/') else {
        return false;
    };
    if owner.is_empty() || name.is_empty() || name.contains('/') {
        return false;
    }
    let valid_part = |s: &str| {
        s != "."
            && s != ".."
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    valid_part(owner) && valid_part(name)
}

pub fn is_https_url(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.starts_with("https://") && !trimmed.chars().any(char::is_whitespace)
}

pub fn manifest_version_matches_tag(manifest: &Value, tag: &str) -> bool {
    let expected = tag.trim().trim_start_matches(['v', 'V']);
    if expected.is_empty() {
        return false;
    }
    manifest
        .get("version")
        .and_then(Value::as_str)
        .map(|v| v.trim().trim_start_matches(['v', 'V']) == expected)
        .unwrap_or(false)
}

/// Query GitHub Releases for a newer GitCrest release.
pub async fn check_for_updates(repository_override: Option<&str>) -> UpdateStatusDto {
    let repo = repository_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            std::env::var("GITCREST_UPDATE_REPOSITORY")
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| DEFAULT_GITHUB_REPO.to_owned());

    if !is_valid_github_repo(&repo) {
        let status = UpdateStatusDto {
            state: "error".to_owned(),
            message: format!("Invalid update repository identifier: '{repo}'"),
            ..UpdateStatusDto::idle()
        };
        store_status(&status);
        return status;
    }

    let api_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(format!("GitCrest/{CURRENT_VERSION}"))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            let status = UpdateStatusDto {
                state: "error".to_owned(),
                message: format!("Could not initialize update client: {err}"),
                ..UpdateStatusDto::idle()
            };
            store_status(&status);
            return status;
        }
    };

    let response = match client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            let status = UpdateStatusDto {
                state: "error".to_owned(),
                message: format!("Update check failed: {err}"),
                ..UpdateStatusDto::idle()
            };
            store_status(&status);
            return status;
        }
    };

    if !response.status().is_success() {
        let code = response.status();
        let status = UpdateStatusDto {
            state: if code.as_u16() == 404 {
                "upToDate".to_owned()
            } else {
                "error".to_owned()
            },
            message: if code.as_u16() == 404 {
                "No published releases found yet.".to_owned()
            } else {
                format!("Update server returned HTTP {code}")
            },
            ..UpdateStatusDto::idle()
        };
        store_status(&status);
        return status;
    }

    let payload: Value = match response.json().await {
        Ok(v) => v,
        Err(err) => {
            let status = UpdateStatusDto {
                state: "error".to_owned(),
                message: format!("Invalid release metadata: {err}"),
                ..UpdateStatusDto::idle()
            };
            store_status(&status);
            return status;
        }
    };

    let tag = payload
        .get("tag_name")
        .and_then(Value::as_str)
        .unwrap_or(CURRENT_VERSION)
        .trim_start_matches(['v', 'V'])
        .to_owned();
    let fallback_release_url = format!("https://github.com/{repo}/releases");
    let html_url = payload
        .get("html_url")
        .and_then(Value::as_str)
        .filter(|u| is_https_url(u))
        .unwrap_or(&fallback_release_url)
        .to_owned();

    let available = is_newer_version(CURRENT_VERSION, &tag);
    let mut signature_verified = false;
    let mut state = if available {
        "available".to_owned()
    } else {
        "upToDate".to_owned()
    };
    let mut message = if available {
        format!("GitCrest v{tag} is available for download.")
    } else {
        format!("GitCrest v{CURRENT_VERSION} is up to date.")
    };

    // On Linux, download and cryptographically verify `latest-linux.yml` before reporting
    // `signature_verified = true` (never trust merely because a local public key file exists).
    if cfg!(target_os = "linux") {
        let linux_keys = read_embedded_linux_public_keys();
        let manifest_url = payload
            .get("assets")
            .and_then(Value::as_array)
            .and_then(|assets| {
                assets.iter().find_map(|asset| {
                    let name = asset.get("name").and_then(Value::as_str)?;
                    if name == "latest-linux.yml" || name == "latest-linux.json" {
                        asset
                            .get("browser_download_url")
                            .and_then(Value::as_str)
                            .filter(|u| is_https_url(u))
                            .map(str::to_owned)
                    } else {
                        None
                    }
                })
            });

        if !linux_keys.is_empty() {
            match manifest_url {
                Some(url) => match client.get(&url).send().await {
                    Ok(resp) if resp.status().is_success() => match resp.text().await {
                        Ok(raw) => match parse_linux_update_manifest(&raw) {
                            Some(manifest_val) => {
                                match verify_linux_update_manifest_with_keys(
                                    &manifest_val,
                                    &linux_keys,
                                ) {
                                    LinuxManifestVerifyOutcome::Verified => {
                                        if manifest_version_matches_tag(&manifest_val, &tag) {
                                            signature_verified = true;
                                        } else {
                                            signature_verified = false;
                                            if available {
                                                state = "error".to_owned();
                                                message = format!(
                                                    "Rejected GitCrest v{tag}: signed latest-linux.yml version does not match release tag."
                                                );
                                            }
                                        }
                                    }
                                    LinuxManifestVerifyOutcome::UnsupportedVersion(v) => {
                                        signature_verified = false;
                                        if available {
                                            message = format!(
                                                "GitCrest v{tag} uses newer signature format v{v}; please download it manually from GitHub Releases."
                                            );
                                        }
                                    }
                                    LinuxManifestVerifyOutcome::Invalid => {
                                        signature_verified = false;
                                        if available {
                                            state = "error".to_owned();
                                            message = format!(
                                                "Rejected GitCrest v{tag}: Linux update manifest Ed25519 signature verification failed."
                                            );
                                        }
                                    }
                                }
                            }
                            None if available => {
                                state = "error".to_owned();
                                message = format!(
                                    "Rejected GitCrest v{tag}: could not parse latest-linux.yml manifest."
                                );
                            }
                            None => {}
                        },
                        Err(err) if available => {
                            state = "error".to_owned();
                            message = format!("Failed to read Linux update manifest: {err}");
                        }
                        Err(_) => {}
                    },
                    Ok(resp) if available => {
                        state = "error".to_owned();
                        message = format!(
                            "Failed to download Linux update manifest (HTTP {}).",
                            resp.status()
                        );
                    }
                    Err(err) if available => {
                        state = "error".to_owned();
                        message = format!("Failed to fetch Linux update manifest: {err}");
                    }
                    _ => {}
                },
                None if available => {
                    state = "error".to_owned();
                    message = format!(
                        "Rejected GitCrest v{tag}: release is missing signed latest-linux.yml manifest."
                    );
                }
                None => {}
            }
        }
    }

    let status = UpdateStatusDto {
        state,
        current_version: CURRENT_VERSION.to_owned(),
        latest_version: tag.clone(),
        release_url: html_url,
        platform: current_platform_name().to_owned(),
        signature_verified,
        message,
    };
    store_status(&status);
    status
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use serde_json::json;

    fn spki_b64_from_raw(raw_public: &[u8]) -> String {
        let mut der = Vec::with_capacity(ED25519_SPKI_PREFIX.len() + raw_public.len());
        der.extend_from_slice(&ED25519_SPKI_PREFIX);
        der.extend_from_slice(raw_public);
        base64::engine::general_purpose::STANDARD.encode(der)
    }

    #[test]
    fn semver_comparison_handles_v_prefix_and_ordering() {
        assert!(is_newer_version("0.1.13", "0.2.0"));
        assert!(is_newer_version("0.2.0", "v0.2.1"));
        assert!(!is_newer_version("0.2.0", "v0.2.0"));
        assert!(!is_newer_version("0.2.0", "0.1.13"));
        assert!(!is_newer_version("0.2.0", "not-a-version"));
    }

    #[test]
    fn canonicalize_and_verify_ed25519_linux_update_manifest() {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).expect("generate ed25519 keypair");
        let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("parse keypair");
        let pub_b64 = spki_b64_from_raw(pair.public_key().as_ref());

        let unsigned = json!({
            "version": "0.2.0",
            "files": [{ "url": "GitCrest-0.2.0.AppImage", "sha512": "a".repeat(128), "size": 1234 }],
            "releaseDate": "2026-12-21T00:00:00.000Z",
            "gitcrestSignatureVersion": 1
        });
        let canonical = canonicalize_linux_update_manifest(&unsigned).expect("canonical payload");
        assert!(canonical.starts_with("gitcrest-linux-update-manifest-v1\n{"));
        let sig_b64 =
            base64::engine::general_purpose::STANDARD.encode(pair.sign(canonical.as_bytes()));

        let mut signed = unsigned.clone();
        signed["gitcrestSignature"] = Value::String(sig_b64.clone());
        assert!(verify_linux_update_manifest_signature(&signed, &pub_b64));

        // Key order independence
        let reordered = json!({
            "gitcrestSignature": sig_b64,
            "releaseDate": "2026-12-21T00:00:00.000Z",
            "gitcrestSignatureVersion": 1,
            "version": "0.2.0",
            "files": [{ "size": 1234, "sha512": "a".repeat(128), "url": "GitCrest-0.2.0.AppImage" }]
        });
        assert!(verify_linux_update_manifest_signature(&reordered, &pub_b64));

        // Tamper detection
        let mut tampered = signed.clone();
        tampered["version"] = Value::String("0.2.1".to_owned());
        assert!(!verify_linux_update_manifest_signature(&tampered, &pub_b64));
        assert!(!verify_linux_update_manifest_signature(
            &signed,
            "not-valid-b64"
        ));

        // YAML parsing + multi-key rotation + forward version handling
        let yaml_manifest = format!(
            "version: 0.2.0\nfiles:\n  - url: GitCrest-0.2.0.AppImage\n    sha512: {}\n    size: 1234\nreleaseDate: '2026-12-21T00:00:00.000Z'\ngitcrestSignatureVersion: 1\ngitcrestSignature: {sig_b64}\n",
            "a".repeat(128)
        );
        let parsed_yaml = parse_linux_update_manifest(&yaml_manifest).expect("parse yaml");
        assert_eq!(
            verify_linux_update_manifest_with_keys(
                &parsed_yaml,
                &["legacy-key:invalid".to_owned(), format!("k1:{pub_b64}")]
            ),
            LinuxManifestVerifyOutcome::Verified
        );

        let mut future_manifest = signed.clone();
        future_manifest["gitcrestSignatureVersion"] = json!(2);
        assert_eq!(
            verify_linux_update_manifest_with_keys(&future_manifest, &[pub_b64]),
            LinuxManifestVerifyOutcome::UnsupportedVersion(2)
        );

        // Repository, URL, and manifest version-to-tag binding checks
        assert!(is_valid_github_repo("liulewis67-ops/GitCrest"));
        assert!(!is_valid_github_repo("owner/repo/extra"));
        assert!(!is_valid_github_repo("../evil"));
        assert!(is_https_url(
            "https://github.com/liulewis67-ops/GitCrest/releases"
        ));
        assert!(!is_https_url("http://insecure.example/latest-linux.yml"));
        assert!(manifest_version_matches_tag(&signed, "0.2.0"));
        assert!(manifest_version_matches_tag(&signed, "v0.2.0"));
        assert!(!manifest_version_matches_tag(&signed, "0.2.1"));
    }
}
