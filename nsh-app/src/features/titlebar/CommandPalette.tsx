// Fuzzy Command Palette modal wired to all Phase 3 workspace, repository, diff, and history actions.

import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest } from "../../api/native";
import { Dialog } from "../../components";
import { t } from "../../domain/i18n";
import {
  displayShortcut,
  filterPaletteCommands,
  type PaletteCommand,
} from "../../domain/shortcuts";
import {
  activeRepoId,
  activeRepository,
  commandPaletteOpen,
  cycleThemeMode,
  getOrCreateRepoScope,
  openDialog,
  setActivePage,
  shortcutPreferences,
  toggleCommandPalette,
  toggleDiffLayout,
  toggleFocusMode,
  toggleFullFileDiffMode,
  toggleInspector,
  toggleSidebar,
  type WorkspaceMode,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface CommandPaletteProps {
  setActiveMode: (mode: WorkspaceMode) => void;
  onOpenLocalFolder: () => void;
  onInitLocalFolder: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  const query = signal("");

  const commands = computed<PaletteCommand[]>(() => {
    const prefs = shortcutPreferences();
    const repoId = activeRepoId();
    const repo = activeRepository();
    const scope = repoId ? getOrCreateRepoScope(repoId) : null;

    const list: PaletteCommand[] = [
      {
        id: "repo.openLocal",
        title: t("welcome.openLocal"),
        subtitle: "Choose a local Git repository folder",
        shortcut: displayShortcut(prefs.openRepository),
        keywords: ["open", "repository", "folder", "local"],
        run: props.onOpenLocalFolder,
      },
      {
        id: "repo.initLocal",
        title: t("welcome.init"),
        subtitle: "Initialize a new local Git repository",
        shortcut: displayShortcut(prefs.initializeRepository),
        keywords: ["init", "new", "repository"],
        run: props.onInitLocalFolder,
      },
      {
        id: "repo.clone",
        title: "Clone Remote Repository...",
        subtitle: "Clone via HTTPS or SSH into a local directory",
        keywords: ["clone", "remote", "github", "gitlab"],
        run: () => openDialog({ kind: "clone" }),
      },
      {
        id: "nav.settings",
        title: "Open Settings Page",
        subtitle: "Appearance, Shortcuts, Identity, Signing, Accounts, AI & Automations",
        keywords: ["settings", "preferences", "identity", "signing", "ai", "accounts", "pipelines"],
        run: () => setActivePage("settings"),
      },
      {
        id: "nav.welcome",
        title: t("titlebar.goWelcome"),
        keywords: ["home", "welcome", "recent"],
        run: () => setActivePage("welcome"),
      },
      {
        id: "mode.changes",
        title: t("sc.viewChanges"),
        shortcut: displayShortcut(prefs.viewChanges),
        keywords: ["changes", "diff", "commit", "stage"],
        run: () => {
          setActivePage("workspace");
          props.setActiveMode("changes");
        },
      },
      {
        id: "mode.history",
        title: t("sc.viewHistory"),
        shortcut: displayShortcut(prefs.viewHistory),
        keywords: ["history", "graph", "commits", "branches"],
        run: () => {
          setActivePage("workspace");
          props.setActiveMode("history");
        },
      },
      {
        id: "mode.conflicts",
        title: "3-Pane Conflict Resolution",
        keywords: ["conflict", "merge", "resolve"],
        run: () => {
          setActivePage("workspace");
          props.setActiveMode("conflicts");
        },
      },
      {
        id: "diff.toggleLayout",
        title: t("sc.toggleDiffView"),
        shortcut: displayShortcut(prefs.toggleDiffView),
        keywords: ["split", "unified", "diff"],
        run: () => toggleDiffLayout(),
      },
      {
        id: "diff.toggleFullFile",
        title: "Toggle Full-File / Hunks Diff Context",
        keywords: ["full", "hunks", "context", "diff"],
        run: () => {
          toggleFullFileDiffMode();
          if (scope && scope.selectedFilePath()) {
            void scope.openFileDiff(scope.selectedFilePath());
          }
        },
      },
      {
        id: "view.toggleSidebar",
        title: t("sc.toggleSidebar"),
        shortcut: displayShortcut(prefs.toggleSidebar),
        keywords: ["sidebar", "rail"],
        run: () => toggleSidebar(),
      },
      {
        id: "view.toggleInspector",
        title: t("sc.toggleInspector"),
        shortcut: displayShortcut(prefs.toggleInspector),
        keywords: ["inspector", "outline", "details"],
        run: () => toggleInspector(),
      },
      {
        id: "view.focusMode",
        title: t("sc.focusMode"),
        shortcut: displayShortcut(prefs.focusMode),
        keywords: ["focus", "zen", "maximize"],
        run: () => toggleFocusMode(),
      },
      {
        id: "theme.cycle",
        title: t("titlebar.theme"),
        keywords: ["dark", "light", "theme", "appearance"],
        run: () => cycleThemeMode(),
      },
      {
        id: "settings.shortcuts",
        title: t("titlebar.settings"),
        shortcut: displayShortcut(prefs.settings),
        keywords: ["shortcuts", "keybindings", "settings"],
        run: () => openDialog({ kind: "shortcuts" }),
      },
    ];

    if (repoId && scope) {
      list.push(
        {
          id: "repo.refresh",
          title: t("sc.refreshStatus"),
          shortcut: displayShortcut(prefs.refreshStatus),
          keywords: ["refresh", "status", "reload"],
          run: () => {
            void scope.refreshStatus(true);
            void scope.refreshBranches();
          },
        },
        {
          id: "repo.fetch",
          title: t("sc.fetch"),
          shortcut: displayShortcut(prefs.fetch),
          keywords: ["fetch", "remote"],
          run: () => void scope.fetchRepo(false),
        },
        {
          id: "repo.pull",
          title: t("sc.pull"),
          shortcut: displayShortcut(prefs.pull),
          keywords: ["pull", "remote"],
          run: () => void scope.pullRepo(),
        },
        {
          id: "repo.push",
          title: t("sc.push"),
          shortcut: displayShortcut(prefs.push),
          keywords: ["push", "remote"],
          run: () => void scope.pushRepo(),
        },
        {
          id: "changes.stageAll",
          title: t("sc.stageAll"),
          shortcut: displayShortcut(prefs.stageAll),
          keywords: ["stage", "all"],
          run: () => void scope.stageAll(),
        },
        {
          id: "changes.undo",
          title: t("sc.undoRecentOperation"),
          shortcut: displayShortcut(prefs.undoRecentOperation),
          keywords: ["undo", "staging", "discard"],
          run: () => void scope.undoRecent(),
        },
        {
          id: "diff.popOutWindow",
          title: "Open Current File in Standalone Diff Window",
          shortcut: displayShortcut(prefs.openDiff),
          keywords: ["diff", "window", "popout", "readonly"],
          run: () => {
            const p = scope.selectedFilePath();
            if (p) GitCrest.openDiffWindow(repoId, p, scope.diffScope(), "", "", "");
          },
        },
        {
          id: "branch.create",
          title: "Create New Branch...",
          keywords: ["branch", "new", "checkout"],
          run: () => openDialog({ kind: "createBranch", repoId }),
        },
        {
          id: "history.compare",
          title: "Compare Revisions / Branches...",
          keywords: ["compare", "diff", "range", "branch"],
          run: () => openDialog({ kind: "compare", repoId, base: repo?.branch || "HEAD" }),
        },
        {
          id: "history.reflog",
          title: "Open Reflog & Safety Backups...",
          keywords: ["reflog", "recovery", "backup", "head"],
          run: () => openDialog({ kind: "reflog", repoId }),
        },
        {
          id: "repo.submodules",
          title: "Manage Submodules...",
          keywords: ["submodules", "init", "update"],
          run: () => openDialog({ kind: "submodules", repoId }),
        },
        {
          id: "changes.shelve",
          title: t("sc.shelve"),
          shortcut: displayShortcut(prefs.shelve),
          keywords: ["shelve", "stash", "save"],
          run: () => openDialog({ kind: "quickShelve", repoId, paths: [] }),
        },
      );
    }

    list.push(
      {
        id: "bench.diff10k",
        title: "Benchmark: 10,000-line Rust Diff + Tree-sitter",
        keywords: ["benchmark", "diff", "10k"],
        run: () => {
          GitCrest.loadBenchmarkDiff(10_000);
          setActivePage("workspace");
          props.setActiveMode("changes");
        },
      },
      {
        id: "bench.graph100k",
        title: "Benchmark: 100,000-commit DAG Graph",
        keywords: ["benchmark", "history", "100k"],
        run: () => {
          GitCrest.loadBenchmarkGraph(100_000);
          setActivePage("workspace");
          props.setActiveMode("history");
        },
      },
    );

    return list;
  });

  return (
    <Dialog
      open={() => commandPaletteOpen()}
      title={() => t("palette.title")}
      widthClass="w-[560px]"
      onClose={() => {
        toggleCommandPalette(false);
        query.set("");
      }}
    >
      <Input
        class={() =>
          `w-full px-3 py-1.5 rounded border ${palette().borderStrong} ${palette().canvas} text-xs ${palette().text}`
        }
        placeholder={t("palette.placeholder")}
        value={() => query()}
        onChange={({ value }: { value: string }) => query.set(value)}
      />
      <Scroll class="max-h-72 mt-1">
        {() => {
          const list = filterPaletteCommands(commands(), query());
          if (list.length === 0) {
            return (
              <View class="py-5 items-center">
                <Text class={() => `text-xs ${palette().textMuted}`}>
                  {() => t("palette.noMatch", { query: query() })}
                </Text>
              </View>
            );
          }
          return list.map((cmd) => (
            <View
              key={cmd.id}
              onPress={() => {
                toggleCommandPalette(false);
                query.set("");
                cmd.run();
              }}
              class={() =>
                `flex-row items-center justify-between px-2.5 py-2 rounded border-b ${palette().border}`
              }
            >
              <View class="flex-col gap-0.5 flex-1">
                <Text class={() => `text-xs font-medium ${palette().text}`}>{cmd.title}</Text>
                {cmd.subtitle ? (
                  <Text class={() => `text-[11px] ${palette().textMuted}`}>{cmd.subtitle}</Text>
                ) : null}
              </View>
              {cmd.shortcut ? (
                <Text class={() => `text-[11px] font-mono ${palette().textMuted}`}>
                  {cmd.shortcut}
                </Text>
              ) : null}
            </View>
          ));
        }}
      </Scroll>
    </Dialog>
  );
}
