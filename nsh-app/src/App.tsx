// GitCrest NSH Desktop Shell (Phase 3 — WelcomePage, AppTitlebar, ChangesWorkbench,
// HistoryWorkbench, Global Keymap Shortcuts, Folder Drag-and-Drop, and Standalone DiffWindow)

import { computed, effect, host, mount, Scroll, signal, Text, View } from "nsh";
import {
  fileUriToLocalPath,
  GitCrest,
  NativeCommitGraph,
  NativeConflictView,
  NativeDiffView,
  NativeLogConsole,
} from "./api/native";
import {
  Badge,
  Button,
  Dialog,
  MenuButton,
  ShortcutRecorder,
  ToastHost,
} from "./components";
import { t } from "./domain/i18n";
import { shortcutActions } from "./domain/shortcuts";
import { ChangesWorkbench } from "./features/changes/ChangesWorkbench";
import { ConflictWindowApp, type ConflictWindowParams } from "./features/conflicts/ConflictWindowApp";
import { Phase3Dialogs } from "./features/dialogs/Phase3Dialogs";
import { Phase4Dialogs } from "./features/dialogs/Phase4Dialogs";
import { DiffWindowApp, type DiffWindowParams } from "./features/diff/DiffWindowApp";
import { HistoryWorkbench } from "./features/history/HistoryWorkbench";
import { OperationRecoveryBanner } from "./features/operations/OperationRecoveryBanner";
import { SettingsPage } from "./features/settings/SettingsPage";
import { AppTitlebar } from "./features/titlebar/AppTitlebar";
import { CommandPalette } from "./features/titlebar/CommandPalette";
import {
  promptAndInitializeRepository,
  promptAndOpenLocalRepository,
  registerGlobalShortcuts,
} from "./features/titlebar/useGlobalShortcuts";
import { WelcomePage } from "./features/welcome/WelcomePage";
import {
  activateRepoTab,
  activeDialog,
  activePage,
  activeRepoId,
  activeRepository,
  closeDialog,
  desktopState,
  diffLayout,
  focusMode,
  getOrCreateRepoScope,
  highlightedTaskId,
  inspectorVisible,
  isOpeningRepository,
  openRepoIds,
  openRepository,
  openTaskCenterForTask,
  pushNotice,
  refreshCatalog,
  refreshTasks,
  resetShortcutBindings,
  setActivePage,
  sidebarVisible,
  taskDrawerOpen,
  tasks,
  toggleDiffLayout,
  toggleFocusMode,
  toggleInspector,
  toggleSidebar,
  toggleTaskDrawer,
  waitingConflictTasks,
  type WorkspaceMode,
} from "./stores";
import { palette } from "./theme/tokens";

