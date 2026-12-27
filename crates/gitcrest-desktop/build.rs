//! Compiles `../../nsh-app/src/App.tsx` into `$OUT_DIR/app/bundle.nshc` at Cargo build time
//! using `nsh-bundler` + `nsh-js`, so `cargo run` launches the full NSH + GPUI desktop app
//! with zero external frontend build step.

use std::{
    fs,
    path::{Path, PathBuf},
};

use nsh_bundler::BundleOptions;

fn main() {
    let manifest_dir = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let app_dir = manifest_dir.join("../../nsh-app");
    let entry = app_dir.join("src/App.tsx");
    let config_path = app_dir.join("nsh.json");

    emit_rerun_recursive(&app_dir.join("src"));
    emit_rerun_recursive(&manifest_dir.join("../../src/shared/i18n"));
    println!("cargo:rerun-if-changed={}", config_path.display());

    let out = PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("app");
    let release = std::env::var("PROFILE").is_ok_and(|p| p == "release");
    if let Err(message) = build(&entry, &config_path, &out, release) {
        eprintln!("{message}");
        std::process::exit(1);
    }

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        embed_windows_icon_resource(&manifest_dir);
    }
}

/// Recursively emit `cargo:rerun-if-changed` for every directory and file under `dir`
/// so edits in nested `nsh-app/src/**` subdirectories always trigger a fresh bytecode rebuild
/// on Windows NTFS (where subdirectory file edits do not bump the root folder's mtime).
fn emit_rerun_recursive(dir: &Path) {
    if !dir.exists() {
        return;
    }
    println!("cargo:rerun-if-changed={}", dir.display());
    if let Ok(entries) = fs::read_dir(dir) {
        let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
        paths.sort();
        for path in paths {
            if path.is_dir() {
                emit_rerun_recursive(&path);
            } else {
                println!("cargo:rerun-if-changed={}", path.display());
            }
        }
    }
}

fn find_windows_rc() -> Option<PathBuf> {
    for candidate in ["rc.exe", "llvm-rc.exe"] {
        if std::process::Command::new(candidate)
            .arg("/?")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok()
        {
            return Some(PathBuf::from(candidate));
        }
    }
    let kits_bin = Path::new(r"C:\Program Files (x86)\Windows Kits\10\bin");
    if let Ok(entries) = fs::read_dir(kits_bin) {
        let mut versions: Vec<PathBuf> = entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.is_dir())
            .collect();
        versions.sort();
        versions.reverse();
        for dir in versions {
            let rc = dir.join("x64").join("rc.exe");
            if rc.is_file() {
                return Some(rc);
            }
        }
    }
    None
}

