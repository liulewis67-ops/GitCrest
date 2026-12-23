// GitCrest NSH Desktop Shell faithfully aligned to v0.1.13 UI/UX:
// 40px AppTitlebar + 44px WorkspaceToolbar + OperationRecovery/Detached Banners
// + strictly two repository views (Changes & History) + WelcomePage + SettingsPage + Task Center.

import { effect, host, mount, Scroll, signal, Text, View } from "nsh";
import { fileUriToLocalPath, GitCrest, NativeLogConsole } from "./api/native";
import {
  Badge,
  Button,
  Dialog,
  groupMenuItems,
  Icon,
  IconButton,
  ShortcutRecorder,
  TitlebarOverlays,
  ToastHost,
  type MenuActionItem,
} from "./components";
import { t, uiText } from "./domain/i18n";
import { shortcutActions } from "./domain/shortcuts";
import { ChangesWorkbench } from "./features/changes/ChangesWorkbench";
import { ConflictWindowApp, type ConflictWindowParams } from "./features/conflicts/ConflictWindowApp";
import { Phase3Dialogs } from "./features/dialogs/Phase3Dialogs";
import { Phase4Dialogs } from "./features/dialogs/Phase4Dialogs";
import { DiffWindowApp, type DiffWindowParams } from "./features/diff/DiffWindowApp";
import { HistoryWorkbench } from "./features/history/HistoryWorkbench";
import { buildCommitActionItems } from "./features/history/commitMenuItems";
import { OperationRecoveryBanner } from "./features/operations/OperationRecoveryBanner";
import { SettingsPage } from "./features/settings/SettingsPage";
import { AppTitlebar } from "./features/titlebar/AppTitlebar";
import { CommandPalette } from "./features/titlebar/CommandPalette";
import { QuickGuideAndBranchDialogs } from "./features/titlebar/QuickGuideAndBranchDialogs";
import {
  promptAndInitializeRepository,
  promptAndOpenLocalRepository,
  registerGlobalShortcuts,
} from "./features/titlebar/useGlobalShortcuts";
import { WelcomePage } from "./features/welcome/WelcomePage";
import { WorkspaceToolbar } from "./features/workspace/WorkspaceToolbar";
import { ToolbarPickers } from "./features/workspace/ToolbarPickers";
import {
  activateRepoTab,
  activeDialog,
  activePage,
  activeRepoId,
  activeRepository,
  closeDialog,
  closeFloatingCommitMenu,
  closeFloatingContextMenu,
  closeToolbarPicker,
  commandPaletteOpen,
  desktopState,
  floatingCommitMenu,
  floatingContextMenu,
  focusMode,
  getOrCreateRepoScope,
  highlightedTaskId,
  isOpeningRepository,
  newRepoMenuOpen,
  openDialog,
  openPopoverCount,
  openRepoIds,
  openRepository,
  openTaskCenterForTask,
  pushNotice,
  quickSettingsOpen,
  refreshAiConfigured,
  refreshCatalog,
  refreshTasks,
  resetShortcutBindings,
  setActivePage,
  taskDrawerOpen,
  tasks,
  toggleTaskDrawer,
  toolbarPicker,
  windowBounds,
  type WorkspaceMode,
} from "./stores";
import { initAppearance } from "./theme/appearanceStore";
import { palette } from "./theme/tokens";

