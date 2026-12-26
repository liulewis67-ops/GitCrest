// Global desktop keyboard shortcut registration via native `nsh/keymap`.
// Re-binds automatically whenever user shortcut preferences change.

import { effect, keymap } from "nsh";
import { GitCrest } from "../../api/native";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  activeDialog,
  activePage,
  activeRepoId,
  activeRepository,
  adjustZoom,
  closeFloatingCommitMenu,
  closeFloatingContextMenu,
  closeTitlebarMenus,
  closeToolbarPicker,
  commandPaletteOpen,
  dismissPipelineTrigger,
  dismissPopovers,
  floatingCommitMenu,
  floatingContextMenu,
  getOrCreateRepoScope,
  initializeRepository,
  newRepoMenuOpen,
  openBranchPicker,
  openDialog,
  openPopoverCount,
  openRepository,
  pendingPipelineTriggers,
  pushNotice,
  quickSettingsOpen,
  requestCloseDialog,
  resetZoom,
  setActivePage,
  shortcutPreferences,
  taskDrawerOpen,
  toggleCommandPalette,
  toggleDiffLayout,
  toggleFocusMode,
  toggleInspector,
  toggleSidebar,
  toggleTaskDrawer,
  toolbarPicker,
  type WorkspaceMode,
} from "../../stores";

function toNshKeystroke(binding: string): string {
  return binding
    .split("+")
    .map((part) => {
      const lower = part.trim().toLowerCase();
      if (lower === "=") return "plus";
      if (lower === "-") return "minus";
      return lower;
    })
    .join("+");
}

export interface GlobalShortcutHandlers {
  setActiveMode: (mode: WorkspaceMode) => void;
  openLocalFolder: () => void;
  initLocalFolder: () => void;
}

