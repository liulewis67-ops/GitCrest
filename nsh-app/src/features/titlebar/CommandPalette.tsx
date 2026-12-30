// Fuzzy Command Palette modal faithfully matching v0.1.13 `.commandPalette`.

import { computed, effect, keymap, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest } from "../../api/native";
import { Icon, Kbd, type IconName } from "../../components";
import { t, uiText } from "../../domain/i18n";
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
  openBranchPicker,
  openDialog,
  openWorktreePicker,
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

function commandIcon(id: string): IconName {
  if (id.includes("clone")) return "download";
  if (id.includes("init")) return "folderPlus";
  if (id.startsWith("repo.")) return "repo";
  if (id.includes("settings")) return "settings";
  if (id.includes("welcome")) return "repo";
  if (id.includes("changes")) return "changes";
  if (id.includes("history")) return "history";
  if (id.includes("branch") || id.includes("checkout")) return "branch";
  if (id.includes("worktree")) return "folder";
  if (id.includes("push")) return "arrowUp";
  if (id.includes("pull")) return "arrowDown";
  if (id.includes("fetch") || id.includes("refresh")) return "refresh";
  if (id.includes("shelve") || id.includes("stash")) return "shelve";
  if (id.includes("sidebar")) return "sidebar";
  if (id.includes("inspector")) return "inspector";
  if (id.includes("focus")) return "maximize";
  if (id.includes("theme")) return "sun";
  if (id.includes("ai") || id.includes("generate")) return "sparkles";
  if (id.includes("tag")) return "tag";
  if (id.includes("task")) return "tasks";
  if (id.includes("help") || id.includes("guide")) return "help";
  return "cornerDownRight";
}

export interface CommandPaletteProps {
  setActiveMode: (mode: WorkspaceMode) => void;
  onOpenLocalFolder: () => void;
  onInitLocalFolder: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  const query = signal("");
  const selectedIndex = signal(0);
  const showUnavailable = signal(false);

