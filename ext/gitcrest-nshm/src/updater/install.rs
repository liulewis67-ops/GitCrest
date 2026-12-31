//! Install on the same filesystem while the running process retains its old image.
//! Never launch an interactive installer or terminate a running GitCrest process.
use std::{
    env, io,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::OnceLock,
    time::{Duration, Instant},
};

// Resolving current_exe again after a rename can point to the old image.
static INSTALLED_TARGET: OnceLock<PathBuf> = OnceLock::new();

pub(super) fn target() -> Result<PathBuf, String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if exe
        .file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case("GitCrest.exe"))
    {
        return Ok(exe);
    }
    #[cfg(target_os = "macos")]
    if exe.ends_with("GitCrest.app/Contents/MacOS/GitCrest") {
        return Ok(exe.ancestors().nth(3).unwrap().to_owned());
    }
    #[cfg(target_os = "linux")]
    if let (Some(image), Some(appdir)) = (env::var_os("APPIMAGE"), env::var_os("APPDIR")) {
        let path = PathBuf::from(image);
        if path.is_absolute()
            && path.extension().is_some_and(|s| s == "AppImage")
            && exe == Path::new(&appdir).join("usr/bin/gitcrest")
        {
            return Ok(path);
        }
    }
    Err("In-app updates require a packaged GitCrest installation.".into())
}

fn executable(root: &Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        root.join("Contents/MacOS/GitCrest")
    } else {
        root.to_owned()
    }
}

fn command(root: &Path) -> Command {
    let mut command = Command::new(executable(root));
    #[cfg(target_os = "linux")]
    for key in ["APPIMAGE", "APPDIR", "ARGV0", "GITCREST_RESOURCES_DIR"] {
        command.env_remove(key);
    }
    command.env_remove("GITCREST_UPDATE_STAGE");
    command
}

/// Called only after the engine has drained and the old single-instance guard is gone.
pub fn relaunch(session: &str) -> Result<(), String> {
    if super::get_cached_update_status().state != "ready" {
        return Err("No installed update.".into());
    }
    command(
        INSTALLED_TARGET
            .get()
            .ok_or("Missing installed application path.")?,
    )
    .env("GITCREST_UPDATE_SESSION", session)
    .spawn()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

// Only the short --version response is captured. This runs on the blocking
// pool, never on GPUI. A stalled extractor must not hold shutdown forever.
fn run_stage_command(cmd: &mut Command, timeout_secs: u64) -> io::Result<Output> {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    while child.try_wait()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Update preparation timed out",
            ));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    child.wait_with_output()
}

pub(super) fn apply(package: &Path, target: &Path, version: &str) -> Result<(), String> {
    let staged = unpack(package).map_err(|e| format!("Cannot prepare update: {e}"))?;
    // Exercise the new executable without opening the real profile or acquiring the IPC lock.
    let output =
        run_stage_command(command(&staged).arg("--version"), 20).map_err(|e| e.to_string())?;
    if !output.status.success()
        || String::from_utf8_lossy(&output.stdout)
            .split_whitespace()
            .take(2)
            .ne(["GitCrest", version])
    {
        return Err("The new application failed its version check.".into());
    }
    replace(&staged, target).map_err(|e| format!("Cannot replace GitCrest: {e}"))?;
    let _ = INSTALLED_TARGET.set(target.to_owned());
    #[cfg(windows)]
    update_registered_version(target, version);
    Ok(())
}

#[cfg(windows)]
fn unpack(package: &Path) -> io::Result<PathBuf> {
    let stage = package.parent().unwrap();
    let result = run_stage_command(
        Command::new(package)
            .args(["/S", "--gitcrest-stage"])
            .env("GITCREST_UPDATE_STAGE", stage)
            .current_dir(stage),
        90,
    )?;
    if !result.status.success() {
        return Err(io::Error::other("NSIS staging failed"));
    }
    Ok(stage.join("GitCrest.exe"))
}

