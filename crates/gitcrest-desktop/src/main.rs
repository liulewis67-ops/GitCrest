#![cfg_attr(
    all(target_os = "windows", not(debug_assertions)),
    windows_subsystem = "windows"
)]

use std::{
    path::{Path, PathBuf},
    time::Instant,
};

use gitcrest_core::{CoreEngine, CoreEngineConfig};
use gpui_kit::{
    assets::Assets,
    component::{ActiveTheme, Theme, ThemeMode},
    *,
};
use nsh_platform_gpui::{App as NshApp, AppOptions, AppView, Appearance, AssetBase, Bundle};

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

fn appearance_for_mode(mode: ThemeMode) -> Appearance {
    if mode.is_dark() {
        Appearance::Dark
    } else {
        Appearance::Light
    }
}

fn open_nsh_surface(path: &Path, window: &mut Window, cx: &mut App) -> Entity<AppView> {
    // SAFETY: bundle is produced by our own `build.rs` from `nsh-app/src/App.tsx`.
    let bundle = unsafe { Bundle::read_trusted(path) }.expect("failed to load compiled NSH bundle");
    let options = AppOptions {
        inline_root: true,
        asset_base: path
            .parent()
            .map(|dir| AssetBase::Directory(dir.join("assets"))),
        ..AppOptions::default()
    };
    let view = cx.new(|cx| AppView::new(options, window, cx));
    gitcrest_nshm::register_native_components(view.read(cx));

    let appearance = appearance_for_mode(cx.theme().mode);
    view.update(cx, |view, cx| {
        view.set_appearance(appearance, cx);
        view.on_error(|message| log::error!("GitCrest NSH surface error: {message}"));
        view.load(NshApp::Js(bundle));
    });
    view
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

        cx.on_window_closed(move |cx, _| {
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

        let opening = gpui_kit::open_window(window_options, cx, move |window, cx| {
            let surface = open_nsh_surface(&bundle, window, cx);
            window.focus(&surface.focus_handle(cx), cx);
            let elapsed_ms = started_at.elapsed().as_secs_f64() * 1000.0;
            gitcrest_nshm::record_first_frame_ms(elapsed_ms);
            log::info!("GitCrest NSH + GPUI window ready in {elapsed_ms:.1}ms");
            surface
        });

        cx.spawn(async move |cx| {
            let _ = opening.await;
            cx.update(|cx| cx.activate(true));
        })
        .detach();
    });
}
