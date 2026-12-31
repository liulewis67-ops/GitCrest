use std::{path::Path, time::Duration};

use reqwest::{Client, Response, StatusCode, redirect::Policy};
use ring::digest::{Context, SHA512};
use serde_json::Value;
use tokio::{io::AsyncWriteExt, sync::Mutex};

use super::{
    CURRENT_VERSION, DEFAULT_GITHUB_REPO, PUBLIC_KEY, STATUS, UpdateStatusDto,
    current_platform_name, decode_canonical_base64, get_cached_update_status, install,
    is_newer_version, is_valid_github_repo, parse_linux_update_manifest,
    verify_linux_update_manifest_signature,
};

const MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;
const METADATA_TIMEOUT: Duration = Duration::from_secs(15);

// Hold one permit from the beginning of each operation through its final status.
// No URL, file path, digest, or command is supplied by the UI.
static PENDING: Mutex<Option<Package>> = Mutex::const_new(None);

#[derive(Debug)]
struct Package {
    url: String,
    size: u32,
    digest: Vec<u8>,
}

fn client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .redirect(Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() < 5
                && url.scheme() == "https"
                && matches!(
                    url.host_str(),
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                            | "api.github.com"
                    )
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .user_agent(format!("GitCrest/{CURRENT_VERSION}"))
        .build()
        .map_err(network_error)
}

fn network_error(error: reqwest::Error) -> String {
    format!("Update request failed: {}", error.without_url())
}

