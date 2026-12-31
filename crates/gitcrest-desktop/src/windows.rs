use std::{
    cell::RefCell,
    collections::HashMap,
    path::{Path, PathBuf},
    rc::Rc,
};

use gitcrest_core::WindowCapability;
use gitcrest_nshm::{ConflictWindowOpenRequest, DiffWindowOpenRequest, HostCommand};
use gpui_kit::{
    component::{ActiveTheme, Theme, ThemeMode},
    *,
};
use nsh_core::element::EngineContext;
use nsh_platform_gpui::{App as NshApp, AppOptions, AppView, Appearance, AssetBase, Bundle};
use serde_json::{Map, Value, json};

pub fn appearance_for_mode(mode: ThemeMode) -> Appearance {
    if mode.is_dark() {
        Appearance::Dark
    } else {
        Appearance::Light
    }
}

pub fn open_nsh_surface(
    asset_dir: Option<&Path>,
    capability: WindowCapability,
    mut params: Map<String, Value>,
    window: &mut Window,
    cx: &mut App,
) -> Entity<AppView> {
    let sys_appearance = match window.appearance() {
        WindowAppearance::Light | WindowAppearance::VibrantLight => "light",
        _ => "dark",
    };
    params.insert("systemAppearance".into(), json!(sys_appearance));
    params.insert(
        "platform".into(),
        json!(gitcrest_nshm::updater::current_platform_name()),
    );

    // SAFETY: bytecode is compiled by our own `build.rs` from `nsh-app/src/App.tsx`
    // using the exact matching `nsh-js` runtime version and embedded at build time.
    let bundle = unsafe { Bundle::bytecode(crate::EMBEDDED_BUNDLE_BYTES.to_vec()) }
        .with_app_id(Some(crate::EMBEDDED_APP_ID));
    let is_main = matches!(capability, WindowCapability::MainReadWrite);
    if is_main
        && std::env::var_os("GITCREST_TRACE_WORKSPACE").as_deref()
            == Some(std::ffi::OsStr::new("1"))
    {
        params.insert("traceWorkspace".into(), json!(true));
    }
    let options = AppOptions {
        inline_root: true,
        asset_base: asset_dir.map(|dir| AssetBase::Directory(dir.to_path_buf())),
        context: EngineContext::default().with(capability),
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
        if is_main {
            cx.observe_window_activation(window, |view: &mut AppView, window, _cx| {
                if window.is_window_active() {
                    let _ = view.host().send("windowFocused", json!({}));
                }
            })
            .detach();
        }
    });
    view
}

struct WindowEntry {
    handle: AnyWindowHandle,
    view: Entity<AppView>,
}

#[derive(Default)]
pub struct WindowManager {
    pub restart_session: Option<String>,
    main_view: Option<Entity<AppView>>,
    main_handle: Option<AnyWindowHandle>,
    diff_windows: HashMap<String, WindowEntry>,
    pending_diff_windows: HashMap<String, Vec<Value>>,
    conflict_windows: HashMap<(String, String), WindowEntry>,
    pending_conflict_windows: HashMap<(String, String), Vec<Value>>,
}

impl WindowManager {
    pub fn set_main_view(&mut self, view: Entity<AppView>) {
        self.main_view = Some(view);
    }

    pub fn set_main_handle(&mut self, handle: AnyWindowHandle) {
        self.main_handle = Some(handle);
    }

    pub fn prune_closed(&mut self, cx: &App) {
        let open_handles = cx.windows();
        if let Some(handle) = self.main_handle
            && !open_handles.contains(&handle)
        {
            self.main_handle = None;
            self.main_view = None;
        }
        self.diff_windows
            .retain(|_, entry| open_handles.contains(&entry.handle));
        self.conflict_windows
            .retain(|_, entry| open_handles.contains(&entry.handle));
    }

    pub fn apply_theme_all(&mut self, dark: bool, cx: &mut App) {
        self.apply_appearance_all(dark, "", cx);
    }