function MainWindowApp() {
  const dragOver = signal(false);
  const fallbackMode = signal<WorkspaceMode>("changes");
  const fallbackSelectedOid = signal("");
  const selectedTaskId = signal<string | null>(null);
  const taskLogRevision = signal(1);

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

  // Hydrate catalog & background tasks asynchronously after mount.
  void refreshCatalog();
  void refreshTasks();

  // If the binary was launched with a CLI repository path, auto-attach it ONCE outside any reactive `effect()`
  // so RepoWorkspaceScope signals are never owned/disposed by an effect and never race with UI-initiated `openRepository()`.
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
    return scope ? scope.mode() : fallbackMode();
  };

  function setActiveMode(next: WorkspaceMode) {
    const scope = currentScope();
    if (scope) {
      scope.mode.set(next);
      if (next === "history") {
        if (!scope.graphId()) void scope.loadHistory(0, 100);
        void scope.refreshWorktrees();
        void scope.refreshTags();
        void scope.refreshSubmodules();
      }
    } else {
      fallbackMode.set(next);
    }
  }

  // Wire global native `nsh/keymap` shortcuts.
  registerGlobalShortcuts({
    setActiveMode,
    openLocalFolder: () => void promptAndOpenLocalRepository(),
    initLocalFolder: () => void promptAndInitializeRepository(),
  });

  const headerStats = computed(() => {
    const s = desktopState();
    const cold = s.coldStartMs > 0 ? `Cold ${s.coldStartMs.toFixed(0)}ms` : "Ready";
    const repo = activeRepository();
    if (repo) {
      return `${cold} · ${repo.name} · ${s.totalFiles} files · ${s.totalBranches} branches · open ${s.openMs.toFixed(1)}ms`;
    }
    return `${cold} · Benchmark & Sandbox Mode`;
  });

  async function handleFileDrop(payload: { files?: string[] } | string[]) {
    dragOver.set(false);
    const uris = Array.isArray(payload) ? payload : (payload?.files ?? []);
    const first = uris[0];
    if (!first) return;
    const localPath = fileUriToLocalPath(first);
    if (!localPath) return;
    pushNotice("info", "Opening dropped folder...", localPath);
    await openRepository(localPath);
  }

  return (
    <View
      onFileDragEnter={() => dragOver.set(true)}
      onFileDragLeave={() => dragOver.set(false)}
      onFileDrop={(ev: { files?: string[] } | string[]) => void handleFileDrop(ev)}
      class={`relative w-full h-full flex-1 flex-col min-h-0 ${palette().canvas} ${palette().text}`}
    >
      {/* 1. Application Titlebar (Brand + Multi-Repo Tabs + New Tab Menu + Quick Sync + Controls) */}
      <AppTitlebar
        onOpenLocalFolder={() => void promptAndOpenLocalRepository()}
        onInitLocalFolder={() => void promptAndInitializeRepository()}
      />

      {/* 2. Workspace Mode Sub-Header (shown when in Workspace page) */}
      {() =>
        activePage() === "workspace" ? (
          <View
            class={`flex-row items-center justify-between px-3 py-1 border-b ${palette().border} ${palette().surfaceSoft} gap-2`
            }
          >
            <View class="flex-row items-center gap-1.5">
              <Button
                label={t("sc.viewChanges")}
                size="xs"
                active={() => activeMode() === "changes"}
                onPress={() => setActiveMode("changes")}
              />
              <Button
                label={t("sc.viewHistory")}
                size="xs"
                active={() => activeMode() === "history"}
                onPress={() => setActiveMode("history")}
              />
              <Button
                label="Conflicts"
                size="xs"
                active={() => activeMode() === "conflicts"}
                onPress={() => setActiveMode("conflicts")}
              />
              <Text class={`text-[11px] ml-2 ${palette().textMuted}`}>
                {() => headerStats()}
              </Text>
            </View>

            <View class="flex-row items-center gap-1.5">
              <Button
                label="Sidebar"
                size="xs"
                variant="ghost"
                active={() => sidebarVisible()}
                onPress={toggleSidebar}
              />
              <Button
                label="Inspector"
                size="xs"
                variant="ghost"
                active={() => inspectorVisible()}
                onPress={toggleInspector}
              />
              <Button
                label="Focus"
                size="xs"
                variant="ghost"
                active={() => focusMode()}
                onPress={toggleFocusMode}
              />
              <MenuButton
                label="Bench"
                variant="ghost"
                items={() => [
                  {
                    id: "b10k",
                    label: "10,000-Line Rust Diff",
                    onSelect: () => {
                      GitCrest.loadBenchmarkDiff(10_000);
                      setActiveMode("changes");
                    },
                  },
                  {
                    id: "b50k",
                    label: "50,000-Line Rust Diff",
                    onSelect: () => {
                      GitCrest.loadBenchmarkDiff(50_000);
                      setActiveMode("changes");
                    },
                  },
                  {
                    id: "b100k",
                    label: "100,000-Commit DAG Graph",
                    separatorBefore: true,
                    onSelect: () => {
                      GitCrest.loadBenchmarkGraph(100_000);
                      setActiveMode("history");
                    },
                  },
                ]}
              />
            </View>
          </View>
        ) : null
      }

      {/* 2b. Active Conflict & Durable Operation Recovery Banner */}
      {() => (activePage() === "workspace" ? <OperationRecoveryBanner /> : null)}

      {/* 3. Main Content Surface — STRICTLY ONE active page/workbench mounted at a time */}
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

          if (activeMode() === "changes") {
            if (scope) {
              return <ChangesWorkbench scope={scope} />;
            }
            // Benchmark / no-repo sandbox fallback
            return (
              <View class="flex-1 flex-col min-h-0">
                <View
                  class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surface}`
                  }
                >
                  <Text class={`text-xs font-mono ${palette().textSecondary}`}>
                    {() => desktopState().activeDiffPath || "Benchmark Diff"}
                  </Text>
                  <View class="flex-row items-center gap-1.5">
                    <Button
                      label={() => (diffLayout() === "split" ? "Split" : "Unified")}
                      size="xs"
                      onPress={toggleDiffLayout}
                    />
                    <Badge
                      label={() =>
                        `${desktopState().activeDiffRows} rows · ${desktopState().activeDiffBuildMs.toFixed(1)}ms`
                      }
                      tone="accent"
                    />
                  </View>
                </View>
                <NativeDiffView
                  class="flex-1 min-h-0"
                  sessionId={desktopState().activeDiffSession}
                  layout={diffLayout()}
                  interactiveStaging={true}
                />
              </View>
            );
          }

          if (activeMode() === "history") {
            if (scope) {
              return <HistoryWorkbench scope={scope} />;
            }
            return (
              <View class="flex-1 flex-col min-h-0">
                <View
                  class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surface}`
                  }
                >
                  <Text class={`text-xs ${palette().textSecondary}`}>
                    Benchmark 120Hz Commit Graph
                  </Text>
                  <Badge
                    label={() =>
                      `${desktopState().activeGraphCommits} commits · ${desktopState().activeGraphLayoutMs.toFixed(1)}ms`
                    }
                    tone="accent"
                  />
                </View>
                <NativeCommitGraph
                  class="flex-1 min-h-0"
                  graphId={desktopState().activeGraphId}
                  selectedOid={fallbackSelectedOid()}
                  onSelectCommit={(e: { oid: string }) => fallbackSelectedOid.set(e.oid)}
                />
              </View>
            );
          }

          return (
            <View class="flex-1 flex-col min-h-0">
              <View
                class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surface}`
                }
              >
                <View class="flex-row items-center gap-1.5">
                  <Button label="Ours" size="xs" onPress={() => GitCrest.conflictAction("ours", 1)} />
                  <Button label="Theirs" size="xs" onPress={() => GitCrest.conflictAction("theirs", 1)} />
                  <Button
                    label="Smart Merge"
                    variant="primary"
                    size="xs"
                    onPress={() => GitCrest.conflictAction("smartMerge", 1)}
                  />
                  <Button label="Undo" size="xs" onPress={() => GitCrest.conflictAction("undo", 1)} />
                </View>
                <Badge
                  tone="warning"
                  label={() =>
                    `${desktopState().activeConflictBlocks} conflicts · ${desktopState().activeConflictEol}`
                  }
                />
              </View>
              <NativeConflictView
                class="flex-1 min-h-0"
                sessionId={desktopState().activeConflictSession}
                revision={desktopState().revision}
              />
            </View>
          );
        }}
      </View>

      {/* Drag-and-Drop Repository Overlay */}
      {() =>
        dragOver() ? (
          <View class="absolute inset-0 z-50 bg-black/50 items-center justify-center">
            <View
              class={`px-8 py-6 rounded-xl border-2 border-[#6db6d8] ${palette().surfaceRaised} items-center gap-1`
              }
            >
              <Text class={`text-base font-semibold ${palette().accentText}`}>
                Drop Git Repository Folder to Open
              </Text>
              <Text class={`text-xs ${palette().textMuted}`}>
                Opens directly in-process with zero network overhead
              </Text>
            </View>
          </View>
        ) : null
      }

      {/* Command Palette */}
      <CommandPalette
        setActiveMode={setActiveMode}
        onOpenLocalFolder={() => void promptAndOpenLocalRepository()}
        onInitLocalFolder={() => void promptAndInitializeRepository()}
      />

      {/* Phase 3 & Phase 4 Repository / Changes / History / Workflow / Remote / Clone Dialogs */}
      <Phase3Dialogs />
      <Phase4Dialogs />

      {/* Keyboard Shortcuts Settings Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "shortcuts"}
        title={() => t("titlebar.settings")}
        subtitle="Customize keyboard shortcuts with live native keymap conflict validation"
        widthClass="w-[540px]"
        onClose={closeDialog}
        footer={
          <View class="flex-row items-center gap-2">
            <Button label="Reset Defaults" variant="ghost" onPress={resetShortcutBindings} />
            <Button label="Done" variant="primary" onPress={closeDialog} />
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

      {/* Task Center Drawer Dialog with 120Hz NativeLogConsole */}
      <Dialog
        open={() => taskDrawerOpen()}
        title={() => t("titlebar.tasks")}
        subtitle="Inspect running/completed Git tasks, stream execution logs, or jump into Conflict Resolver"
        widthClass="w-[720px]"
        onClose={() => toggleTaskDrawer(false)}
      >
        <View class="flex-col gap-3">
          <Scroll class="max-h-56">
            {() => {
              const list = tasks();
              if (list.length === 0) {
                return (
                  <View class="py-5 items-center">
                    <Text class={`text-xs ${palette().textMuted}`}>
                      No background Git tasks yet.
                    </Text>
                  </View>
                );
              }
              return list.map((task) => {
                const isSelected = (selectedTaskId() || highlightedTaskId()) === task.taskId;
                return (
                  <View
                    onPress={() => {
                      selectedTaskId.set(task.taskId);
                      highlightedTaskId.set(task.taskId);
                    }}
                    class={`flex-row items-center justify-between px-2.5 py-2 border-b cursor-pointer gap-2 ${palette().border} ${
                        isSelected ? palette().surfaceRaised : ""
                      }`
                    }
                  >
                    <View class="flex-col gap-0.5 flex-1">
                      <Text class={`text-xs font-medium ${palette().text}`}>
                        {task.operation}
                      </Text>
                      <Text class={`text-[11px] ${palette().textMuted}`}>
                        {task.message || task.phase}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      {task.status === "waitingForInput" && task.repoId ? (
                        <Button
                          label="Resolve Conflicts ↗"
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
                          label="Cancel"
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
                                : "accent"
                        }
                      />
                    </View>
                  </View>
                );
              });
            }}
          </Scroll>

          {() => {
            const tid = selectedTaskId() || highlightedTaskId() || tasks()[0]?.taskId;
            if (!tid) return null;
            return (
              <View class="h-[190px] w-full">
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

      {/* Floating Toast Notification Stack */}
      <ToastHost />
    </View>
  );
}

function RootRouter() {
  const params = (host.params ?? {}) as Record<string, unknown>;
  if (params.role === "diff") {
    const initial: DiffWindowParams = {
      repoId: String(params.repoId ?? ""),
      path: String(params.path ?? ""),
      scope: (String(params.scope ?? "workingTree") as DiffWindowParams["scope"]),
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
