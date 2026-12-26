// Global desktop keyboard shortcut registration via native `nsh/keymap`.
// Re-binds automatically whenever user shortcut preferences change.

import { effect, keymap } from "nsh";
import { GitCrest } from "../../api/native";
import {
  activeDialog,
  activePage,
  activeRepoId,
  activeRepository,
  adjustZoom,
  closeDialog,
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
  newRepoMenuOpen,
  openBranchPicker,
  openDialog,
  openPopoverCount,
  openRepository,
  pendingPipelineTriggers,
  quickSettingsOpen,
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

    bind(prefs.commit, () => {
      const repoId = activeRepoId();
      if (!repoId) return;
      const scope = getOrCreateRepoScope(repoId);
      if (scope.canCommit()) {
        void scope.submitCommit(activeRepository()?.head ?? "");
      }
    }, "always");

    bind(prefs.commitAndPush, () => {
      const repoId = activeRepoId();
      if (!repoId) return;
      const scope = getOrCreateRepoScope(repoId);
      if (scope.canCommit()) {
        void scope.submitCommitAndPush(activeRepository()?.head ?? "");
      }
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
        closeDialog();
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
  const folder = await GitCrest.chooseFolder("Open Local Git Repository");
  if (folder) {
    await openRepository(folder);
  }
}

export async function promptAndInitializeRepository() {
  const folder = await GitCrest.chooseFolder("Choose Folder to Initialize Git Repository");
  if (folder) {
    const repo = await GitCrest.initializeRepo(folder);
    await openRepository(repo.path);
  }
}
