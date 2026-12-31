#![cfg_attr(
    all(target_os = "windows", not(debug_assertions)),
    windows_subsystem = "windows"
)]

mod single_instance;
mod updater;
mod windows;

use std::{
    cell::RefCell,
    ffi::OsString,
    path::{Path, PathBuf},
    rc::Rc,
    time::Instant,
};

use gitcrest_core::{CoreEngine, CoreEngineConfig};
use gpui_kit::{
    assets::Assets,
    component::{Theme, ThemeMode},
    *,
};
use serde_json::{Map, json};

use crate::{
    single_instance::{SecondInstancePayload, SingleInstanceOutcome},
    windows::{WindowManager, handle_host_command, open_nsh_surface},
};

/// Compiled QuickJS bytecode bundle embedded directly into the desktop binary
/// so packaged Windows/macOS/Linux builds run standalone with zero `OUT_DIR` dependency.
pub const EMBEDDED_BUNDLE_BYTES: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/app/bundle.nshc"));
pub const EMBEDDED_APP_ID: &str = "com.lewis.gitcrest";

/// Resolve the SQLite database path preserving 100% upgrade compatibility with Electron `v0.1.13`
/// (`%APPDATA%/GitCrest/gitcrest.sqlite` on Windows, `~/Library/Application Support/GitCrest/gitcrest.sqlite`
/// on macOS, `$XDG_CONFIG_HOME/GitCrest/gitcrest.sqlite` or `~/.config/GitCrest/gitcrest.sqlite` on Linux).
fn resolve_database_path(lookup: impl Fn(&str) -> Option<OsString>) -> PathBuf {
    if let Some(explicit) = lookup("GITCREST_DATABASE_PATH") {
        let path = PathBuf::from(explicit);
        if !path.as_os_str().is_empty() {
            return path;
        }
    }

    let base_dir = {
        #[cfg(windows)]
        {
            lookup("APPDATA").map(|appdata| PathBuf::from(appdata).join("GitCrest"))
        }
        #[cfg(target_os = "macos")]
        {
            lookup("HOME").map(|home| {
                PathBuf::from(home)
                    .join("Library")
                    .join("Application Support")
                    .join("GitCrest")
            })
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            lookup("XDG_CONFIG_HOME")
                .filter(|v| !v.is_empty())
                .map(|xdg| PathBuf::from(xdg).join("GitCrest"))
                .or_else(|| {
                    lookup("HOME").map(|home| PathBuf::from(home).join(".config").join("GitCrest"))
                })
        }
    };

    if let Some(dir) = base_dir {
        let primary = dir.join("gitcrest.sqlite");
        if primary.exists() {
            return primary;
        }
        // Preserve early NSH dev databases if present and no Electron `gitcrest.sqlite` exists yet.
        let legacy_dev = dir.join("gitcrest.db");
        if legacy_dev.exists() {
            return legacy_dev;
        }
        return primary;
    }

    PathBuf::from("gitcrest.sqlite")
}

fn default_database_path() -> PathBuf {
    resolve_database_path(|name| std::env::var_os(name))
}

/// Optional on-disk asset directory for `asset:/` URLs (adjacent `assets/` in packaged builds,
/// or `OUT_DIR/app/assets` during local `cargo run`).
pub fn resolve_asset_dir() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for candidate in [dir.join("assets"), dir.join("resources").join("assets")] {
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
    }
    let dev_assets = Path::new(env!("OUT_DIR")).join("app").join("assets");
    dev_assets.is_dir().then_some(dev_assets)
}

