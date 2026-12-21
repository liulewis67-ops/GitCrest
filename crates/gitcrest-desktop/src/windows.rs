use std::{
    cell::RefCell,
    collections::HashMap,
    path::{Path, PathBuf},
    rc::Rc,
};

use gitcrest_nshm::{DiffWindowOpenRequest, HostCommand};
use gpui_kit::{
    component::{ActiveTheme, Theme, ThemeMode},
    *,
};
use nsh_platform_gpui::{App as NshApp, AppOptions, AppView, Appearance, AssetBase, Bundle};
use serde_json::{json, Map, Value};

pub fn appearance_for_mode(mode: ThemeMode) -> Appearance {
    if mode.is_dark() {
        Appearance::Dark
    } else {
        Appearance::Light
    }
}

pub fn open_nsh_surface(
    path: &Path,
    params: Map<String, Value>,
    window: &mut Window,
    cx: &mut App,
) -> Entity<AppView> {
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
    view.read(cx).host().set_params(params);

    let appearance = appearance_for_mode(cx.theme().mode);
    view.update(cx, |view, cx| {
        view.set_appearance(appearance, cx);
        view.on_error(|message| log::error!("GitCrest NSH surface error: {message}"));
        view.load(NshApp::Js(bundle));
    });
    view
}

struct DiffWindowEntry {
    handle: AnyWindowHandle,
    view: Entity<AppView>,
}

#[derive(Default)]
pub struct WindowManager {
    main_view: Option<Entity<AppView>>,
    diff_windows: HashMap<String, DiffWindowEntry>,
}

impl WindowManager {
    pub fn set_main_view(&mut self, view: Entity<AppView>) {
        self.main_view = Some(view);
    }

    pub fn prune_closed(&mut self, cx: &App) {
        let open_handles = cx.windows();
        self.diff_windows
            .retain(|_, entry| open_handles.contains(&entry.handle));
    }

    pub fn apply_theme_all(&mut self, dark: bool, cx: &mut App) {
        let mode = if dark {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        };
        Theme::change(mode, None, cx);
        let appearance = appearance_for_mode(mode);
        if let Some(ref main) = self.main_view {
            main.update(cx, |view, cx| view.set_appearance(appearance, cx));
        }
        self.prune_closed(cx);
        for entry in self.diff_windows.values() {
            entry
                .view
                .update(cx, |view, cx| view.set_appearance(appearance, cx));
        }
    }

    pub fn open_or_reuse_diff_window(
        manager: Rc<RefCell<Self>>,
        bundle: PathBuf,
        req: DiffWindowOpenRequest,
        cx: &mut App,
    ) {
        // 1. Reuse existing DiffWindow for the same repoId by pushing a live `diffTab` event.
        {
            let mut mgr = manager.borrow_mut();
            mgr.prune_closed(cx);
            if let Some(entry) = mgr.diff_windows.get(&req.repo_id) {
                let payload = json!({
                    "repoId": req.repo_id,
                    "path": req.path,
                    "scope": req.scope,
                    "commitOid": req.commit_oid,
                    "fromOid": req.from_oid,
                    "toOid": req.to_oid,
                });
                let _ = entry.view.read(cx).host().send("diffTab", payload);
                let handle = entry.handle;
                let _ = handle.update(cx, |_, window, _| {
                    window.activate_window();
                });
                return;
            }
        }

        // 2. Spawn a new lightweight GPUI DiffWindow bound to `DiffReadOnly { repo_id }`.
        let file_label = req
            .path
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("Diff");
        let title = format!("GitCrest Diff — {file_label}");
        let mut params = Map::new();
        params.insert("role".into(), json!("diff"));
        params.insert("repoId".into(), json!(req.repo_id));
        params.insert("path".into(), json!(req.path));
        params.insert("scope".into(), json!(req.scope));
        params.insert("commitOid".into(), json!(req.commit_oid));
        params.insert("fromOid".into(), json!(req.from_oid));
        params.insert("toOid".into(), json!(req.to_oid));

        let repo_id = req.repo_id.clone();
        let window_options = WindowOptions {
            window_bounds: Some(WindowBounds::centered(None, size(px(1160.), px(760.)), cx)),
            titlebar: Some(TitlebarOptions {
                title: Some(title.into()),
                ..Default::default()
            }),
            inactive_frame_interval: None,
            ..Default::default()
        };

        let opening = gpui_kit::open_window(window_options, cx, move |window, cx| {
            let surface = open_nsh_surface(&bundle, params, window, cx);
            window.focus(&surface.focus_handle(cx), cx);
            surface
        });

        let manager_for_task = Rc::clone(&manager);
        cx.spawn(async move |cx| {
            if let Ok((handle, view)) = opening.await {
                let _ = cx.update(|cx| {
                    manager_for_task
                        .borrow_mut()
                        .diff_windows
                        .insert(repo_id, DiffWindowEntry { handle, view });
                    cx.activate(true);
                });
            }
        })
        .detach();
    }
}

pub fn handle_host_command(
    cmd: HostCommand,
    manager: Rc<RefCell<WindowManager>>,
    bundle: PathBuf,
    cx: &mut App,
) {
    match cmd {
        HostCommand::OpenDiffWindow(req) => {
            WindowManager::open_or_reuse_diff_window(manager, bundle, req, cx);
        }
        HostCommand::SetThemeDark(dark) => {
            manager.borrow_mut().apply_theme_all(dark, cx);
        }
        HostCommand::ChooseFolder { title, reply } => {
            let rx = cx.prompt_for_paths(PathPromptOptions {
                files: false,
                directories: true,
                multiple: false,
                prompt: Some(title.into()),
            });
            cx.spawn(async move |_| {
                let selected = rx
                    .await
                    .ok()
                    .and_then(|res| res.ok())
                    .flatten()
                    .and_then(|paths| paths.into_iter().next())
                    .map(|p| p.to_string_lossy().into_owned());
                let _ = reply.send(selected);
            })
            .detach();
        }
        HostCommand::SaveTextFile {
            suggested_name,
            content,
            reply,
        } => {
            let dir = default_save_directory();
            let rx = cx.prompt_for_new_path(&dir, Some(&suggested_name));
            cx.spawn(async move |_| {
                let target = rx.await.ok().and_then(|res| res.ok()).flatten();
                let outcome = match target {
                    Some(path) => std::fs::write(&path, content.as_bytes())
                        .map(|()| Some(path.to_string_lossy().into_owned()))
                        .map_err(|e| format!("Failed to save file: {e}")),
                    None => Ok(None),
                };
                let _ = reply.send(outcome);
            })
            .detach();
        }
        HostCommand::CopyToClipboard(text) => {
            cx.write_to_clipboard(ClipboardItem::new_string(text));
        }
        HostCommand::RevealInFolder(path) => {
            reveal_path_in_os(&path);
        }
        HostCommand::OpenExternalUrl(url) => {
            if url.starts_with("https://") || url.starts_with("http://") {
                cx.open_url(&url);
            }
        }
    }
}

fn default_save_directory() -> PathBuf {
    #[cfg(windows)]
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let downloads = PathBuf::from(&profile).join("Downloads");
        if downloads.is_dir() {
            return downloads;
        }
        return PathBuf::from(profile);
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn reveal_path_in_os(path: &str) {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let normalized = trimmed.replace('/', "\\");
        let _ = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{normalized}"))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .args(["-R", trimmed])
            .spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let parent = Path::new(trimmed)
            .parent()
            .unwrap_or_else(|| Path::new(trimmed));
        let _ = std::process::Command::new("xdg-open").arg(parent).spawn();
    }
}