    pub fn apply_appearance_all(&mut self, dark: bool, payload_json: &str, cx: &mut App) {
        self.prune_closed(cx);
        let mode = if dark {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        };
        Theme::change(mode, None, cx);
        let appearance = appearance_for_mode(mode);
        if let Some(ref main) = self.main_view {
            main.update(cx, |view, cx| view.set_appearance(appearance, cx));
            if !payload_json.is_empty() {
                let _ = main
                    .read(cx)
                    .host()
                    .send("appearanceChanged", json!({ "payloadJson": payload_json }));
            }
        }
        if let Some(handle) = self.main_handle {
            let _ = handle.update(cx, |_, window, _| window.refresh());
        }
        for entry in self.diff_windows.values() {
            entry
                .view
                .update(cx, |view, cx| view.set_appearance(appearance, cx));
            if !payload_json.is_empty() {
                let _ = entry
                    .view
                    .read(cx)
                    .host()
                    .send("appearanceChanged", json!({ "payloadJson": payload_json }));
            }
            let _ = entry.handle.update(cx, |_, window, _| window.refresh());
        }
        for entry in self.conflict_windows.values() {
            entry
                .view
                .update(cx, |view, cx| view.set_appearance(appearance, cx));
            if !payload_json.is_empty() {
                let _ = entry
                    .view
                    .read(cx)
                    .host()
                    .send("appearanceChanged", json!({ "payloadJson": payload_json }));
            }
            let _ = entry.handle.update(cx, |_, window, _| window.refresh());
        }
    }

    pub fn apply_locale_all(&mut self, locale: &str, cx: &mut App) {
        self.prune_closed(cx);
        for entry in self.diff_windows.values() {
            let _ = entry
                .view
                .read(cx)
                .host()
                .send("localeChanged", json!({ "locale": locale }));
            let _ = entry.handle.update(cx, |_, window, _| window.refresh());
        }
        for entry in self.conflict_windows.values() {
            let _ = entry
                .view
                .read(cx)
                .host()
                .send("localeChanged", json!({ "locale": locale }));
            let _ = entry.handle.update(cx, |_, window, _| window.refresh());
        }
    }

    pub fn focus_or_reopen_main_window(
        manager: Rc<RefCell<Self>>,
        asset_dir: Option<PathBuf>,
        event_name: &'static str,
        payload: Value,
        cx: &mut App,
    ) {
        {
            let mut mgr = manager.borrow_mut();
            mgr.prune_closed(cx);
            if let (Some(main), Some(handle)) = (mgr.main_view.clone(), mgr.main_handle) {
                let _ = main.read(cx).host().send(event_name, payload);
                let _ = handle.update(cx, |_, window, _| {
                    window.activate_window();
                });
                cx.activate(true);
                return;
            }
        }

        // Main window was closed while a secondary window remained open: recreate it cleanly.
        let window_options = WindowOptions {
            window_bounds: Some(WindowBounds::centered(None, size(px(1240.), px(760.)), cx)),
            window_min_size: Some(size(px(900.), px(600.))),
            titlebar: Some(nsh_platform_gpui::titlebar_options("GitCrest")),
            app_owns_titlebar_drag: true,
            inactive_frame_interval: None,
            ..Default::default()
        };
        let mut main_params = Map::new();
        main_params.insert("role".into(), json!("main"));
        let manager_for_open = Rc::clone(&manager);
        let opening = cx.open_window(window_options, move |window, cx| {
            let surface = open_nsh_surface(
                asset_dir.as_deref(),
                WindowCapability::MainReadWrite,
                main_params,
                window,
                cx,
            );
            manager_for_open.borrow_mut().set_main_view(surface.clone());
            window.focus(&surface.focus_handle(cx), cx);
            surface
        });

        let manager_for_task = Rc::clone(&manager);
        cx.spawn(async move |cx| {
            if let Ok(handle) = opening.await {
                cx.update(|cx| {
                    let mut mgr = manager_for_task.borrow_mut();
                    mgr.set_main_handle(handle.into());
                    if let Some(ref main) = mgr.main_view {
                        let _ = main.read(cx).host().send(event_name, payload);
                    }
                    cx.activate(true);
                });
            }
        })
        .detach();
    }

