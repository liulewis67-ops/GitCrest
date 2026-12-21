use std::{
    path::{Path, PathBuf},
    sync::RwLock,
    time::Duration,
};

use base64::Engine as _;
use nsh_core::prelude::JsObject;
use ring::signature::{UnparsedPublicKey, ED25519};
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

/// Locate the packaged Linux Ed25519 public key beside the current executable, if bundled.
pub fn read_embedded_linux_public_key() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    read_embedded_linux_public_key_from_dir(dir)
}

pub fn read_embedded_linux_public_key_from_dir(dir: &Path) -> Option<String> {
    let candidates: [PathBuf; 2] = [
        dir.join("resources").join("gitcrest-update-public-key"),
        dir.join("gitcrest-update-public-key"),
    ];
    for candidate in candidates {
        if let Ok(content) = std::fs::read_to_string(&candidate) {
            let trimmed = content.trim().to_owned();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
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
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_else(|| DEFAULT_GITHUB_REPO.to_owned());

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
    let html_url = payload
        .get("html_url")
        .and_then(Value::as_str)
        .unwrap_or("https://github.com/liulewis67-ops/GitCrest/releases")
        .to_owned();

    let available = is_newer_version(CURRENT_VERSION, &tag);
    let linux_key = read_embedded_linux_public_key();
    let status = UpdateStatusDto {
        state: if available {
            "available".to_owned()
        } else {
            "upToDate".to_owned()
        },
        current_version: CURRENT_VERSION.to_owned(),
        latest_version: tag.clone(),
        release_url: html_url,
        platform: current_platform_name().to_owned(),
        signature_verified: cfg!(target_os = "linux") && linux_key.is_some(),
        message: if available {
            format!("GitCrest v{tag} is available for download.")
        } else {
            format!("GitCrest v{CURRENT_VERSION} is up to date.")
        },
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
        assert!(!verify_linux_update_manifest_signature(&signed, "not-valid-b64"));
    }
}