fn embed_windows_icon_resource(manifest_dir: &Path) {
    let ico_path = manifest_dir.join("../../build/icon.ico");
    println!("cargo:rerun-if-changed={}", ico_path.display());
    if !ico_path.is_file() {
        println!(
            "cargo:warning=build/icon.ico not found at {}; skipping Windows icon resource",
            ico_path.display()
        );
        return;
    }
    let Some(rc_bin) = find_windows_rc() else {
        println!("cargo:warning=Windows SDK rc.exe not found; skipping Windows icon resource");
        return;
    };

    let out_dir = PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let rc_file = out_dir.join("gitcrest.rc");
    let res_file = out_dir.join("gitcrest.res");
    let ico_canonical = fs::canonicalize(&ico_path).unwrap_or(ico_path);
    let ico_escaped = ico_canonical
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('\\', "\\\\");
    let version = env!("CARGO_PKG_VERSION");
    let v_major = env!("CARGO_PKG_VERSION_MAJOR");
    let v_minor = env!("CARGO_PKG_VERSION_MINOR");
    let v_patch = env!("CARGO_PKG_VERSION_PATCH");
    let rc_source = format!(
        "1 ICON \"{ico_escaped}\"\n\
1 VERSIONINFO\n\
FILEVERSION {v_major},{v_minor},{v_patch},0\n\
PRODUCTVERSION {v_major},{v_minor},{v_patch},0\n\
BEGIN\n\
  BLOCK \"StringFileInfo\"\n\
  BEGIN\n\
    BLOCK \"040904B0\"\n\
    BEGIN\n\
      VALUE \"CompanyName\", \"GitCrest\"\n\
      VALUE \"FileDescription\", \"GitCrest Native Desktop (NSH + GPUI)\"\n\
      VALUE \"FileVersion\", \"{version}\"\n\
      VALUE \"InternalName\", \"GitCrest\"\n\
      VALUE \"OriginalFilename\", \"GitCrest.exe\"\n\
      VALUE \"ProductName\", \"GitCrest\"\n\
      VALUE \"ProductVersion\", \"{version}\"\n\
    END\n\
  END\n\
  BLOCK \"VarFileInfo\"\n\
  BEGIN\n\
    VALUE \"Translation\", 0x0409, 1200\n\
  END\n\
END\n"
    );
    if let Err(err) = fs::write(&rc_file, rc_source) {
        println!("cargo:warning=failed to write gitcrest.rc: {err}");
        return;
    }
    let status = std::process::Command::new(&rc_bin)
        .args([
            "/nologo",
            "/fo",
            &res_file.to_string_lossy(),
            &rc_file.to_string_lossy(),
        ])
        .status();
    match status {
        Ok(s) if s.success() && res_file.is_file() => {
            println!(
                "cargo:rustc-link-arg-bin=gitcrest-desktop={}",
                res_file.display()
            );
        }
        Ok(s) => {
            println!("cargo:warning=rc.exe exited with status {s}; Windows icon not embedded");
        }
        Err(err) => {
            println!("cargo:warning=failed to run rc.exe: {err}");
        }
    }
}

fn build(entry: &Path, config_path: &Path, out: &Path, release: bool) -> Result<(), String> {
    let ui_sets = vec![nsh_core::element::description::SetDescription::from(
        nsh_base::registry(),
    )];
    let bundle = nsh_bundler::bundle(&BundleOptions {
        entry: entry.to_path_buf(),
        minify: release,
        split: false,
        ui_sets: ui_sets.clone(),
        development: !release,
        ..Default::default()
    })
    .map_err(|e| e.plain)?;
    let bytecode =
        nsh_js::compile_bytecode_with(&bundle.code, release, &ui_sets).map_err(|e| e.message)?;

    let _ = fs::remove_dir_all(out);
    let write = |name: &str, bytes: &[u8]| {
        let path = out.join(name);
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
        }
        fs::write(&path, bytes).map_err(|e| format!("write {}: {e}", path.display()))
    };
    write("bundle.js", bundle.code.as_bytes())?;
    write(
        "bundle.js.map",
        bundle.source_map.as_deref().unwrap_or_default().as_bytes(),
    )?;
    write("bundle.nshc", &bytecode)?;

    let config = fs::read_to_string(config_path)
        .ok()
        .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok());
    let id = config
        .as_ref()
        .and_then(|c| c["id"].as_str())
        .ok_or("nsh-app/nsh.json needs an `id`")?;
    write(
        "app.json",
        serde_json::json!({ "id": id }).to_string().as_bytes(),
    )?;
    if let Some(capabilities) = &bundle.capabilities {
        write(
            "capabilities.json",
            capabilities.to_json().to_string().as_bytes(),
        )?;
    }

    let root = &bundle.asset_root;
    let imported = bundle.assets.iter().map(|rel| {
        let path = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        (path, root.join(rel))
    });
    let shipped = ui_sets
        .iter()
        .flat_map(|set| &set.assets)
        .map(|file| (file.path.clone(), PathBuf::from(&file.source)));
    for (path, source) in imported.chain(shipped) {
        let bytes = fs::read(&source).map_err(|e| format!("read {}: {e}", source.display()))?;
        write(&format!("assets/{path}"), &bytes)?;
    }
    Ok(())
}