fn run_headless_smoke(started_at: Instant) -> i32 {
    if let Ok(raw) = std::env::var("GITCREST_SMOKE_UPDATE_MANIFEST")
        && let Err(error) = gitcrest_nshm::updater::verify_packaged_manifest(&raw)
    {
        eprintln!("Packaged update manifest rejected: {error}");
        return 5;
    }
    if EMBEDDED_BUNDLE_BYTES.is_empty() {
        eprintln!("Embedded NSH bundle is empty");
        return 2;
    }
    let tokio_rt = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("gitcrest-smoke")
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(err) => {
            eprintln!("Failed to initialize Tokio runtime: {err}");
            return 3;
        }
    };
    let db_path = default_database_path();
    let result = tokio_rt.block_on(async {
        let engine = CoreEngine::start(CoreEngineConfig::new(db_path.clone()))
            .await
            .map_err(|e| e.to_string())?;
        let handle = engine.scoped(gitcrest_core::WindowCapability::MainReadWrite);
        let repos = handle
            .list_repositories()
            .await
            .map_err(|e| e.to_string())?;
        let startup_ms = started_at.elapsed().as_secs_f64() * 1000.0;
        engine.shutdown().await;
        Ok::<_, String>((repos.len(), startup_ms))
    });
    match result {
        Ok((repo_count, startup_ms)) => {
            println!(
                "{}",
                json!({
                    "ok": true,
                    "version": updater::CURRENT_VERSION,
                    "updateEnabled": updater::get_cached_update_status().can_install,
                    "appId": EMBEDDED_APP_ID,
                    "bundleBytes": EMBEDDED_BUNDLE_BYTES.len(),
                    "repositoryCount": repo_count,
                    "startupMs": (startup_ms * 100.0).round() / 100.0,
                    "databasePath": db_path.display().to_string(),
                })
            );
            0
        }
        Err(err) => {
            eprintln!("Smoke check failed: {err}");
            4
        }
    }
}