#[cfg(windows)]
fn update_registered_version(target: &Path, version: &str) {
    // Portable builds must not modify another installation's uninstall entry.
    if let Ok(key) = windows_registry::CURRENT_USER
        .options()
        .read()
        .write()
        .open(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\com.lewis.gitcrest")
        && let Ok(dir) = key.get_string("InstallLocation")
        && target.parent() == Some(Path::new(&dir))
        && let Err(e) = key.set_string("DisplayVersion", version)
    {
        log::warn!("Failed to refresh GitCrest uninstall metadata: {e}");
    }
}

#[cfg(windows)]
fn replace(source: &Path, target: &Path) -> io::Result<()> {
    use std::fs;
    // Windows allows renaming a mapped executable but denies overwriting it.
    // Keep the last working image outside the auto-cleaned staging directory.
    if !source.is_file() {
        return Err(io::Error::other("Missing staged GitCrest executable"));
    }
    let previous = target.with_extension("exe.previous");
    fs::rename(target, &previous)?;
    if let Err(error) = fs::rename(source, target) {
        fs::rename(&previous, target).map_err(|rollback| {
            io::Error::other(format!(
                "{error}. Cannot restore {}: {rollback}",
                previous.display()
            ))
        })?;
        return Err(error);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn unpack(package: &Path) -> io::Result<PathBuf> {
    let dir = package.parent().unwrap();
    let app = dir.join("GitCrest.app");
    if !run_stage_command(
        Command::new("/usr/bin/ditto")
            .args(["-x", "-k"])
            .arg(package)
            .arg(dir),
        90,
    )?
    .status
    .success()
        || !run_stage_command(
            Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict"])
                .arg(&app),
            30,
        )?
        .status
        .success()
    {
        return Err(io::Error::other("Cannot extract or verify GitCrest.app"));
    }
    Ok(app)
}

#[cfg(target_os = "macos")]
fn replace(source: &Path, target: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(source.as_os_str().as_bytes())?;
    let to = CString::new(target.as_os_str().as_bytes())?;
    // SAFETY: both paths are live, NUL-terminated strings. Swap the entire signed
    // bundle in one operation. The staging guard then removes the previous copy.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_SWAP) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "linux")]
fn unpack(package: &Path) -> io::Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(package, std::fs::Permissions::from_mode(0o755))?;
    Ok(package.to_owned())
}

#[cfg(target_os = "linux")]
fn replace(source: &Path, target: &Path) -> io::Result<()> {
    std::fs::rename(source, target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[cfg(windows)]
    #[test]
    #[ignore = "set GITCREST_TEST_NSIS to a locally built GitCrest installer"]
    fn stage_real_windows_update() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("GitCrest.exe");
        fs::write(&target, b"old version").unwrap();
        let stage = tempfile::tempdir_in(dir.path()).unwrap();
        let package = stage.path().join("setup.exe");
        fs::copy(env::var_os("GITCREST_TEST_NSIS").unwrap(), &package).unwrap();
        assert!(apply(&package, &target, "wrong-version").is_err());
        assert_eq!(fs::read(&target).unwrap(), b"old version");
        apply(&package, &target, super::super::CURRENT_VERSION).unwrap();
        assert_eq!(
            fs::read(target.with_extension("exe.previous")).unwrap(),
            b"old version"
        );
        assert!(
            command(&target)
                .arg("--version")
                .output()
                .unwrap()
                .status
                .success()
        );
        assert_eq!(fs::read_dir(stage.path()).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn restores_current_binary_when_the_staged_file_is_locked() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let current = dir.path().join("GitCrest.exe");
        let staged = dir.path().join("staged.exe");
        fs::write(&current, b"working").unwrap();
        fs::write(&staged, b"next").unwrap();
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&staged)
            .unwrap();
        assert!(replace(&staged, &current).is_err());
        assert_eq!(fs::read(&current).unwrap(), b"working");
        assert!(!current.with_extension("exe.previous").exists());
    }

    #[cfg(windows)]
    #[test]
    fn replace_while_the_old_executable_is_running() {
        use std::{os::windows::process::CommandExt, process::Stdio};
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("GitCrest.exe");
        let next = dir.path().join("new.exe");
        // Keep a harmless copy of a system filter waiting on its private stdin.
        fs::copy(
            PathBuf::from(env::var_os("SystemRoot").unwrap()).join("System32/sort.exe"),
            &old,
        )
        .unwrap();
        fs::write(&next, b"replacement").unwrap();
        let mut running = Command::new(&old)
            .stdin(Stdio::piped())
            .creation_flags(0x08000000)
            .spawn()
            .unwrap();
        let result = replace(&next, &old);
        assert!(running.try_wait().unwrap().is_none());
        drop(running.stdin.take());
        assert!(running.wait().unwrap().success());
        result.unwrap();
        assert_eq!(fs::read(old).unwrap(), b"replacement");
    }

    #[test]
    fn replacement_is_all_or_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old app");
        let next = dir.path().join("new app");
        fs::write(&old, b"old").unwrap();
        assert!(replace(&next, &old).is_err());
        assert_eq!(fs::read(&old).unwrap(), b"old");
        let mut running = fs::File::open(&old).unwrap();
        fs::write(&next, b"new").unwrap();
        replace(&next, &old).unwrap();
        assert_eq!(fs::read(old).unwrap(), b"new");
        assert_eq!(io::read_to_string(&mut running).unwrap(), "old");
    }
}