  const commands = computed<PaletteCommand[]>(() => {
    const prefs = shortcutPreferences();
    const repoId = activeRepoId();
    const repo = activeRepository();
    const scope = repoId ? getOrCreateRepoScope(repoId) : null;

    const list: PaletteCommand[] = [
      {
        id: "repo.openLocal",
        title: t("welcome.openLocal"),
        subtitle: t("welcome.openLocalHint"),
        shortcut: displayShortcut(prefs.openRepository),
        keywords: ["open", "repository", "folder", "local"],
        run: props.onOpenLocalFolder,
      },
      {
        id: "repo.clone",
        title: t("welcome.clone"),
        subtitle: t("welcome.cloneHint"),
        shortcut: displayShortcut(prefs.cloneRepository),
        keywords: ["clone", "remote", "github", "gitlab"],
        run: () => openDialog({ kind: "clone" }),
      },
      {
        id: "repo.initLocal",
        title: t("welcome.init"),
        subtitle: t("welcome.initHint"),
        shortcut: displayShortcut(prefs.initializeRepository),
        keywords: ["init", "new", "repository"],
        run: props.onInitLocalFolder,
      },
      {
        id: "nav.settings",
        title: t("titlebar.settings"),
        shortcut: displayShortcut(prefs.settings),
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
        id: "diff.toggleLayout",
        title: t("sc.toggleDiffView"),
        shortcut: displayShortcut(prefs.toggleDiffView),
        keywords: ["split", "unified", "diff"],
        run: () => toggleDiffLayout(),
      },
      {
        id: "diff.toggleFullFile",
        title: uiText("切换完整文件 / 变更块差异视图", "Toggle full-file / hunks diff view"),
        keywords: ["full", "hunks", "context", "diff"],
        run: () => {
          toggleFullFileDiffMode();
          if (scope && scope.selectedFilePath()) {
            void scope.openFileDiff(scope.selectedFilePath(), undefined, true);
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
    ];

    if (repoId && scope) {
      list.push(
        {
          id: "branch.switcher",
          title: t("bs.switcher"),
          shortcut: displayShortcut(prefs.branchSwitcher),
          keywords: ["branch", "switch", "checkout"],
          run: () => openBranchPicker(repoId),
        },
        {
          id: "worktree.switcher",
          title: t("wt.title"),
          keywords: ["worktree", "folder", "parallel"],
          run: () => openWorktreePicker(repoId),
        },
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
          run: () => openDialog({ kind: "pull", repoId }),
        },
        {
          id: "repo.push",
          title: t("sc.push"),
          shortcut: displayShortcut(prefs.push),
          keywords: ["push", "remote"],
          run: () => openDialog({ kind: "push", repoId }),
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
          title: t("ctx.openDiffWindow"),
          subtitle: !scope.selectedFilePath()
            ? uiText("请先选择一个变更文件", "Select a changed file first")
            : undefined,
          shortcut: displayShortcut(prefs.openDiff),
          disabled: !scope.selectedFilePath(),
          keywords: ["diff", "window", "popout", "readonly"],
          run: () => {
            const p = scope.selectedFilePath();
            if (p) GitCrest.openDiffWindow(repoId, p, scope.diffScope(), "", "", "");
          },
        },
        {
          id: "branch.create",
          title: uiText("新建分支…", "Create branch…"),
          keywords: ["branch", "new", "checkout"],
          run: () => openDialog({ kind: "createBranch", repoId }),
        },
        {
          id: "history.compare",
          title: uiText("比较提交或分支…", "Compare revisions…"),
          keywords: ["compare", "diff", "range", "branch"],
          run: () => openDialog({ kind: "compare", repoId, base: repo?.branch || "HEAD" }),
        },
        {
          id: "history.reflog",
          title: uiText("打开引用日志 (Reflog)…", "Open Reflog…"),
          keywords: ["reflog", "recovery", "backup", "head"],
          run: () => openDialog({ kind: "reflog", repoId }),
        },
        {
          id: "repo.remotes",
          title: uiText("管理远程仓库…", "Manage remotes…"),
          keywords: ["remotes", "origin", "upstream"],
          run: () => openDialog({ kind: "remotes", repoId }),
        },
        {
          id: "repo.submodules",
          title: uiText("管理子模块…", "Manage submodules…"),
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

    return list;
  });

  const filtered = computed(() => filterPaletteCommands(commands(), query()));
  const enabledCommands = computed(() => filtered().filter((cmd) => !cmd.disabled));
  const unavailableCommands = computed(() => filtered().filter((cmd) => Boolean(cmd.disabled)));

  function close() {
    toggleCommandPalette(false);
    query.set("");
    selectedIndex.set(0);
    showUnavailable.set(false);
  }

  function runSelected() {
    const list = enabledCommands();
    const idx = Math.min(Math.max(selectedIndex(), 0), Math.max(list.length - 1, 0));
    const target = list[idx];
    if (!target || target.disabled) return;
    close();
    target.run();
  }

  effect(() => {
    if (!commandPaletteOpen()) {
      query.set("");
      selectedIndex.set(0);
      showUnavailable.set(false);
      return;
    }
    selectedIndex.set(0);
    const unbinds: Array<() => void> = [];
    try {
      unbinds.push(
        keymap.bind(
          "down",
          () => {
            const len = enabledCommands().length;
            if (len > 0) selectedIndex.set((selectedIndex() + 1) % len);
          },
          { when: "always" },
        ),
      );
      unbinds.push(
        keymap.bind(
          "up",
          () => {
            const len = enabledCommands().length;
            if (len > 0) selectedIndex.set((selectedIndex() - 1 + len) % len);
          },
          { when: "always" },
        ),
      );
    } catch {
      // Ignore if platform rejects key binding
    }
    return () => {
      for (const fn of unbinds) fn();
    };
  });

  return (
    <>
      {() =>
        commandPaletteOpen() ? (
          <View class="absolute inset-0 z-50 items-center pt-[120px] px-5">
            {/* Click-outside backdrop sibling (never intercepts clicks inside the palette card) */}
            <View onPress={close} class={`absolute inset-0 ${palette().scrimBg}`} />
            <View
              class={`relative w-[540px] max-w-full ${palette().radiusDialog} border ${palette().border} ${palette().surfaceRaised} ${palette().shadowOverlay} overflow-hidden flex-col`}
            >
              {/* Search Header matching `.paletteSearch` */}
              <View
                class={`h-[48px] flex-row items-center gap-2.5 px-3.5 border-b ${palette().border}`}
              >
                <Icon name="search" size={16} tone="secondary" />
                <Input
                  autoFocus={true}
                  class={`flex-1 bg-transparent text-[13px] ${palette().text} placeholder:text-[${palette().hex.textMuted}]`}
                  placeholder={t("palette.placeholder")}
                  value={query()}
                  onChange={({ value }: { value: string }) => {
                    query.set(value);
                    selectedIndex.set(0);
                  }}
                  onSubmit={() => runSelected()}
                />
                <View onPress={close} class="cursor-pointer">
                  <Kbd label="Esc" />
                </View>
              </View>

              {/* Command List */}
              <Scroll smoothWheel class="max-h-[340px] p-1.5">
                {() => {
                  const list = enabledCommands();
                  const disabledList = unavailableCommands();
                  const curIdx = Math.min(selectedIndex(), Math.max(list.length - 1, 0));
                  if (list.length === 0 && disabledList.length === 0) {
                    return (
                      <View class="py-6 px-3">
                        <Text class={`text-[13px] ${palette().textMuted}`}>
                          {() => t("palette.noMatch", { query: query() })}
                        </Text>
                      </View>
                    );
                  }
                  return (
                    <View class="flex-col gap-0.5">
                      {list.map((cmd, idx) => {
                        const isSelected = idx === curIdx;
                        return (
                          <View
                            onMouseEnter={() => selectedIndex.set(idx)}
                            onPress={() => {
                              if (cmd.disabled) return;
                              close();
                              cmd.run();
                            }}
                            class={`flex-row items-center justify-between gap-3 pl-2 pr-2.5 py-2 ${palette().radiusControl} cursor-pointer ${
                              isSelected ? palette().accentSoftBg : palette().hoverAccentSoft
                            }`}
                          >
                            <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                              <View
                                class={`w-[2px] h-[16px] rounded-full shrink-0 ${
                                  isSelected ? palette().accentBg : "bg-transparent"
                                }`}
                              />
                              <Icon
                                name={commandIcon(cmd.id)}
                                size={14}
                                tone={isSelected ? "accentStrong" : "muted"}
                              />
                              <View class="flex-col gap-0.5 flex-1 min-w-0">
                                <Text
                                  class={`text-[13px] truncate ${
                                    isSelected
                                      ? `font-semibold ${palette().text}`
                                      : `font-medium ${palette().text}`
                                  }`}
                                >
                                  {cmd.title}
                                </Text>
                                {isSelected && cmd.subtitle ? (
                                  <Text class={`text-[12px] truncate ${palette().textSecondary}`}>
                                    {cmd.subtitle}
                                  </Text>
                                ) : null}
                              </View>
                            </View>
                            {cmd.shortcut ? <Kbd label={cmd.shortcut} /> : null}
                          </View>
                        );
                      })}
                      {disabledList.length > 0 ? (
                        <View class={`mt-1 pt-1 border-t ${palette().border} flex-col gap-0.5`}>
                          <View
                            onPress={() => showUnavailable.set(!showUnavailable())}
                            class={`flex-row items-center justify-between px-2.5 py-1.5 rounded-[5px] cursor-pointer ${palette().hoverSoft}`}
                          >
                            <Text class={`text-[12px] ${palette().textMuted}`}>
                              {uiText(
                                `当前不可用 (${disabledList.length})`,
                                `Unavailable (${disabledList.length})`,
                              )}
                            </Text>
                            <Icon
                              name={showUnavailable() ? "chevronDown" : "chevronRight"}
                              size={12}
                              tone="muted"
                            />
                          </View>
                          {showUnavailable()
                            ? disabledList.map((cmd) => (
                                <View class="flex-row items-center justify-between gap-3 px-2.5 py-1.5 rounded-[5px] opacity-55">
                                  <View class="flex-col gap-0.5 flex-1 min-w-0">
                                    <Text class={`text-[13px] truncate ${palette().textSecondary}`}>
                                      {cmd.title}
                                    </Text>
                                    {cmd.subtitle ? (
                                      <Text class={`text-[12px] truncate ${palette().textMuted}`}>
                                        {cmd.subtitle}
                                      </Text>
                                    ) : null}
                                  </View>
                                  {cmd.shortcut ? <Kbd label={cmd.shortcut} /> : null}
                                </View>
                              ))
                            : null}
                        </View>
                      ) : null}
                    </View>
                  );
                }}
              </Scroll>

              {/* Footer Hints matching `.paletteFooter` */}
              <View
                class={`flex-row items-center gap-4 px-3 py-2 border-t ${palette().border} ${palette().surface}`}
              >
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => t("palette.navigate")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => t("palette.run")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => t("palette.close")}
                </Text>
              </View>
            </View>
          </View>
        ) : null
      }
    </>
  );
}