    pub fn open_or_reuse_diff_window(
        manager: Rc<RefCell<Self>>,
        asset_dir: Option<PathBuf>,
        req: DiffWindowOpenRequest,
        cx: &mut App,
    ) {
        // 1. Reuse existing DiffWindow for the same repoId by pushing a live `diffTab` event,
        //    or coalesce onto an in-flight window open to prevent duplicate OS windows.
        let tab_payload = json!({
            "repoId": req.repo_id,
            "path": req.path,
            "scope": req.scope,
            "commitOid": req.commit_oid,
            "fromOid": req.from_oid,
            "toOid": req.to_oid,
        });
        {
            let mut mgr = manager.borrow_mut();
            mgr.prune_closed(cx);
            if let Some(entry) = mgr.diff_windows.get(&req.repo_id) {
                let _ = entry.view.read(cx).host().send("diffTab", tab_payload);
                let handle = entry.handle;
                let _ = handle.update(cx, |_, window, _| {
                    window.activate_window();
                });
                return;
            }
            if let Some(queued) = mgr.pending_diff_windows.get_mut(&req.repo_id) {
                queued.push(tab_payload);
                return;
            }
            mgr.pending_diff_windows
                .insert(req.repo_id.clone(), Vec::new());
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
            window_min_size: Some(size(px(760.), px(520.))),
            titlebar: Some(nsh_platform_gpui::titlebar_options(&title)),
            app_owns_titlebar_drag: true,
            inactive_frame_interval: None,
            ..Default::default()
        };

        let diff_capability = WindowCapability::DiffReadOnly {
            repo_id: repo_id.clone(),
        };
        let opening = cx.open_window(window_options, move |window, cx| {
            let surface =
                open_nsh_surface(asset_dir.as_deref(), diff_capability, params, window, cx);
            window.focus(&surface.focus_handle(cx), cx);
            surface
        });

        let manager_for_task = Rc::clone(&manager);
        cx.spawn(async move |cx| {
            let opened = opening.await;
            cx.update(|cx| {
                let queued = manager_for_task
                    .borrow_mut()
                    .pending_diff_windows
                    .remove(&repo_id)
                    .unwrap_or_default();
                if let Ok(handle) = opened
                    && let Ok(view) = handle.entity(cx)
                {
                    for payload in queued {
                        let _ = view.read(cx).host().send("diffTab", payload);
                    }
                    manager_for_task.borrow_mut().diff_windows.insert(
                        repo_id,
                        WindowEntry {
                            handle: handle.into(),
                            view,
                        },
                    );
                    cx.activate(true);
                }
            });
        })
        .detach();
    }

    pub fn open_or_reuse_conflict_window(
        manager: Rc<RefCell<Self>>,
        asset_dir: Option<PathBuf>,
        req: ConflictWindowOpenRequest,
        cx: &mut App,
    ) {
        let key = (req.repo_id.clone(), req.task_id.clone());
        let file_payload = json!({
            "repoId": req.repo_id,
            "taskId": req.task_id,
            "path": req.path,
        });
        {
            let mut mgr = manager.borrow_mut();
            mgr.prune_closed(cx);
            if let Some(entry) = mgr.conflict_windows.get(&key) {
                let _ = entry
                    .view
                    .read(cx)
                    .host()
                    .send("conflictFile", file_payload);
                let handle = entry.handle;
                let _ = handle.update(cx, |_, window, _| {
                    window.activate_window();
                });
                return;
            }
            if let Some(queued) = mgr.pending_conflict_windows.get_mut(&key) {
                queued.push(file_payload);
                return;
            }
            mgr.pending_conflict_windows.insert(key.clone(), Vec::new());
        }

        let title = if req.path.is_empty() {
            "GitCrest Conflict Resolver".to_owned()
        } else {
            let file_label = req.path.rsplit('/').next().unwrap_or(&req.path);
            format!("GitCrest Conflicts — {file_label}")
        };
        let mut params = Map::new();
        params.insert("role".into(), json!("conflict"));
        params.insert("repoId".into(), json!(req.repo_id));
        params.insert("taskId".into(), json!(req.task_id));
        params.insert("path".into(), json!(req.path));

        let window_options = WindowOptions {
            window_bounds: Some(WindowBounds::centered(None, size(px(1280.), px(820.)), cx)),
            window_min_size: Some(size(px(860.), px(560.))),
            titlebar: Some(nsh_platform_gpui::titlebar_options(&title)),
            app_owns_titlebar_drag: true,
            inactive_frame_interval: None,
            ..Default::default()
        };

        let conflict_capability = WindowCapability::ConflictSession {
            repo_id: req.repo_id.clone(),
            task_id: req.task_id.clone(),
        };
        let opening = cx.open_window(window_options, move |window, cx| {
            let surface = open_nsh_surface(
                asset_dir.as_deref(),
                conflict_capability,
                params,
                window,
                cx,
            );
            window.focus(&surface.focus_handle(cx), cx);
            surface
        });

        let manager_for_task = Rc::clone(&manager);
        cx.spawn(async move |cx| {
            let opened = opening.await;
            cx.update(|cx| {
                let queued = manager_for_task
                    .borrow_mut()
                    .pending_conflict_windows
                    .remove(&key);
                if let Ok(handle) = opened
                    && let Ok(view) = handle.entity(cx)
                {
                    let Some(queued) = queued else {
                        // A CloseConflictWindow arrived while this window was still opening.
                        let _ = handle.update(cx, |_, window, _| {
                            window.remove_window();
                        });
                        return;
                    };
                    for payload in queued {
                        let _ = view.read(cx).host().send("conflictFile", payload);
                    }
                    manager_for_task.borrow_mut().conflict_windows.insert(
                        key,
                        WindowEntry {
                            handle: handle.into(),
                            view,
                        },
                    );
                    cx.activate(true);
                }
            });
        })
        .detach();
    }