export function registerGlobalShortcuts(handlers: GlobalShortcutHandlers) {
  effect(() => {
    const prefs = shortcutPreferences();
    const unbinds: Array<() => void> = [];

    const bind = (
      binding: string,
      fn: () => void,
      when: "always" | "notEditing" | undefined = undefined,
    ) => {
      try {
        const stroke = toNshKeystroke(binding);
        if (!stroke) return;
        unbinds.push(keymap.bind(stroke, fn, when ? { when } : undefined));
      } catch {
        // Ignore platform-reserved or invalid custom strokes
      }
    };

    bind(prefs.commandPalette, () => toggleCommandPalette(), "always");
    bind(prefs.openRepository, () => handlers.openLocalFolder());
    bind(prefs.cloneRepository, () => openDialog({ kind: "clone" }));
    bind(prefs.initializeRepository, () => handlers.initLocalFolder());
    bind(prefs.branchSwitcher, () => {
      const repoId = activeRepoId();
      if (repoId) openBranchPicker(repoId);
    });
    bind(prefs.settings, () =>
      setActivePage(
        activePage() === "settings"
          ? activeRepository()
            ? "workspace"
            : "welcome"
          : "settings",
      ),
    );
    bind(prefs.viewChanges, () => {
      setActivePage("workspace");
      handlers.setActiveMode("changes");
    });
    bind(prefs.viewHistory, () => {
      setActivePage("workspace");
      handlers.setActiveMode("history");
    });
    bind(prefs.toggleSidebar, () => toggleSidebar());
    bind(prefs.toggleInspector, () => toggleInspector());
    bind(prefs.focusMode, () => toggleFocusMode());
    bind(prefs.toggleDiffView, () => toggleDiffLayout());
    bind(prefs.zoomIn, () => adjustZoom(0.1));
    bind(prefs.zoomOut, () => adjustZoom(-0.1));
    bind(prefs.zoomReset, () => resetZoom());

    bind(prefs.refreshStatus, () => {
      const repoId = activeRepoId();
      if (repoId) {
        const scope = getOrCreateRepoScope(repoId);
        void scope.refreshStatus(true);
        void scope.refreshBranches();
      }
    });

    bind(prefs.stageAll, () => {
      const repoId = activeRepoId();
      if (repoId) void getOrCreateRepoScope(repoId).stageAll();
    });

    const canRunWorkspaceCommitShortcut = (): boolean => {
      if (activePage() !== "workspace") return false;
      if (
        activeDialog() !== null ||
        commandPaletteOpen() ||
        taskDrawerOpen() ||
        pendingPipelineTriggers().length > 0 ||
        toolbarPicker() !== null ||
        floatingCommitMenu() !== null ||
        floatingContextMenu() !== null
      ) {
        return false;
      }
      const repoId = activeRepoId();
      if (!repoId) return false;
      const scope = getOrCreateRepoScope(repoId);
      return scope.mode() === "changes" && scope.canCommit();
    };

    bind(prefs.commit, () => {
      if (!canRunWorkspaceCommitShortcut()) return;
      const repoId = activeRepoId();
      if (!repoId) return;
      void getOrCreateRepoScope(repoId).submitCommit(activeRepository()?.head ?? "");
    }, "always");

    bind(prefs.commitAndPush, () => {
      if (!canRunWorkspaceCommitShortcut()) return;
      const repoId = activeRepoId();
      if (!repoId) return;
      void getOrCreateRepoScope(repoId).submitCommitAndPush(activeRepository()?.head ?? "");
    }, "always");

    bind(prefs.undoRecentOperation, () => {
      const repoId = activeRepoId();
      if (repoId && activePage() === "workspace") {
        void getOrCreateRepoScope(repoId).undoRecent();
      }
    }, "notEditing");

    bind(prefs.fetch, () => {
      const repoId = activeRepoId();
      if (repoId) void getOrCreateRepoScope(repoId).fetchRepo(false);
    });

    bind(prefs.pull, () => {
      const repoId = activeRepoId();
      if (repoId) openDialog({ kind: "pull", repoId });
    });

    bind(prefs.push, () => {
      const repoId = activeRepoId();
      if (repoId) openDialog({ kind: "push", repoId });
    });

    bind(prefs.rebase, () => {
      const repoId = activeRepoId();
      if (!repoId) return;
      const scope = getOrCreateRepoScope(repoId);
      const detail = scope.selectedCommitDetail();
      const parentOid = detail?.parents?.[0];
      const oid = detail?.oid || scope.selectedCommitOid();
      if (parentOid && oid) {
        openDialog({
          kind: "interactiveRebase",
          repoId,
          ontoOid: parentOid,
          initialAction: { targetOid: oid, action: "pick" },
        });
      }
    });

    bind(prefs.cherryPick, () => {
      const repoId = activeRepoId();
      if (!repoId) return;
      const scope = getOrCreateRepoScope(repoId);
      const oid = scope.selectedCommitOid() || scope.selectedCommitDetail()?.oid;
      if (oid) {
        openDialog({ kind: "workflow", repoId, action: "cherryPick", targetOid: oid });
      }
    });

    bind(prefs.openDiff, () => {
      const repoId = activeRepoId();
      if (!repoId) return;
      const scope = getOrCreateRepoScope(repoId);
      if (scope.mode() === "history" && scope.selectedCommitOid() && scope.selectedCommitFilePath()) {
        GitCrest.openDiffWindow(
          repoId,
          scope.selectedCommitFilePath(),
          "commit",
          scope.selectedCommitOid(),
          "",
          "",
        );
      } else if (scope.selectedFilePath()) {
        GitCrest.openDiffWindow(repoId, scope.selectedFilePath(), scope.diffScope(), "", "", "");
      }
    });

    bind(prefs.searchCommits, () => {
      if (activeRepoId()) {
        setActivePage("workspace");
        handlers.setActiveMode("history");
      }
    });

    bind(prefs.shelve, () => {
      const repoId = activeRepoId();
      if (repoId) openDialog({ kind: "quickShelve", repoId, paths: [] });
    });

    bind(prefs.createTag, () => {
      const repoId = activeRepoId();
      if (!repoId) return;
      const scope = getOrCreateRepoScope(repoId);
      const oid = scope.selectedCommitOid() || activeRepository()?.head || "";
      if (oid) openDialog({ kind: "createTag", repoId, oid });
    });

    bind(prefs.aiCommitMessage, () => {
      const repoId = activeRepoId();
      if (!repoId) return;
      setActivePage("workspace");
      handlers.setActiveMode("changes");
      getOrCreateRepoScope(repoId).triggerCommitAiAssistant();
    }, "always");

    bind("escape", () => {
      if (floatingContextMenu()) {
        closeFloatingContextMenu();
        return;
      }
      if (floatingCommitMenu()) {
        closeFloatingCommitMenu();
        return;
      }
      if (toolbarPicker()) {
        closeToolbarPicker();
        return;
      }
      if (openPopoverCount() > 0) {
        dismissPopovers();
        return;
      }
      if (quickSettingsOpen() || newRepoMenuOpen()) {
        closeTitlebarMenus();
      } else if (commandPaletteOpen()) {
        toggleCommandPalette(false);
      } else if (activeDialog()) {
        requestCloseDialog();
      } else if (pendingPipelineTriggers().length > 0) {
        dismissPipelineTrigger(pendingPipelineTriggers()[0].runId);
      } else if (taskDrawerOpen()) {
        toggleTaskDrawer(false);
      } else if (activePage() === "settings") {
        setActivePage(activeRepository() ? "workspace" : "welcome");
      }
    }, "always");

    return () => {
      for (const unbind of unbinds) unbind();
    };
  });
}

export async function promptAndOpenLocalRepository() {
  try {
    const folder = await GitCrest.chooseFolder(
      uiText("打开本地 Git 仓库", "Open Local Git Repository"),
    );
    if (folder) {
      await openRepository(folder);
    }
  } catch (err) {
    pushNotice("error", formatCoreError(err));
  }
}

export async function promptAndInitializeRepository() {
  try {
    const folder = await GitCrest.chooseFolder(
      uiText("选择要初始化 Git 仓库的文件夹", "Choose Folder to Initialize Git Repository"),
    );
    if (folder) {
      await initializeRepository(folder);
    }
  } catch (err) {
    pushNotice("error", formatCoreError(err));
  }
}
