#![cfg_attr(
    all(target_os = "windows", not(debug_assertions)),
    windows_subsystem = "windows"
)]

mod windows;

use std::{
    cell::RefCell,
    path::{Path, PathBuf},
    rc::Rc,
    time::Instant,
};

use gitcrest_core::{CoreEngine, CoreEngineConfig};
use gpui_kit::{
    component::{Theme, ThemeMode},
    assets::Assets,
    *,
};
use serde_json::{json, Map};

use crate::windows::{handle_host_command, open_nsh_surface, WindowManager};

fn default_database_path() -> PathBuf {
    if let Some(explicit) = std::env::var_os("GITCREST_DATABASE_PATH") {
        return PathBuf::from(explicit);
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        return PathBuf::from(appdata).join("GitCrest").join("gitcrest.db");
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join("Library/Application Support/GitCrest/gitcrest.db");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join(".config/GitCrest/gitcrest.db");
    }
    PathBuf::from("gitcrest.db")
}

fn bundle_path() -> PathBuf {
    let path = Path::new(env!("OUT_DIR")).join("app");
    path.join("bundle.nshc")
}

fn main() {
    // [Guard 1] Immediate GIT_ASKPASS self-execution intercept before spawning any thread,
    // Tokio runtime, GPUI window, or QuickJS VM (never call AttachConsole on Windows!).
    if std::env::var_os("GITCREST_GIT_ASKPASS").as_deref() == Some(std::ffi::OsStr::new("1")) {
        std::process::exit(gitcrest_core::run_askpass_cli());
    }

    let started_at = Instant::now();

    // [Guard 2] Suppress Git optional index locks globally before starting background threads.
    // SAFETY: called on the main thread before spawning any additional threads.
    unsafe {
        std::env::set_var("GIT_OPTIONAL_LOCKS", "0");
    }

    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    // [Guard 3] Dedicated bounded Tokio I/O pool for Git, SQLite, and Watcher so GPUI's 120Hz
    // main render loop is never blocked by filesystem or subprocess I/O.
    let tokio_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .thread_name("gitcrest-io")
        .enable_all()
        .build()
        .expect("failed to initialize GitCrest Tokio runtime");

    let db_path = default_database_path();
    let engine = tokio_rt
        .block_on(CoreEngine::start(CoreEngineConfig::new(db_path)))
        .expect("failed to start in-process CoreEngine");

    let mut host_rx = gitcrest_nshm::init_host_commands();
    gitcrest_nshm::init_host_runtime(engine.clone(), tokio_rt.handle().clone(), started_at);
    nsh_platform_gpui::set_ui_sets(vec![nsh_base::registry(), gitcrest_nshm::registry()]);

    let initial_repo_arg = std::env::args().nth(1);
    if let Some(repo_path) = initial_repo_arg {
        let handle = tokio_rt.handle().clone();
        handle.spawn(async move {
            if let Err(err) = gitcrest_nshm::bridge::GitCrest::open_repo(repo_path).await {
                log::warn!("Initial repo open failed: {err}");
            }
        });
    }

    let bundle = bundle_path();
    let engine_for_shutdown = engine.clone();
    let shutdown_handle = tokio_rt.handle().clone();

    gpui_kit::application().with_assets(Assets).run(move |cx| {
        gpui_kit::init(cx);
        Theme::change(ThemeMode::Dark, None, cx);

        let window_manager = Rc::new(RefCell::new(WindowManager::default()));

        // Pump host commands (DiffWindow open/reuse, native folder/save dialogs, theme sync,
        // clipboard, reveal-in-folder) on GPUI's foreground executor with zero polling.
        let manager_for_cmds = Rc::clone(&window_manager);
        let bundle_for_cmds = bundle.clone();
        cx.spawn(async move |cx| {
            while let Some(cmd) = host_rx.recv().await {
                let mgr = Rc::clone(&manager_for_cmds);
                let b = bundle_for_cmds.clone();
                let _ = cx.update(move |cx| {
                    handle_host_command(cmd, mgr, b, cx);
                });
            }
        })
        .detach();

        let manager_for_close = Rc::clone(&window_manager);
        cx.on_window_closed(move |cx, _| {
            manager_for_close.borrow_mut().prune_closed(cx);
            if cx.windows().is_empty() {
                let engine = engine_for_shutdown.clone();
                shutdown_handle.block_on(async move {
                    engine.shutdown().await;
                });
                cx.quit();
            }
        })
        .detach();

        let window_options = WindowOptions {
            window_bounds: Some(WindowBounds::centered(None, size(px(1380.), px(860.)), cx)),
            titlebar: Some(TitlebarOptions {
                title: Some("GitCrest".into()),
                ..Default::default()
            }),
            // Keep 120Hz full-speed rendering without 30fps unfocused throttling.
            inactive_frame_interval: None,
            ..Default::default()
        };

        let mut main_params = Map::new();
        main_params.insert("role".into(), json!("main"));
        let manager_for_main = Rc::clone(&window_manager);
        let bundle_for_main = bundle.clone();

        let opening = gpui_kit::open_window(window_options, cx, move |window, cx| {
            let surface = open_nsh_surface(&bundle_for_main, main_params, window, cx);
            manager_for_main.borrow_mut().set_main_view(surface.clone());
            window.focus(&surface.focus_handle(cx), cx);
            let elapsed_ms = started_at.elapsed().as_secs_f64() * 1000.0;
            gitcrest_nshm::record_first_frame_ms(elapsed_ms);
            log::info!("GitCrest NSH + GPUI window ready in {elapsed_ms:.1}ms");
            surface
        });

        let manager_for_main_handle = Rc::clone(&window_manager);
        cx.spawn(async move |cx| {
            if let Ok((handle, _)) = opening.await {
                let _ = cx.update(|cx| {
                    manager_for_main_handle.borrow_mut().set_main_handle(handle);
                    cx.activate(true);
                });
            }
        })
        .detach();
    });
}