async fn read_metadata(mut response: Response, limit: usize) -> Result<String, String> {
    if response.status() != StatusCode::OK {
        return Err(format!("Update server returned HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if bytes.len() + chunk.len() > limit {
            return Err("Update metadata is too large.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "Invalid update metadata encoding.".into())
}

fn artifact_names(platform: &str, arch: &str, version: &str) -> (&'static str, String) {
    match platform {
        "windows" => ("latest.yml", format!("GitCrest-Setup-{version}.exe")),
        "macos" => ("latest-mac.yml", format!("GitCrest-{version}-mac.zip")),
        _ => (
            "latest-linux.yml",
            format!("GitCrest-{version}-{arch}.AppImage"),
        ),
    }
}

fn verified_package(
    manifest: &Value,
    key: &str,
    version: &str,
    platform: &str,
    arch: &str,
    base_url: &str,
) -> Result<Package, String> {
    if !verify_linux_update_manifest_signature(manifest, key) {
        return Err("Update manifest signature verification failed.".into());
    }
    if manifest["version"] != version
        || manifest["gitcrestPlatform"] != platform
        || manifest["gitcrestUpdateFormat"] != 1
        || !(manifest["gitcrestArch"] == arch
            || (platform == "macos" && manifest["gitcrestArch"] == "universal"))
    {
        return Err("The signed update does not match this release, platform or CPU.".into());
    }
    let (_, name) = artifact_names(platform, arch, version);
    let file = manifest["files"]
        .as_array()
        .and_then(|files| files.iter().find(|f| f["url"] == name))
        .ok_or("Missing platform package in signed update manifest.")?;
    let size = file["size"]
        .as_u64()
        .filter(|n| (1..=MAX_PACKAGE_BYTES).contains(n))
        .ok_or("Invalid update package size.")?;
    let digest = file["sha512"]
        .as_str()
        .and_then(decode_canonical_base64)
        .filter(|v| v.len() == 64)
        .ok_or("Invalid update package digest.")?;
    Ok(Package {
        url: format!("{base_url}/{name}"),
        size: size as u32,
        digest,
    })
}

fn parse_release(raw: &str, version: &str, base: &str) -> Result<Package, String> {
    let key = PUBLIC_KEY.ok_or("No embedded update verification key.")?;
    let manifest = parse_linux_update_manifest(raw).ok_or("Invalid update manifest.")?;
    verified_package(
        &manifest,
        key,
        version,
        current_platform_name(),
        std::env::consts::ARCH,
        base,
    )
}

/// Exercise the real packaged trust root and parser during release smoke tests.
pub fn verify_packaged_manifest(raw: &str) -> Result<(), String> {
    parse_release(raw, CURRENT_VERSION, "").map(|_| ())
}

async fn discover(repo: &str, status: &mut UpdateStatusDto) -> Result<Option<Package>, String> {
    if !is_valid_github_repo(repo) {
        return Err("Invalid update repository.".into());
    }
    let client = client()?;
    let response = client
        .get(format!(
            "https://api.github.com/repos/{repo}/releases/latest"
        ))
        .timeout(METADATA_TIMEOUT)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(network_error)?;
    let payload: Value = serde_json::from_str(&read_metadata(response, 2 * 1024 * 1024).await?)
        .map_err(|_| "Invalid release metadata.")?;
    let tag = payload["tag_name"].as_str().ok_or("Missing release tag.")?;
    let version = tag.strip_prefix('v').unwrap_or(tag);
    if semver::Version::parse(version).is_err() || version.len() > 80 {
        return Err("Invalid release version.".into());
    }
    status.latest_version = version.to_owned();
    status.release_url = format!("https://github.com/{repo}/releases/tag/{tag}");
    if !is_newer_version(CURRENT_VERSION, version) {
        status.state = "upToDate".into();
        return Ok(None);
    }
    if !status.can_install {
        status.state = "manual".into();
        return Ok(None);
    }
    let platform = current_platform_name();
    let arch = std::env::consts::ARCH;
    let (manifest_name, _) = artifact_names(platform, arch, version);
    let base = format!("https://github.com/{repo}/releases/download/{tag}");
    let response = client
        .get(format!("{base}/{manifest_name}"))
        .timeout(METADATA_TIMEOUT)
        .send()
        .await
        .map_err(network_error)?;
    let raw = read_metadata(response, 64 * 1024).await?;
    let package = parse_release(&raw, version, &base)?;
    status.state = "available".into();
    status.signature_verified = true;
    status.total_bytes = package.size;
    Ok(Some(package))
}

pub async fn check_for_updates(repository_override: Option<&str>) -> UpdateStatusDto {
    let Ok(mut pending) = PENDING.try_lock() else {
        return get_cached_update_status();
    };
    if STATUS.borrow().state == "ready" {
        return get_cached_update_status();
    }
    *pending = None;
    let repo = repository_override
        .map(str::to_owned)
        .or_else(|| std::env::var("GITCREST_UPDATE_REPOSITORY").ok())
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_GITHUB_REPO.to_owned());
    let mut status = UpdateStatusDto {
        state: "checking".into(),
        ..UpdateStatusDto::idle()
    };
    STATUS.send_replace(status.clone());
    match discover(repo.trim(), &mut status).await {
        Ok(plan) => *pending = plan,
        Err(error) => {
            status.state = "error".into();
            status.message = error;
        }
    }
    STATUS.send_replace(status.clone());
    status
}

pub fn cancel_update() -> bool {
    STATUS.send_if_modified(|s| {
        if s.state != "downloading" {
            return false;
        }
        s.state = "cancelling".into();
        true
    })
}

/// Let the transfer drop its temporary files, or finish the short file swap
/// before the host exits. A pending metadata check never delays shutdown.
pub async fn finish_before_exit() {
    cancel_update();
    if matches!(
        get_cached_update_status().state.as_str(),
        "cancelling" | "installing"
    ) {
        drop(PENDING.lock().await);
    }
}

async fn download(package: &Package, path: &Path, progress: impl FnMut(u32)) -> Result<(), String> {
    let response = client()?
        .get(&package.url)
        .timeout(Duration::from_secs(20 * 60))
        .send()
        .await
        .map_err(network_error)?;
    write_package(response, package, path, progress).await
}

async fn write_package(
    mut response: Response,
    package: &Package,
    path: &Path,
    mut progress: impl FnMut(u32),
) -> Result<(), String> {
    if response.status() != StatusCode::OK {
        return Err(format!(
            "Package download returned HTTP {}",
            response.status()
        ));
    }
    if response
        .content_length()
        .is_some_and(|n| n != u64::from(package.size))
    {
        return Err("Unexpected update download size.".into());
    }
    let mut file = tokio::fs::File::create_new(path)
        .await
        .map_err(|e| e.to_string())?;
    let mut hash = Context::new(&SHA512);
    let mut received = 0u32;
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > (package.size - received) as usize {
            return Err("Update exceeds signed size.".into());
        }
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        hash.update(&chunk);
        received += chunk.len() as u32;
        progress(received);
    }
    if received != package.size || hash.finish().as_ref() != package.digest {
        return Err("Downloaded update failed SHA-512 or size verification.".into());
    }
    file.flush().await.map_err(|e| e.to_string())?;
    file.sync_all().await.map_err(|e| e.to_string())
}

async fn stage(package: &Package, version: String) -> Result<(), String> {
    let target = install::target()?;
    let dir = tempfile::Builder::new()
        .prefix(".gitcrest-update-")
        .tempdir_in(target.parent().ok_or("Invalid installation directory.")?)
        .map_err(|e| format!("Cannot write to the installation directory: {e}"))?;
    let path = dir.path().join(if cfg!(windows) {
        "setup.exe"
    } else {
        "package"
    });
    let mut updates = STATUS.subscribe();
    let mut last_percent = 0;
    let transfer = download(package, &path, |bytes| {
        let percent = u64::from(bytes) * 100 / u64::from(package.size);
        if percent > last_percent {
            last_percent = percent;
            STATUS.send_modify(|s| s.downloaded_bytes = bytes);
        }
    });
    tokio::select! {
        result = transfer => result?,
        _ = updates.wait_for(|s| s.state == "cancelling") => return Err("Cancelled".into()),
    }
    // A cancellation racing the last byte must still win before the swap.
    if !STATUS.send_if_modified(|s| {
        if s.state != "downloading" {
            return false;
        }
        s.state = "installing".into();
        true
    }) {
        return Err("Cancelled".into());
    }
    tokio::task::spawn_blocking(move || {
        let _keep_stage_alive = dir;
        install::apply(&path, &target, &version)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn install_update() -> UpdateStatusDto {
    let Ok(pending) = PENDING.try_lock() else {
        return get_cached_update_status();
    };
    let Some(package) = pending.as_ref() else {
        return get_cached_update_status();
    };
    let mut status = get_cached_update_status();
    if status.state != "available" || !status.signature_verified {
        return status;
    }
    status.state = "downloading".into();
    STATUS.send_replace(status.clone());
    let result = stage(package, status.latest_version.clone()).await;
    STATUS.send_modify(|s| {
        if s.state == "cancelling" {
            s.state = "available".into();
            s.downloaded_bytes = 0;
        } else if let Err(error) = result {
            s.state = "error".into();
            s.message = error;
        } else {
            s.state = "ready".into();
        }
    });
    get_cached_update_status()
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use serde_json::json;

    #[test]
    fn signed_package_is_bound_to_the_tag_platform_arch_and_exact_filename() {
        let pair = Ed25519KeyPair::from_seed_unchecked(&[42; 32]).unwrap();
        let mut spki = super::super::ED25519_SPKI_PREFIX.to_vec();
        spki.extend_from_slice(pair.public_key().as_ref());
        let key = STANDARD.encode(spki);
        let sign = |m: &mut Value| {
            let payload = super::super::canonicalize_linux_update_manifest(m).unwrap();
            m["gitcrestSignature"] = json!(STANDARD.encode(pair.sign(payload.as_bytes())));
        };
        for (platform, arch, name) in [
            ("windows", "x86_64", "GitCrest-Setup-2.0.0.exe"),
            ("macos", "universal", "GitCrest-2.0.0-mac.zip"),
            ("linux", "x86_64", "GitCrest-2.0.0-x86_64.AppImage"),
        ] {
            let mut manifest = json!({
                "version": "2.0.0", "gitcrestPlatform": platform, "gitcrestArch": arch,
                "gitcrestUpdateFormat": 1, "gitcrestSignatureVersion": 1,
                "files": [{"url": name, "size": 7, "sha512": STANDARD.encode([1;64])}],
            });
            let verify = |m: &Value| {
                verified_package(
                    m,
                    &key,
                    "2.0.0",
                    platform,
                    "x86_64",
                    "https://github.com/app",
                )
            };
            assert!(verify(&manifest).is_err());
            sign(&mut manifest);
            assert_eq!(
                verify(&manifest).unwrap().url,
                format!("https://github.com/app/{name}")
            );
            assert!(verified_package(&manifest, &key, "2.0.1", platform, "x86_64", "").is_err());
            manifest["files"][0]["size"] = json!(6);
            assert!(verify(&manifest).is_err());
            for (field, value) in [
                ("gitcrestPlatform", json!("wrong")),
                ("gitcrestArch", json!("other")),
                ("gitcrestUpdateFormat", json!(0)),
            ] {
                let mut invalid = manifest.clone();
                invalid[field] = value;
                sign(&mut invalid);
                assert!(verify(&invalid).is_err());
            }
            for (field, value) in [
                ("url", json!("../bad.exe")),
                ("size", json!(MAX_PACKAGE_BYTES + 1)),
                ("sha512", json!("AAAA")),
            ] {
                let mut invalid = manifest.clone();
                invalid["files"][0][field] = value;
                sign(&mut invalid);
                assert!(verify(&invalid).is_err());
            }
        }
    }

    #[tokio::test]
    async fn only_complete_verified_downloads_can_reach_the_installer() {
        let dir = tempfile::tempdir().unwrap();
        let package = Package {
            url: String::new(),
            size: 7,
            digest: ring::digest::digest(&SHA512, b"package").as_ref().to_vec(),
        };
        for (name, body) in [
            ("short", "pack"),
            ("long", "packages"),
            ("corrupt", "packagE"),
            ("valid", "package"),
        ] {
            let path = dir.path().join(name);
            let response = fixture_response(body).await;
            let mut count = 0;
            let result = write_package(response, &package, &path, |bytes| count = bytes).await;
            assert_eq!(result.is_ok(), name == "valid");
            if result.is_ok() {
                assert_eq!(count, 7);
                assert_eq!(std::fs::read(path).unwrap(), b"package");
            }
        }
    }

    async fn fixture_response(body: &'static str) -> Response {
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.local_addr().unwrap());
        let writer = std::thread::spawn(move || {
            let (mut socket, _) = server.accept().unwrap();
            let mut buf = [0; 1024];
            assert!(socket.read(&mut buf).unwrap() > 0);
            write!(socket, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{body}").unwrap();
        });
        let response = Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(url)
            .send()
            .await
            .unwrap();
        writer.join().unwrap();
        response
    }

    #[tokio::test]
    async fn concurrent_checks_do_not_replace_a_download_and_cancel_is_idempotent() {
        let pending = PENDING.lock().await;
        STATUS.send_modify(|s| s.state = "downloading".into());
        assert_eq!(
            check_for_updates(Some("invalid")).await.state,
            "downloading"
        );
        assert!(cancel_update());
        assert!(!cancel_update());
        assert_eq!(get_cached_update_status().state, "cancelling");
        drop(pending);
        let rejected = check_for_updates(Some("invalid")).await;
        assert_eq!(rejected.state, "error");
        assert_eq!(install_update().await, rejected);
        STATUS.send_replace(UpdateStatusDto::idle());
    }
}