fn show_fatal_startup_dialog(title: &str, message: &str) {
    eprintln!("{title}\n\n{message}");
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "user32")]
        unsafe extern "system" {
            fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, utype: u32) -> i32;
        }
        const MB_OK: u32 = 0x0000_0000;
        const MB_ICONERROR: u32 = 0x0000_0010;
        let to_wide = |s: &str| -> Vec<u16> {
            std::ffi::OsStr::new(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        };
        let wide_msg = to_wide(message);
        let wide_title = to_wide(title);
        unsafe {
            MessageBoxW(
                0,
                wide_msg.as_ptr(),
                wide_title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    #[cfg(target_os = "macos")]
    {
        let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!(
            "display alert \"{}\" message \"{}\" as critical",
            esc(title),
            esc(message)
        );
        let _ = std::process::Command::new("osascript")
            .args(["-e", &script])
            .status();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let shown = std::process::Command::new("zenity")
            .args(["--error", "--title", title, "--text", message])
            .status()
            .is_ok();
        if !shown {
            let _ = std::process::Command::new("kdialog")
                .args(["--error", message, "--title", title])
                .status();
        }
    }
}

fn main() {
    // [Guard 1] Immediate GIT_ASKPASS self-execution intercept before spawning any thread,
    // Tokio runtime, GPUI window, or QuickJS VM (never call AttachConsole on Windows!).
    if std::env::var_os("GITCREST_GIT_ASKPASS").as_deref() == Some(std::ffi::OsStr::new("1")) {
        std::process::exit(gitcrest_core::run_askpass_cli());
    }

    let started_at = Instant::now();

    // Keep the one-shot handoff out of child processes, including Git hooks.
    let update_session = std::env::var("GITCREST_UPDATE_SESSION").ok();

    // [Guard 2] Suppress Git optional index locks globally before starting background threads.
    // SAFETY: called on the main thread before spawning any additional threads.
    unsafe {
        std::env::remove_var("GITCREST_UPDATE_SESSION");
        std::env::set_var("GIT_OPTIONAL_LOCKS", "0");
    }

    // Fast CLI switches for packaged smoke verification & version checks.
    let cli_args: Vec<String> = std::env::args().skip(1).collect();
    if cli_args.iter().any(|a| a == "--version" || a == "-V") {
        println!("GitCrest {} (NSH + GPUI)", updater::CURRENT_VERSION);
        std::process::exit(0);
    }
    if cli_args.iter().any(|a| a == "--smoke-test")
        || std::env::var_os("GITCREST_SMOKE_TEST").as_deref() == Some(std::ffi::OsStr::new("1"))
    {
        std::process::exit(run_headless_smoke(started_at));
    }

    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let db_path = default_database_path();
    let launch_payload = SecondInstancePayload::current(cli_args);
    let mut host_rx = gitcrest_nshm::init_host_commands();

    // [Guard 3] Enforce single desktop instance per database profile before starting CoreEngine
    // or opening GPUI windows; forward any second launch (and its CLI repo path) to the primary.
    let single_instance_guard = match single_instance::SingleInstanceGuard::acquire(
        EMBEDDED_APP_ID,
        &db_path,
        &launch_payload,
        |incoming| {
            let open_repo_path = incoming.resolve_repo_path();
            log::info!(
                "Received second-instance launch (open_repo_path={:?})",
                open_repo_path
            );
            let _ = gitcrest_nshm::host_commands::send_host_command(
                gitcrest_nshm::HostCommand::FocusMainWindow { open_repo_path },
            );
        },
    ) {
        SingleInstanceOutcome::Primary(guard) => guard,
        SingleInstanceOutcome::ForwardedToExisting => {
            log::info!("Forwarded launch to existing GitCrest desktop instance; exiting.");
            std::process::exit(0);
        }
    };

    // [Guard 4] Dedicated bounded Tokio I/O pool for Git, SQLite, and Watcher so GPUI's 120Hz
    // main render loop is never blocked by filesystem or subprocess I/O.
    let tokio_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .thread_name("gitcrest-io")
        .enable_all()
        .build()
        .expect("failed to initialize GitCrest Tokio runtime");

    if let Some(parent) = db_path.parent()
        && !parent.as_os_str().is_empty()
    {
        gitcrest_nshm::theme::set_data_dir(parent.to_path_buf());
    }
    let engine = match tokio_rt.block_on(CoreEngine::start(CoreEngineConfig::new(db_path.clone())))
    {
        Ok(engine) => engine,
        Err(err) => {
            let msg = format!(
                "GitCrest could not open its local database and exited without modifying it.\n\n\
                 Database path:\n{}\n\n\
                 Details:\n{}\n\n\
                 If you recently downgraded from a newer GitCrest version, upgrade back to the newer version \
                 or restore the pre-upgrade backup file beside the database.",
                db_path.display(),
                err
            );
            show_fatal_startup_dialog("GitCrest — Database Startup Error", &msg);
            drop(single_instance_guard);
            std::process::exit(1);
        }
    };

    gitcrest_nshm::init_host_runtime(engine.clone(), tokio_rt.handle().clone(), started_at);
    nsh_platform_gpui::set_ui_sets(vec![nsh_base::registry(), gitcrest_nshm::registry()]);

    let initial_repo_arg = launch_payload.resolve_repo_path();
    if let Some(repo_path) = initial_repo_arg {
        let handle = tokio_rt.handle().clone();
        handle.spawn(async move {
            if let Err(err) = gitcrest_nshm::bridge::open_repo_from_host(repo_path).await {
                log::warn!("Initial repo open failed: {err}");
            }
        });
    }

    let asset_dir = resolve_asset_dir();
    let engine_for_shutdown = engine.clone();
    let shutdown_handle = tokio_rt.handle().clone();
    let single_instance_slot = Rc::new(RefCell::new(Some(single_instance_guard)));

    gpui_kit::application().with_assets(Assets).run(move |cx| {
        gpui_kit::init(cx);
        Theme::change(ThemeMode::Dark, None, cx);

        let window_manager = Rc::new(RefCell::new(WindowManager::default()));

        // Pump host commands (DiffWindow open/reuse, ConflictWindow open/reuse, native folder/save
        // dialogs, theme sync, clipboard, reveal-in-folder) on GPUI's foreground executor.
        let manager_for_cmds = Rc::clone(&window_manager);
        let assets_for_cmds = asset_dir.clone();
        cx.spawn(async move |cx| {
            while let Some(cmd) = host_rx.recv().await {
                let mgr = Rc::clone(&manager_for_cmds);
                let assets = assets_for_cmds.clone();
                cx.update(move |cx| {
                    handle_host_command(cmd, mgr, assets, cx);
                });
            }
        })
        .detach();

        let manager_for_close = Rc::clone(&window_manager);
        let guard_for_close = Rc::clone(&single_instance_slot);
        cx.on_window_closed(move |cx, _| {
            manager_for_close.borrow_mut().prune_closed(cx);
            if cx.windows().is_empty() {
                let engine = engine_for_shutdown.clone();
                shutdown_handle.block_on(async move {
                    gitcrest_nshm::updater::finish_before_exit().await;
                    engine.shutdown().await;
                });
                let _ = guard_for_close.borrow_mut().take();
                if let Some(session) = manager_for_close.borrow_mut().restart_session.take()
                    && let Err(error) = gitcrest_nshm::updater::relaunch(&session)
                {
                    show_fatal_startup_dialog("GitCrest — Restart failed", &error);
                }
                cx.quit();
            }
        })
        .detach();

        let window_options = WindowOptions {
            window_bounds: Some(WindowBounds::centered(None, size(px(1240.), px(760.)), cx)),
            window_min_size: Some(size(px(900.), px(600.))),
            titlebar: Some(nsh_platform_gpui::titlebar_options("GitCrest")),
            app_owns_titlebar_drag: true,
            // Keep 120Hz full-speed rendering without 30fps unfocused throttling.
            inactive_frame_interval: None,
            ..Default::default()
        };

        let mut main_params = Map::new();
        main_params.insert("role".into(), json!("main"));
        if let Some(session) = update_session {
            main_params.insert("updateSession".into(), json!(session));
        }
        let manager_for_main = Rc::clone(&window_manager);
        let assets_for_main = asset_dir.clone();

        let opening = cx.open_window(window_options, move |window, cx| {
            let surface = open_nsh_surface(
                assets_for_main.as_deref(),
                gitcrest_core::WindowCapability::MainReadWrite,
                main_params,
                window,
                cx,
            );
            manager_for_main.borrow_mut().set_main_view(surface.clone());
            window.focus(&surface.focus_handle(cx), cx);
            let elapsed_ms = started_at.elapsed().as_secs_f64() * 1000.0;
            gitcrest_nshm::record_first_frame_ms(elapsed_ms);
            log::info!("GitCrest NSH + GPUI window ready in {elapsed_ms:.1}ms");
            surface
        });

        let manager_for_main_handle = Rc::clone(&window_manager);
        cx.spawn(async move |cx| {
            if let Ok(handle) = opening.await {
                cx.update(|cx| {
                    manager_for_main_handle
                        .borrow_mut()
                        .set_main_handle(handle.into());
                    cx.activate(true);
                });
            }
        })
        .detach();
    });
}

#[cfg(test)]
mod tests {
    use std::{collections::HashMap, ffi::OsString, path::PathBuf};

    use super::{EMBEDDED_APP_ID, EMBEDDED_BUNDLE_BYTES, resolve_database_path};

    #[test]
    fn embedded_nsh_bundle_is_compiled_into_binary() {
        assert!(
            EMBEDDED_BUNDLE_BYTES.len() > 1024,
            "embedded QuickJS bytecode bundle should be non-empty"
        );
        assert_eq!(EMBEDDED_APP_ID, "com.lewis.gitcrest");
    }

    #[test]
    fn database_path_prefers_explicit_env_override() {
        let env = HashMap::from([(
            "GITCREST_DATABASE_PATH",
            OsString::from("/tmp/custom-gitcrest.sqlite"),
        )]);
        assert_eq!(
            resolve_database_path(|k| env.get(k).cloned()),
            PathBuf::from("/tmp/custom-gitcrest.sqlite")
        );
    }

    #[test]
    fn database_path_matches_electron_v0_1_13_userdata_sqlite() {
        let dir =
            std::env::temp_dir().join(format!("gitcrest-upgrade-path-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let userdata = dir.join("GitCrest");
        std::fs::create_dir_all(&userdata).expect("create temp userdata");
        let electron_db = userdata.join("gitcrest.sqlite");
        std::fs::write(&electron_db, b"sqlite-placeholder").expect("write legacy sqlite");

        #[cfg(windows)]
        let env = HashMap::from([("APPDATA", dir.as_os_str().to_os_string())]);
        #[cfg(target_os = "macos")]
        let env = {
            let mac_root = dir
                .join("Library")
                .join("Application Support")
                .join("GitCrest");
            std::fs::create_dir_all(&mac_root).expect("create mac userdata");
            std::fs::write(mac_root.join("gitcrest.sqlite"), b"sqlite-placeholder").unwrap();
            HashMap::from([("HOME", dir.as_os_str().to_os_string())])
        };
        #[cfg(all(unix, not(target_os = "macos")))]
        let env = HashMap::from([("XDG_CONFIG_HOME", dir.as_os_str().to_os_string())]);

        let resolved = resolve_database_path(|k| env.get(k).cloned());
        assert_eq!(
            resolved.file_name().and_then(|n| n.to_str()),
            Some("gitcrest.sqlite")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