    pub fn close_conflict_window(&mut self, repo_id: &str, task_id: &str, cx: &mut App) {
        self.prune_closed(cx);
        let key = (repo_id.to_owned(), task_id.to_owned());
        self.pending_conflict_windows.remove(&key);
        if let Some(entry) = self.conflict_windows.remove(&key) {
            let _ = entry.handle.update(cx, |_, window, _| {
                window.remove_window();
            });
        }
        if let Some(ref main) = self.main_view {
            let _ = main.read(cx).host().send(
                "tasksChanged",
                json!({ "repoId": repo_id, "taskId": task_id }),
            );
        }
    }
}

pub fn handle_host_command(
    cmd: HostCommand,
    manager: Rc<RefCell<WindowManager>>,
    asset_dir: Option<PathBuf>,
    cx: &mut App,
) {
    match cmd {
        HostCommand::RestartAfterUpdate {
            session,
            engine,
            reply,
        } => {
            let mgr = manager.borrow();
            let Some(main) = mgr.main_handle.filter(|w| {
                cx.windows().as_slice() == [*w]
                    && mgr.pending_conflict_windows.is_empty()
                    && mgr.pending_diff_windows.is_empty()
            }) else {
                let _ = reply.send(Err("UPDATE_WINDOWS_OPEN".into()));
                return;
            };
            drop(mgr);
            let result = main.update(cx, |_, window, _| {
                if !engine.prepare_update_restart() {
                    return Err("UPDATE_TASKS_ACTIVE".to_owned());
                }
                manager.borrow_mut().restart_session = Some(session);
                window.remove_window();
                Ok(true)
            });
            let _ = reply.send(result.unwrap_or_else(|e| Err(e.to_string())));
        }
        HostCommand::OpenDiffWindow(req) => {
            WindowManager::open_or_reuse_diff_window(manager, asset_dir, req, cx);
        }
        HostCommand::OpenConflictWindow(req) => {
            WindowManager::open_or_reuse_conflict_window(manager, asset_dir, req, cx);
        }
        HostCommand::CloseConflictWindow { repo_id, task_id } => {
            manager
                .borrow_mut()
                .close_conflict_window(&repo_id, &task_id, cx);
        }
        HostCommand::FocusMainWindow { open_repo_path } => {
            WindowManager::focus_or_reopen_main_window(
                manager,
                asset_dir,
                "secondInstance",
                json!({ "repoPath": open_repo_path.unwrap_or_default() }),
                cx,
            );
        }
        HostCommand::ReturnToTaskCenter { repo_id, task_id } => {
            WindowManager::focus_or_reopen_main_window(
                manager,
                asset_dir,
                "returnToTaskCenter",
                json!({ "repoId": repo_id, "taskId": task_id }),
                cx,
            );
        }
        HostCommand::SetThemeDark(dark) => {
            manager.borrow_mut().apply_theme_all(dark, cx);
        }
        HostCommand::SyncAppearance { dark, payload_json } => {
            manager
                .borrow_mut()
                .apply_appearance_all(dark, &payload_json, cx);
        }
        HostCommand::SyncLocale(locale) => {
            manager.borrow_mut().apply_locale_all(&locale, cx);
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
        HostCommand::LaunchExternalTool {
            command,
            target_path,
        } => {
            launch_external_tool(&command, &target_path);
        }
    }
}

fn launch_external_tool(command: &str, target_path: &str) {
    let cmd_trimmed = command.trim();
    let target_trimmed = target_path.trim();
    if cmd_trimmed.is_empty() || target_trimmed.is_empty() {
        return;
    }

    // Parse simple whitespace-separated args while honoring double-quoted paths.
    let mut parts: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    for ch in cmd_trimmed.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    parts.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    let Some((program, extra_args)) = parts.split_first() else {
        return;
    };

    let target = Path::new(target_trimmed);
    let working_dir = if target.is_dir() {
        target.to_path_buf()
    } else {
        target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(target)
            .to_path_buf()
    };

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        let normalized_target = target_trimmed.replace('/', "\\");
        let bin_name = Path::new(program)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(program)
            .to_ascii_lowercase();
        let is_terminal = matches!(
            bin_name.as_str(),
            "wt" | "wt.exe"
                | "pwsh"
                | "pwsh.exe"
                | "powershell"
                | "powershell.exe"
                | "cmd"
                | "cmd.exe"
        );
        let mut proc = if is_terminal {
            let mut c = std::process::Command::new(program);
            c.args(extra_args);
            if bin_name.starts_with("wt") && extra_args.is_empty() {
                c.args(["-d", &working_dir.to_string_lossy()]);
            } else {
                c.creation_flags(CREATE_NEW_CONSOLE);
                c.current_dir(&working_dir);
            }
            c
        } else {
            let resolved = resolve_windows_program(program);
            let is_batch_shim = resolved
                .as_deref()
                .and_then(|p| p.extension())
                .and_then(|e| e.to_str())
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
                });
            if is_batch_shim {
                let batch_path = resolved.as_deref().unwrap_or_else(|| Path::new(program));
                let Some(cmdline) =
                    build_safe_cmd_command_line(batch_path, extra_args, &normalized_target)
                else {
                    log::warn!(
                        "Refused to launch batch shim '{cmd_trimmed}' for '{target_trimmed}': unsafe characters in path or arguments; configure an .exe editor path instead"
                    );
                    return;
                };
                let mut c = std::process::Command::new("cmd.exe");
                c.creation_flags(CREATE_NO_WINDOW);
                c.args(["/d", "/s", "/c"]);
                c.raw_arg(cmdline);
                c.current_dir(&working_dir);
                c
            } else {
                let mut c = match resolved {
                    Some(path) => std::process::Command::new(path),
                    None => std::process::Command::new(program),
                };
                c.args(extra_args);
                c.arg(&normalized_target);
                c.current_dir(&working_dir);
                c
            }
        };
        if let Err(err) = proc.spawn() {
            log::warn!(
                "Failed to launch external tool '{cmd_trimmed}' for '{target_trimmed}': {err}"
            );
        }
    }
    #[cfg(target_os = "macos")]
    {
        let bin_name = Path::new(program)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(program)
            .to_ascii_lowercase();
        let mut proc = if matches!(bin_name.as_str(), "terminal" | "iterm" | "iterm2" | "warp") {
            let app_name = if bin_name == "iterm2" {
                "iTerm"
            } else {
                program
            };
            let mut c = std::process::Command::new("open");
            c.args(["-a", app_name]).arg(&working_dir);
            c
        } else {
            let mut c = std::process::Command::new(program);
            c.args(extra_args)
                .arg(target_trimmed)
                .current_dir(&working_dir);
            c
        };
        if let Err(err) = proc.spawn() {
            log::warn!(
                "Failed to launch external tool '{cmd_trimmed}' for '{target_trimmed}': {err}"
            );
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let bin_name = Path::new(program)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(program)
            .to_ascii_lowercase();
        let is_terminal = matches!(
            bin_name.as_str(),
            "x-terminal-emulator"
                | "gnome-terminal"
                | "konsole"
                | "kitty"
                | "alacritty"
                | "xterm"
                | "wezterm"
                | "foot"
                | "tilix"
                | "xfce4-terminal"
                | "mate-terminal"
                | "lxterminal"
                | "terminator"
                | "urxvt"
                | "st"
        );
        let mut proc = std::process::Command::new(program);
        proc.args(extra_args).current_dir(&working_dir);
        if !is_terminal {
            proc.arg(target_trimmed);
        }
        if let Err(err) = proc.spawn() {
            log::warn!(
                "Failed to launch external tool '{cmd_trimmed}' for '{target_trimmed}': {err}"
            );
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
        let p = Path::new(trimmed);
        let target_dir = if p.is_dir() {
            p
        } else {
            p.parent().unwrap_or(p)
        };
        let _ = std::process::Command::new("xdg-open")
            .arg(target_dir)
            .spawn();
    }
}

#[cfg(windows)]
fn resolve_windows_program(program: &str) -> Option<PathBuf> {
    let raw = Path::new(program);
    let pathext_raw = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_owned());
    let exts: Vec<String> = pathext_raw
        .split(';')
        .map(str::trim)
        .filter(|ext| !ext.is_empty())
        .map(|ext| {
            if ext.starts_with('.') {
                ext.to_owned()
            } else {
                format!(".{ext}")
            }
        })
        .collect();

    let probe_candidate = |base: PathBuf| -> Option<PathBuf> {
        if base.is_file() {
            return Some(base);
        }
        if base.extension().is_none() {
            for ext in &exts {
                let mut with_ext = base.as_os_str().to_os_string();
                with_ext.push(ext);
                let candidate = PathBuf::from(with_ext);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        None
    };

    if program.contains('\\') || program.contains('/') || raw.is_absolute() {
        return probe_candidate(raw.to_path_buf());
    }
    let path_env = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_env) {
        if let Some(found) = probe_candidate(dir.join(program)) {
            return Some(found);
        }
    }
    None
}

/// Build an argument string for `cmd.exe /d /s /c <raw_arg>` when launching a `.cmd`/`.bat` shim.
/// Rejects characters that can break out of double quotes or trigger `cmd.exe` batch expansion
/// (`\0`, `\r`, `\n`, `"`, `%`) so untrusted repository paths cannot inject commands.
#[cfg(windows)]
fn build_safe_cmd_command_line(
    batch_path: &Path,
    extra_args: &[String],
    target: &str,
) -> Option<String> {
    let is_safe_token = |s: &str| {
        !s.is_empty()
            && !s
                .chars()
                .any(|c| matches!(c, '\0' | '\r' | '\n' | '"' | '%'))
    };
    let batch_str = batch_path.to_str()?;
    if !is_safe_token(batch_str) || !is_safe_token(target) {
        return None;
    }
    for arg in extra_args {
        if !is_safe_token(arg) {
            return None;
        }
    }
    let mut inner = String::new();
    inner.push('"');
    inner.push_str(batch_str);
    inner.push('"');
    for arg in extra_args {
        inner.push(' ');
        inner.push('"');
        inner.push_str(arg);
        inner.push('"');
    }
    inner.push(' ');
    inner.push('"');
    inner.push_str(target);
    inner.push('"');
    // Wrap the entire command in one outer quote pair so `cmd.exe /s /c` strips only that pair.
    Some(format!("\"{inner}\""))
}

#[cfg(all(test, windows))]
mod windows_launch_tests {
    use std::path::Path;

    use super::build_safe_cmd_command_line;

    #[test]
    fn build_safe_cmd_command_line_wraps_spaces_and_metacharacters_safely() {
        let cmdline = build_safe_cmd_command_line(
            Path::new(r"C:\Program Files\VS Code\bin\code.cmd"),
            &["--reuse-window".to_owned()],
            r"E:\work\repo & calc\src (1)\app.ts",
        )
        .expect("path without quotes or percent should succeed");
        assert_eq!(
            cmdline,
            r#"""C:\Program Files\VS Code\bin\code.cmd" "--reuse-window" "E:\work\repo & calc\src (1)\app.ts"""#
        );
    }

    #[test]
    fn build_safe_cmd_command_line_rejects_injection_characters() {
        let shim = Path::new(r"C:\tools\code.cmd");
        assert!(build_safe_cmd_command_line(shim, &[], "a\" & calc").is_none());
        assert!(build_safe_cmd_command_line(shim, &[], "%COMSPEC%").is_none());
        assert!(build_safe_cmd_command_line(shim, &[], "ok\ncalc").is_none());
        assert!(build_safe_cmd_command_line(shim, &["bad\rarg".to_owned()], "ok").is_none());
    }
}
