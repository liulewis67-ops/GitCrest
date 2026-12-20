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

    println!("cargo:rerun-if-changed={}", app_dir.join("src").display());
    println!("cargo:rerun-if-changed={}", config_path.display());

    let out = PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("app");
    let release = std::env::var("PROFILE").is_ok_and(|p| p == "release");
    if let Err(message) = build(&entry, &config_path, &out, release) {
        eprintln!("{message}");
        std::process::exit(1);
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