function MainWindowApp() {
  const dragOver = signal(false);
  const fallbackMode = signal<WorkspaceMode>("changes");
  const selectedTaskId = signal<string | null>(null);
  const taskLogRevision = signal(1);
  const expandedCommitMenuGroups = signal<Record<string, boolean>>({});
  const expandedContextMenuGroups = signal<Record<string, boolean>>({});

  effect(() => {
    // Reset folded groups whenever the floating commit menu opens for another commit or closes.
    floatingCommitMenu();
    expandedCommitMenuGroups.set({});
  });

  effect(() => {
    floatingContextMenu();
    expandedContextMenuGroups.set({});
  });

  // Sync overlay-active state to hosted GPUI native views (NativeDiffView / NativeCommitGraph)
  // so popovers, menus, command palette, and dialogs painted over them always receive clicks.
  effect(() => {
    const active =
      quickSettingsOpen() ||
      newRepoMenuOpen() ||
      commandPaletteOpen() ||
      activeDialog() !== null ||
      taskDrawerOpen() ||
      floatingCommitMenu() !== null ||
      floatingContextMenu() !== null ||
      toolbarPicker() !== null ||
      openPopoverCount() > 0;
    try {
      GitCrest.setOverlayActive(active);
    } catch {
      // Ignore if native bridge is not initialized yet
    }
  });

  // Listen for "Return to Task Center" events pushed from standalone ConflictWindow.
  host.on("returnToTaskCenter", (payload: unknown) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    const tid = String(p.taskId ?? "");
    const rid = String(p.repoId ?? "");
    if (rid && openRepoIds().includes(rid)) {
      activateRepoTab(rid);
    }
    if (tid) {
      selectedTaskId.set(tid);
    }
    openTaskCenterForTask(tid || null);
    void refreshTasks();
  });

  effect(() => {
    const tid = highlightedTaskId() || selectedTaskId();
    if (!taskDrawerOpen() || !tid) return;
    const task = tasks().find((item) => item.taskId === tid);
    if (!task) return;
    const lines =
      task.logs && task.logs.length > 0
        ? task.logs
        : [
            `[${task.status}] ${task.operation} — ${task.phase}`,
            ...(task.message ? [task.message] : []),
          ];
    const rev = GitCrest.setLogConsole(`task:${task.taskId}`, `${task.operation} (${task.status})`, lines);
    queueMicrotask(() => taskLogRevision.set(rev));
  });

  // Start on WelcomePage when no repository is currently open.
  if (!activeRepoId() && !desktopState().repoId) {
    setActivePage("welcome");
  }

  // Hydrate catalog, AI provider state & background tasks asynchronously after mount.
  void refreshCatalog();
  void refreshTasks();
  void refreshAiConfigured();

  // If the binary was launched with a CLI repository path, auto-attach it ONCE outside any reactive `effect()`.
  let cliRepoAttached = false;
  function attachCliRepoOnce(cliRepoId: string) {
    if (cliRepoAttached || !cliRepoId || isOpeningRepository()) return;
    if (openRepoIds().includes(cliRepoId)) {
      cliRepoAttached = true;
      return;
    }
    cliRepoAttached = true;
    activateRepoTab(cliRepoId);
    const scope = getOrCreateRepoScope(cliRepoId);
    scope.statusSummary.set(GitCrest.statusSummary(cliRepoId));
    scope.syncViewport();
    void refreshCatalog();
    void scope.refreshBranches();
    const firstFile = scope.visibleStatusRows().find((r) => r.kind === "file");
    if (firstFile) {
      const openScope = firstFile.staged && !firstFile.unstaged ? "index" : "workingTree";
      void scope.openFileDiff(firstFile.path, openScope);
    }
  }
  if (desktopState().repoId) {
    attachCliRepoOnce(desktopState().repoId);
  } else {
    const stopCliWatch = GitCrest.on("change", (next) => {
      if (cliRepoAttached || openRepoIds().length > 0 || isOpeningRepository()) {
        stopCliWatch();
        return;
      }
      if (next.repoId) {
        stopCliWatch();
        attachCliRepoOnce(next.repoId);
      }
    });
  }

  const currentScope = () => {
    const id = activeRepoId();
    return id ? getOrCreateRepoScope(id) : null;
  };

  const activeMode = (): WorkspaceMode => {
    const scope = currentScope();
    const m = scope ? scope.mode() : fallbackMode();
    return m === "history" ? "history" : "changes";
  };

  function setActiveMode(next: WorkspaceMode) {
    closeFloatingCommitMenu();
    closeToolbarPicker();
    const normalized: WorkspaceMode = next === "history" ? "history" : "changes";
    const scope = currentScope();
    if (scope) {
      scope.mode.set(normalized);
      if (normalized === "history") {
        if (!scope.graphId()) void scope.loadHistory(0, 100);
        void scope.refreshWorktrees();
        void scope.refreshTags();
        void scope.refreshSubmodules();
      }
    } else {
      fallbackMode.set(normalized);
    }
  }

  // Wire global native `nsh/keymap` shortcuts.
  registerGlobalShortcuts({
    setActiveMode,
    openLocalFolder: () => void promptAndOpenLocalRepository(),
    initLocalFolder: () => void promptAndInitializeRepository(),
  });

  async function handleFileDrop(payload: { files?: string[] } | string[]) {
    dragOver.set(false);
    const uris = Array.isArray(payload) ? payload : (payload?.files ?? []);
    const first = uris[0];
    if (!first) return;
    const localPath = fileUriToLocalPath(first);
    if (!localPath) return;
    pushNotice("info", uiText("正在打开拖入的文件夹…", "Opening dropped folder…"), localPath);
    await openRepository(localPath);
  }

  return (
    <View
      onLayout={(ev: { bounds?: { width: number; height: number } }) => {
        const w = ev?.bounds?.width;
        const h = ev?.bounds?.height;
        if (w && h && w > 0 && h > 0) {
          windowBounds.set({ width: w, height: h });
        }
      }}
      onFileDragEnter={() => dragOver.set(true)}
      onFileDragLeave={() => dragOver.set(false)}
      onFileDrop={(ev: { files?: string[] } | string[]) => void handleFileDrop(ev)}
      class={`relative w-full h-full flex-1 flex-col min-h-0 ${palette().canvas} ${palette().text}`}
    >
      {/* 1. 40px Application Titlebar (v0.1.13) */}
      <AppTitlebar
        onOpenLocalFolder={() => void promptAndOpenLocalRepository()}
        onInitLocalFolder={() => void promptAndInitializeRepository()}
      />

      {/* 2. 44px Workspace Toolbar (shown in Workspace when not in Focus mode) */}
      {() =>
        activePage() === "workspace" ? (
          <WorkspaceToolbar
            scope={currentScope()}
            activeMode={activeMode}
            onChangeMode={setActiveMode}
          />
        ) : null
      }

      {/* 2b. Active Conflict & Durable Operation Recovery Banner */}
      {() => (activePage() === "workspace" ? <OperationRecoveryBanner /> : null)}

      {/* 2c. Detached HEAD subtle banner in Changes mode (v0.1.13 WorkspacePage) */}
      {() => {
        if (activePage() !== "workspace" || focusMode() || activeMode() !== "changes") return null;
        const repo = activeRepository();
        if (!repo || !repo.detached || repo.state !== "normal") return null;
        return (
          <View
            class={`flex-row items-center justify-between gap-3 px-4 py-1.5 border-b ${palette().warningBorder} ${palette().warningBg}`}
          >
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <Text class={`text-[13px] font-semibold ${palette().warningText}`}>
                {() => t("state.detached", { oid: repo.head ? repo.head.slice(0, 7) : "" })}
              </Text>
              <Text class={`text-[13px] truncate ${palette().textSecondary}`}>
                {() => t("state.detachedHint")}
              </Text>
            </View>
            <Button
              label={() => t("state.createBranch")}
              size="xs"
              variant="secondary"
              onPress={() =>
                openDialog({ kind: "createBranch", repoId: repo.repoId, startPoint: repo.head })
              }
            />
          </View>
        );
      }}

      {/* 3. Main Content Surface */}
      <View class="flex-1 flex-row min-h-0 min-w-0">
        {() => {
          if (activePage() === "welcome") {
            return (
              <WelcomePage
                onOpenLocalFolder={() => void promptAndOpenLocalRepository()}
                onInitLocalFolder={() => void promptAndInitializeRepository()}
              />
            );
          }

          if (activePage() === "settings") {
            return <SettingsPage />;
          }

          const scope = currentScope();
          if (!scope) {
            return (
              <View class="flex-1 items-center justify-center p-6 flex-col gap-2">
                <Text class={`text-[14px] font-semibold ${palette().text}`}>
                  {() => t("main.graphStartsHere")}
                </Text>
                <Text class={`text-[13px] ${palette().textMuted}`}>
                  {() => t("main.openToExplore")}
                </Text>
                <View class="mt-2">
                  <Button
                    label={() => t("main.openRepository")}
                    rightIcon="arrowRight"
                    variant="secondary"
                    size="md"
                    onPress={() => void promptAndOpenLocalRepository()}
                  />
                </View>
              </View>
            );
          }

          if (activeMode() === "history") {
            return <HistoryWorkbench scope={scope} />;
          }

          return <ChangesWorkbench scope={scope} />;
        }}
      </View>

      {/* Drag-and-Drop Repository Overlay (v0.1.13 `.folderDropOverlay`) */}
      {() =>
        dragOver() ? (
          <View
            class={`absolute inset-0 z-50 items-center justify-center border-2 border-dashed ${palette().accentBorder} ${palette().accentSoftBg}`}
          >
            <View
              class={`px-6 py-4 rounded-[6px] border ${palette().borderStrong} ${palette().surfaceRaised} shadow-xl items-center gap-1`}
            >
              <Text class={`text-[14px] font-semibold ${palette().text}`}>
                {() => uiText("松开以打开 Git 仓库文件夹", "Drop Git repository folder to open")}
              </Text>
              <Text class={`text-[12px] ${palette().textSecondary}`}>
                {() => uiText("将在新的仓库标签页中打开", "Release to open in a new repository tab")}
              </Text>
            </View>
          </View>
        ) : null
      }

      {/* Root-level Titlebar Popover Overlays (Quick Settings & New Repository Menu) */}
      <TitlebarOverlays
        onOpenLocalFolder={() => void promptAndOpenLocalRepository()}
        onInitLocalFolder={() => void promptAndInitializeRepository()}
        onOpenSettings={() =>
          setActivePage(
            activePage() === "settings"
              ? activeRepository()
                ? "workspace"
                : "welcome"
              : "settings",
          )
        }
      />

      {/* Command Palette */}
      <CommandPalette
        setActiveMode={setActiveMode}
        onOpenLocalFolder={() => void promptAndOpenLocalRepository()}
        onInitLocalFolder={() => void promptAndInitializeRepository()}
      />

      {/* Branch Switcher & Quick Guide Dialogs */}
      <QuickGuideAndBranchDialogs />

      {/* Repository / Changes / History / Workflow / Remote / Clone Dialogs */}
      <Phase3Dialogs />
      <Phase4Dialogs />

      {/* Keyboard Shortcuts Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "shortcuts"}
        title={() => t("settings.shortcuts")}
        subtitle={() => t("settings.shortcutsHelp")}
        widthClass="w-[540px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              label={() => t("settings.restoreDefaults")}
              variant="ghost"
              size="sm"
              onPress={resetShortcutBindings}
            />
            <Button
              label={() => t("common.close")}
              variant="primary"
              size="sm"
              onPress={closeDialog}
            />
          </View>
        }
      >
        <Scroll class="max-h-80">
          <View class="flex-col gap-1.5">
            {shortcutActions.map((item) => (
              <ShortcutRecorder action={item.id} label={t(item.labelKey)} />
            ))}
          </View>
        </Scroll>
      </Dialog>

      {/* Task Center Dialog (v0.1.13 `.taskCenter` + `.taskLedger` + NativeLogConsole) */}
      <Dialog
        open={() => taskDrawerOpen()}
        title={() => t("titlebar.tasks")}
        widthClass="w-[740px]"
        onClose={() => toggleTaskDrawer(false)}
        footer={
          <Button
            label={() => t("common.close")}
            variant="secondary"
            size="sm"
            onPress={() => toggleTaskDrawer(false)}
          />
        }
      >
        <View class="flex-col gap-3">
          <Scroll class="max-h-60">
            {() => {
              const list = tasks();
              if (list.length === 0) {
                return (
                  <View
                    class={`py-9 px-4 rounded-[8px] border border-dashed ${palette().border} ${palette().surfaceRaised} items-center`}
                  >
                    <Text class={`text-[13px] ${palette().textMuted}`}>
                      {() => uiText("暂无后台 Git 任务。", "No background Git tasks yet.")}
                    </Text>
                  </View>
                );
              }
              return (
                <View
                  class={`rounded-[8px] border ${palette().border} ${palette().surfaceRaised} overflow-hidden flex-col`}
                >
                  {list.map((task, idx) => {
                    const isSelected = (selectedTaskId() || highlightedTaskId()) === task.taskId;
                    const glyph =
                      task.status === "succeeded"
                        ? "circleCheck"
                        : task.status === "failed"
                          ? "error"
                          : task.status === "waitingForInput"
                            ? "warning"
                            : "circle";
                    const glyphTone =
                      task.status === "succeeded"
                        ? "success"
                        : task.status === "failed"
                          ? "danger"
                          : task.status === "waitingForInput"
                            ? "warning"
                            : task.status === "running"
                              ? "accentStrong"
                              : "muted";
                    return (
                      <View
                        onPress={() => {
                          selectedTaskId.set(task.taskId);
                          highlightedTaskId.set(task.taskId);
                        }}
                        class={`flex-row items-center justify-between px-3.5 py-2.5 cursor-pointer gap-2.5 ${
                          idx > 0 ? `border-t ${palette().border}` : ""
                        } ${isSelected ? palette().accentSoftBg : palette().hoverSoft}`}
                      >
                        <View class="flex-row items-start gap-2.5 flex-1 min-w-0">
                          <View class="pt-0.5">
                            <Icon name={glyph} size={14} tone={glyphTone} />
                          </View>
                          <View class="flex-col gap-0.5 flex-1 min-w-0">
                            <Text class={`text-[13px] font-semibold ${palette().text}`}>
                              {task.operation}
                            </Text>
                            <Text class={`text-[12px] truncate ${palette().textSecondary}`}>
                              {task.message || task.phase}
                            </Text>
                          </View>
                        </View>
                        <View class="flex-row items-center gap-2">
                          {task.status === "waitingForInput" && task.repoId ? (
                            <Button
                              label={() => t("cf.title")}
                              icon="external"
                              size="xs"
                              variant="primary"
                              onPress={() => {
                                GitCrest.openConflictWindow(task.repoId, task.taskId, "");
                                toggleTaskDrawer(false);
                              }}
                            />
                          ) : null}
                          {task.status === "queued" || task.status === "running" ? (
                            <Button
                              label={() => uiText("取消", "Cancel")}
                              size="xs"
                              variant="danger"
                              onPress={() =>
                                void GitCrest.cancelTask(task.taskId).then(() => refreshTasks())
                              }
                            />
                          ) : null}
                          <Badge
                            label={task.status}
                            tone={
                              task.status === "failed"
                                ? "danger"
                                : task.status === "succeeded"
                                  ? "success"
                                  : task.status === "waitingForInput"
                                    ? "warning"
                                    : task.status === "running"
                                      ? "accent"
                                      : "neutral"
                            }
                          />
                        </View>
                      </View>
                    );
                  })}
                </View>
              );
            }}
          </Scroll>

          {() => {
            const tid = selectedTaskId() || highlightedTaskId() || tasks()[0]?.taskId;
            if (!tid) return null;
            return (
              <View class="h-[200px] w-full">
                <NativeLogConsole
                  class="flex-1 min-h-0"
                  consoleId={`task:${tid}`}
                  revision={taskLogRevision()}
                  followTail={true}
                />
              </View>
            );
          }}
        </View>
      </Dialog>

      {/* Window-Root Topmost Floating Commit Context Menu (v0.1.13 collapsible groups) */}
      {() => {
        const target = floatingCommitMenu();
        if (!target) return null;
        const scope = getOrCreateRepoScope(target.repoId);
        const p = palette();
        const items = buildCommitActionItems(scope, target);
        const entries = groupMenuItems(items);
        const expandedMap = expandedCommitMenuGroups();
        const toggleGroup = (id: string) => {
          const cur = expandedCommitMenuGroups();
          expandedCommitMenuGroups.set({ ...cur, [id]: !cur[id] });
        };

        let visibleRows = 0;
        for (const entry of entries) {
          visibleRows += 1;
          if (entry.kind === "group" && expandedMap[entry.id]) {
            visibleRows += entry.items.length;
          }
        }
        const menuWidth = 268;
        const winW = target.windowWidth > 0 ? target.windowWidth : 1240;
        const winH = target.windowHeight > 0 ? target.windowHeight : 760;
        const maxMenuHeight = Math.max(220, Math.min(540, winH - 28));
        const scrollMaxHeight = Math.max(160, maxMenuHeight - 36);
        const estHeight = Math.min(maxMenuHeight, visibleRows * 30 + 52);
        const clampedLeft = Math.max(8, Math.min(Math.round(target.x), Math.round(winW - menuWidth - 8)));
        const clampedTop = Math.max(8, Math.min(Math.round(target.y), Math.round(winH - estHeight - 8)));

        const renderMenuItem = (item: MenuActionItem, indented = false) => (
          <View
            onPress={() => {
              if (item.disabled) return;
              closeFloatingCommitMenu();
              item.onSelect();
            }}
            class={`flex-row items-center justify-between gap-2 ${
              indented ? "pl-5 pr-2.5" : "px-2.5"
            } py-1.5 rounded-[4px] ${
              item.disabled ? "opacity-45" : `cursor-pointer ${p.hoverAccentSoft}`
            }`}
          >
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              {item.icon ? (
                <Icon
                  name={item.icon}
                  size={13}
                  tone={item.danger ? "danger" : "muted"}
                />
              ) : (
                <View class="w-[13px]" />
              )}
              <View class="flex-col gap-0.5 flex-1 min-w-0">
                <Text
                  class={`text-[12.5px] truncate ${
                    item.danger ? p.dangerText : p.text
                  }`}
                >
                  {item.label}
                </Text>
                {item.disabled && item.hint ? (
                  <Text class={`text-[11px] ${p.textMuted}`}>{item.hint}</Text>
                ) : null}
              </View>
            </View>
          </View>
        );

        return (
          <View class="absolute inset-0 z-50">
            <View
              onPress={closeFloatingCommitMenu}
              onContextMenu={closeFloatingCommitMenu}
              class="absolute inset-0"
            />
            <View
              style={{
                left: clampedLeft,
                top: clampedTop,
                width: menuWidth,
              }}
              class={`absolute z-50 rounded-[7px] border ${p.borderStrong} ${p.surfaceRaised} shadow-2xl flex-col overflow-hidden`}
            >
              <View
                class={`shrink-0 px-2.5 py-1.5 border-b ${p.border} ${p.surfaceSoft} flex-row items-center justify-between gap-2`}
              >
                <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                  <Text class={`text-[11px] font-mono font-semibold ${p.accentStrongText}`}>
                    {target.oid.slice(0, 7)}
                  </Text>
                  <Text class={`text-[12px] truncate flex-1 ${p.textSecondary}`}>
                    {target.subject}
                  </Text>
                </View>
                <IconButton
                  svgIcon="close"
                  iconSize={11}
                  size="xs"
                  onPress={closeFloatingCommitMenu}
                />
              </View>
              <Scroll style={{ maxHeight: scrollMaxHeight }} class="p-1">
                <View class="flex-col gap-0.5">
                  {entries.map((entry) => {
                    if (entry.kind === "item") {
                      return (
                        <View class="flex-col">
                          {entry.separated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                          {renderMenuItem(entry.item)}
                        </View>
                      );
                    }
                    const isExpanded = Boolean(expandedMap[entry.id]);
                    return (
                      <View class="flex-col">
                        {entry.separated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                        <View
                          onPress={() => toggleGroup(entry.id)}
                          class={`flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[4px] cursor-pointer ${p.hoverAccentSoft}`}
                        >
                          <View class="flex-row items-center gap-2 flex-1 min-w-0">
                            <View class="w-[13px]" />
                            <Text class={`text-[12.5px] font-medium truncate ${p.textSecondary}`}>
                              {entry.label}
                            </Text>
                          </View>
                          <Icon
                            name={isExpanded ? "chevronDown" : "chevronRight"}
                            size={12}
                            tone="muted"
                          />
                        </View>
                        {isExpanded ? (
                          <View class="flex-col gap-0.5">
                            {entry.items.map(({ item }, subIndex) => {
                              const subSeparated =
                                subIndex > 0 &&
                                Boolean(item.danger) !== Boolean(entry.items[subIndex - 1].item.danger);
                              return (
                                <View class="flex-col">
                                  {subSeparated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                                  {renderMenuItem(item, true)}
                                </View>
                              );
                            })}
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </Scroll>
            </View>
          </View>
        );
      }}

      {/* Window-Root Anchored Branch & Worktree Switcher Dropdowns (v0.1.13) */}
      <ToolbarPickers />

      {/* Window-Root Topmost Floating Context Menu (branches, worktrees, etc.) */}
      {() => {
        const menu = floatingContextMenu();
        if (!menu || menu.items.length === 0) return null;
        const p = palette();
        const entries = groupMenuItems(menu.items);
        const expandedMap = expandedContextMenuGroups();
        const toggleGroup = (id: string) => {
          const cur = expandedContextMenuGroups();
          expandedContextMenuGroups.set({ ...cur, [id]: !cur[id] });
        };

        let visibleRows = 0;
        for (const entry of entries) {
          visibleRows += 1;
          if (entry.kind === "group" && expandedMap[entry.id]) {
            visibleRows += entry.items.length;
          }
        }
        const menuWidth = menu.width ?? 236;
        const bounds = windowBounds();
        const winW = bounds.width > 0 ? bounds.width : 1240;
        const winH = bounds.height > 0 ? bounds.height : 760;
        const maxMenuHeight = Math.max(180, Math.min(480, winH - 24));
        const estHeight = Math.min(maxMenuHeight, visibleRows * 30 + 24);
        const clampedLeft = Math.max(8, Math.min(Math.round(menu.x), Math.round(winW - menuWidth - 8)));
        const clampedTop = Math.max(8, Math.min(Math.round(menu.y), Math.round(winH - estHeight - 8)));

        const renderMenuItem = (item: MenuActionItem, indented = false) => (
          <View
            onPress={() => {
              if (item.disabled) return;
              closeFloatingContextMenu();
              item.onSelect();
            }}
            class={`flex-row items-center justify-between gap-2 ${
              indented ? "pl-5 pr-2.5" : "px-2.5"
            } py-1.5 rounded-[4px] ${
              item.disabled ? "opacity-45" : `cursor-pointer ${p.hoverAccentSoft}`
            }`}
          >
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              {item.icon ? (
                <Icon
                  name={item.icon}
                  size={13}
                  tone={item.danger ? "danger" : "muted"}
                />
              ) : (
                <View class="w-[13px]" />
              )}
              <View class="flex-col gap-0.5 flex-1 min-w-0">
                <Text
                  class={`text-[12.5px] truncate ${
                    item.danger ? p.dangerText : p.text
                  }`}
                >
                  {item.label}
                </Text>
                {item.disabled && item.hint ? (
                  <Text class={`text-[11px] ${p.textMuted}`}>{item.hint}</Text>
                ) : null}
              </View>
            </View>
          </View>
        );

        return (
          <View class="absolute inset-0 z-50">
            <View
              onPress={closeFloatingContextMenu}
              onContextMenu={closeFloatingContextMenu}
              class="absolute inset-0"
            />
            <View
              style={{ left: clampedLeft, top: clampedTop, width: menuWidth }}
              class={`absolute z-50 rounded-[7px] border ${p.borderStrong} ${p.surfaceRaised} shadow-2xl p-1 flex-col overflow-hidden`}
            >
              <Scroll style={{ maxHeight: maxMenuHeight }}>
                <View class="flex-col gap-0.5">
                  {entries.map((entry) => {
                    if (entry.kind === "item") {
                      return (
                        <View class="flex-col">
                          {entry.separated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                          {renderMenuItem(entry.item)}
                        </View>
                      );
                    }
                    const isExpanded = Boolean(expandedMap[entry.id]);
                    return (
                      <View class="flex-col">
                        {entry.separated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                        <View
                          onPress={() => toggleGroup(entry.id)}
                          class={`flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[4px] cursor-pointer ${p.hoverAccentSoft}`}
                        >
                          <View class="flex-row items-center gap-2 flex-1 min-w-0">
                            <View class="w-[13px]" />
                            <Text class={`text-[12.5px] font-medium truncate ${p.textSecondary}`}>
                              {entry.label}
                            </Text>
                          </View>
                          <Icon
                            name={isExpanded ? "chevronDown" : "chevronRight"}
                            size={12}
                            tone="muted"
                          />
                        </View>
                        {isExpanded ? (
                          <View class="flex-col gap-0.5">
                            {entry.items.map(({ item }, subIndex) => {
                              const subSeparated =
                                subIndex > 0 &&
                                Boolean(item.danger) !== Boolean(entry.items[subIndex - 1].item.danger);
                              return (
                                <View class="flex-col">
                                  {subSeparated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                                  {renderMenuItem(item, true)}
                                </View>
                              );
                            })}
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </Scroll>
            </View>
          </View>
        );
      }}

      {/* Bottom-center Floating Toast Notices */}
      <ToastHost />
    </View>
  );
}

function RootRouter() {
  initAppearance();
  const params = (host.params ?? {}) as Record<string, unknown>;
  if (params.role === "diff") {
    const initial: DiffWindowParams = {
      repoId: String(params.repoId ?? ""),
      path: String(params.path ?? ""),
      scope: String(params.scope ?? "workingTree") as DiffWindowParams["scope"],
      commitOid: String(params.commitOid ?? ""),
      fromOid: String(params.fromOid ?? ""),
      toOid: String(params.toOid ?? ""),
    };
    return <DiffWindowApp initial={initial} />;
  }
  if (params.role === "conflict") {
    const initial: ConflictWindowParams = {
      repoId: String(params.repoId ?? ""),
      taskId: String(params.taskId ?? ""),
      path: String(params.path ?? ""),
    };
    return <ConflictWindowApp initial={initial} />;
  }
  return <MainWindowApp />;
}

mount(() => <RootRouter />);
