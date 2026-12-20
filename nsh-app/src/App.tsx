// GitCrest NSH Desktop Shell (Phase 2 — Zero-Copy Handles, 6 Orthogonal Signal Stores & UI Kit)
// All heavy state (10k+ status table, Rope Diff + Tree-sitter AST, 100k Commit DAG, 3-pane Conflict
// Buffer) stays in Rust memory; TSX holds only lightweight fine-grained Signals & viewport slices.

import { computed, mount, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  NativeCommitGraph,
  NativeConflictView,
  NativeDiffView,
} from "./api/native";
import {
  Badge,
  Button,
  Dialog,
  MenuButton,
  SearchableSelect,
  ShortcutRecorder,
  Tabs,
  ToastHost,
  WindowControls,
} from "./components";
import { t } from "./domain/i18n";
import {
  filterPaletteCommands,
  shortcutActions,
  type PaletteCommand,
} from "./domain/shortcuts";
import {
  activateRepoTab,
  activeDialog,
  activePage,
  activeRepoId,
  activeRepository,
  closeDialog,
  closeRepoTab,
  commandPaletteOpen,
  cycleThemeMode,
  desktopState,
  diffLayout,
  getOrCreateRepoScope,
  openDialog,
  openRepositories,
  openRepository,
  refreshCatalog,
  refreshTasks,
  resetShortcutBindings,
  setActivePage,
  sidebarVisible,
  sortedRecentRepositories,
  taskDrawerOpen,
  tasks,
  toggleCommandPalette,
  toggleDiffLayout,
  toggleSidebar,
  toggleTaskDrawer,
  type WorkspaceMode,
} from "./stores";
import { gitStatusTextColor, palette } from "./theme/tokens";

// Kick off initial catalog & task hydration asynchronously after mount.
void refreshCatalog();
void refreshTasks();

function App() {
  const repoInput = signal("");
  const paletteQuery = signal("");
  const fallbackMode = signal<WorkspaceMode>("changes");
  const fallbackSelectedOid = signal("");
  const fallbackSelectedLines = signal(0);

  const currentScope = computed(() => {
    const id = activeRepoId();
    return id ? getOrCreateRepoScope(id) : null;
  });

  const activeMode = computed<WorkspaceMode>(() => {
    const scope = currentScope();
    return scope ? scope.mode() : fallbackMode();
  });

  function setActiveMode(next: WorkspaceMode) {
    const scope = currentScope();
    if (scope) {
      scope.mode.set(next);
      if (next === "history" && !scope.graphId()) {
        void scope.loadHistory(0, 200);
      }
    } else {
      fallbackMode.set(next);
    }
  }

  const headerStats = computed(() => {
    const s = desktopState();
    const cold = s.coldStartMs > 0 ? `Cold ${s.coldStartMs.toFixed(0)}ms` : "Starting";
    const repo = activeRepository();
    if (repo) {
      return `${cold} | ${repo.name} (${repo.branch}) · ${s.totalFiles} files · ${s.totalBranches} branches · open ${s.openMs.toFixed(1)}ms`;
    }
    return `${cold} | Benchmark & PoC Mode`;
  });

  const activeDiffSessionId = computed(() => {
    const scope = currentScope();
    return scope && scope.diffSessionId() ? scope.diffSessionId() : desktopState().activeDiffSession;
  });

  const activeGraphId = computed(() => {
    const scope = currentScope();
    return scope && scope.graphId() ? scope.graphId() : desktopState().activeGraphId;
  });

  const paletteCommands = computed<PaletteCommand[]>(() => [
    {
      id: "mode.changes",
      title: t("sc.viewChanges"),
      shortcut: "Ctrl+1",
      keywords: ["changes", "diff", "workspace"],
      run: () => {
        setActivePage("workspace");
        setActiveMode("changes");
      },
    },
    {
      id: "mode.history",
      title: t("sc.viewHistory"),
      shortcut: "Ctrl+2",
      keywords: ["history", "graph", "commits"],
      run: () => {
        setActivePage("workspace");
        setActiveMode("history");
      },
    },
    {
      id: "mode.conflicts",
      title: "3-Pane Conflict Resolution",
      keywords: ["conflict", "merge", "resolve"],
      run: () => {
        setActivePage("workspace");
        setActiveMode("conflicts");
      },
    },
    {
      id: "diff.toggleLayout",
      title: t("sc.toggleDiffView"),
      shortcut: "Ctrl+\\",
      keywords: ["split", "unified", "diff"],
      run: () => toggleDiffLayout(),
    },
    {
      id: "theme.cycle",
      title: t("titlebar.theme"),
      keywords: ["dark", "light", "appearance"],
      run: () => cycleThemeMode(),
    },
    {
      id: "sidebar.toggle",
      title: t("sc.toggleSidebar"),
      shortcut: "Ctrl+Shift+B",
      keywords: ["sidebar", "panel"],
      run: () => toggleSidebar(),
    },
    {
      id: "shortcuts.open",
      title: t("titlebar.settings"),
      shortcut: "Ctrl+,",
      keywords: ["shortcuts", "settings", "keybindings"],
      run: () => openDialog({ kind: "shortcuts" }),
    },
    {
      id: "bench.diff10k",
      title: "Benchmark: 10,000-line Rust Diff + Tree-sitter",
      keywords: ["benchmark", "diff", "10k"],
      run: () => {
        GitCrest.loadBenchmarkDiff(10_000);
        setActivePage("workspace");
        setActiveMode("changes");
      },
    },
    {
      id: "bench.graph100k",
      title: "Benchmark: 100,000-commit DAG Graph",
      keywords: ["benchmark", "history", "100k"],
      run: () => {
        GitCrest.loadBenchmarkGraph(100_000);
        setActivePage("workspace");
        setActiveMode("history");
      },
    },
  ]);

  async function handleOpenRepo() {
    const path = repoInput().trim();
    if (!path) return;
    await openRepository(path);
  }

  return (
    <View class={() => `relative flex-1 flex-col ${palette().canvas} ${palette().text}`}>
      {/* Top Application Titlebar */}
      <View
        class={() =>
          `flex-row items-center justify-between px-3 py-2 border-b ${palette().border} ${palette().surface} gap-3`
        }
      >
        <View class="flex-row items-center gap-2">
          <View
            onPress={() => setActivePage("welcome")}
            class={() => `px-2 py-1 rounded ${palette().accentSoftBg}`}
          >
            <Text class={() => `text-xs font-semibold ${palette().accentText}`}>GitCrest</Text>
          </View>

          <Tabs
            items={() =>
              openRepositories().map((repo) => ({
                id: repo.repoId,
                label: repo.name,
                meta: repo.branch,
                closable: true,
              }))
            }
            activeId={() => (activePage() === "workspace" ? activeRepoId() : "")}
            onSelect={(id) => activateRepoTab(id)}
            onClose={(id) => closeRepoTab(id)}
          />
        </View>

        <View class="flex-row items-center gap-2 flex-1 justify-end">
          <Input
            class={() =>
              `w-64 px-2.5 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder={t("welcome.open")}
            value={() => repoInput()}
            onChange={({ value }: { value: string }) => repoInput.set(value)}
          />
          <Button label={t("welcome.open")} variant="primary" size="xs" onPress={handleOpenRepo} />
          <WindowControls onOpenSettings={() => openDialog({ kind: "shortcuts" })} />
        </View>
      </View>

      {/* Sub-Header: Mode Switcher + Context Controls + Telemetry */}
      <View
        class={() =>
          `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft} gap-2`
        }
      >
        <View class="flex-row items-center gap-1.5">
          <Button
            label={t("sc.viewChanges")}
            size="xs"
            active={() => activePage() === "workspace" && activeMode() === "changes"}
            onPress={() => {
              setActivePage("workspace");
              setActiveMode("changes");
            }}
          />
          <Button
            label={t("sc.viewHistory")}
            size="xs"
            active={() => activePage() === "workspace" && activeMode() === "history"}
            onPress={() => {
              setActivePage("workspace");
              setActiveMode("history");
            }}
          />
          <Button
            label="Conflicts"
            size="xs"
            active={() => activePage() === "workspace" && activeMode() === "conflicts"}
            onPress={() => {
              setActivePage("workspace");
              setActiveMode("conflicts");
            }}
          />
          <Text class={() => `text-xs ml-2 ${palette().textMuted}`}>{() => headerStats()}</Text>
        </View>

        <View class="flex-row items-center gap-1.5">
          {() =>
            activeMode() === "changes" ? (
              <View class="flex-row items-center gap-1.5">
                <Button
                  label={() => (diffLayout() === "split" ? "Split" : "Unified")}
                  size="xs"
                  onPress={toggleDiffLayout}
                />
                <MenuButton
                  label="Bench"
                  items={() => [
                    {
                      id: "b10k",
                      label: "10,000 Lines Rust Diff",
                      onSelect: () => GitCrest.loadBenchmarkDiff(10_000),
                    },
                    {
                      id: "b50k",
                      label: "50,000 Lines Rust Diff",
                      onSelect: () => GitCrest.loadBenchmarkDiff(50_000),
                    },
                  ]}
                />
                <Badge
                  label={() =>
                    `${desktopState().activeDiffRows} rows · ${desktopState().activeDiffBuildMs.toFixed(1)}ms`
                  }
                />
              </View>
            ) : activeMode() === "history" ? (
              <View class="flex-row items-center gap-1.5">
                {() => {
                  const scope = currentScope();
                  if (!scope || scope.branches().length === 0) return null;
                  return (
                    <SearchableSelect
                      options={() => [
                        { value: "", label: "All Branches" },
                        ...scope.branches().map((b) => ({
                          value: b.name,
                          label: b.name,
                          meta: b.kind,
                        })),
                      ]}
                      value={() => scope.historyBranchFilter()}
                      onChange={(val) => {
                        scope.historyBranchFilter.set(val);
                        void scope.loadHistory(0, 200);
                      }}
                    />
                  );
                }}
                <Button
                  label="100k Graph"
                  size="xs"
                  onPress={() => GitCrest.loadBenchmarkGraph(100_000)}
                />
                <Badge
                  label={() =>
                    `${desktopState().activeGraphCommits} commits · ${desktopState().activeGraphLayoutMs.toFixed(1)}ms`
                  }
                />
              </View>
            ) : (
              <View class="flex-row items-center gap-1.5">
                <Button label="Ours" size="xs" onPress={() => GitCrest.conflictAction("ours", 1)} />
                <Button
                  label="Theirs"
                  size="xs"
                  onPress={() => GitCrest.conflictAction("theirs", 1)}
                />
                <Button
                  label="Smart Merge"
                  variant="primary"
                  size="xs"
                  onPress={() => GitCrest.conflictAction("smartMerge", 1)}
                />
                <Button label="Undo" size="xs" onPress={() => GitCrest.conflictAction("undo", 1)} />
                <Badge
                  tone="warning"
                  label={() =>
                    `${desktopState().activeConflictBlocks} conflicts · ${desktopState().activeConflictEol}`
                  }
                />
              </View>
            )
          }
        </View>
      </View>

      {/* Main Content Area */}
      <View class="flex-1 flex-row min-h-0">
        {() => {
          if (activePage() === "welcome") {
            return (
              <View class="flex-1 flex-col items-center justify-center p-8 gap-6">
                <View class="flex-col items-center gap-2 max-w-lg">
                  <Text class={() => `text-2xl font-semibold ${palette().text}`}>
                    {() => `${t("welcome.title1")} ${t("welcome.title2")}`}
                  </Text>
                  <Text class={() => `text-sm text-center ${palette().textSecondary}`}>
                    {() => t("welcome.subtitle")}
                  </Text>
                </View>

                <View class="w-[520px] max-w-full flex-col gap-2">
                  <Text class={() => `text-xs font-medium ${palette().textMuted}`}>
                    {() => t("welcome.recent")}
                  </Text>
                  <Scroll
                    class={() =>
                      `max-h-72 rounded-md border ${palette().border} ${palette().surface}`
                    }
                  >
                    {() => {
                      const list = sortedRecentRepositories();
                      if (list.length === 0) {
                        return (
                          <View class="p-4 items-center">
                            <Text class={() => `text-xs ${palette().textMuted}`}>
                              Enter a local repository path above to open it directly in-process.
                            </Text>
                          </View>
                        );
                      }
                      return list.map((repo) => (
                        <View
                          key={repo.repoId}
                          onPress={() => void openRepository(repo.path)}
                          class={() =>
                            `flex-row items-center justify-between px-3 py-2 border-b ${palette().border}`
                          }
                        >
                          <View class="flex-col gap-0.5">
                            <Text class={() => `text-xs font-medium ${palette().text}`}>
                              {repo.isFavorite ? `★ ${repo.name}` : repo.name}
                            </Text>
                            <Text class={() => `text-[11px] ${palette().textMuted}`}>
                              {repo.path}
                            </Text>
                          </View>
                          <Badge label={repo.branch} tone="accent" />
                        </View>
                      ));
                    }}
                  </Scroll>
                </View>
              </View>
            );
          }

          const scope = currentScope();

          return (
            <View class="flex-1 flex-row min-h-0">
              {/* Left Rail: Zero-Copy Virtual Status Tree + Local Commit Box (Changes mode) */}
              {() =>
                activeMode() === "changes" && sidebarVisible() && scope ? (
                  <View
                    class={() =>
                      `w-72 border-r ${palette().border} ${palette().surface} flex-col min-h-0`
                    }
                  >
                    <View
                      class={() =>
                        `flex-row items-center justify-between px-3 py-2 border-b ${palette().border} gap-1.5`
                      }
                    >
                      <Input
                        class={() =>
                          `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                        }
                        placeholder="Filter files..."
                        value={() => scope.statusSummary().filterQuery}
                        onChange={({ value }: { value: string }) => scope.setFilter(value)}
                      />
                      <Button
                        label={() => (scope.statusSummary().treeMode ? "Tree" : "Flat")}
                        size="xs"
                        onPress={() =>
                          scope.setFilter(
                            scope.statusSummary().filterQuery,
                            !scope.statusSummary().treeMode,
                          )
                        }
                      />
                    </View>

                    <View
                      class={() =>
                        `flex-row items-center justify-between px-3 py-1 border-b ${palette().border}`
                      }
                    >
                      <Text class={() => `text-[11px] ${palette().textMuted}`}>
                        {() =>
                          `${scope.statusSummary().selectedCount}/${scope.statusSummary().totalFiles} selected`
                        }
                      </Text>
                      <View class="flex-row items-center gap-1">
                        <Button
                          label="All"
                          size="xs"
                          variant="ghost"
                          onPress={() => scope.selectAllForCommit(true)}
                        />
                        <Button
                          label="None"
                          size="xs"
                          variant="ghost"
                          onPress={() => scope.selectAllForCommit(false)}
                        />
                      </View>
                    </View>

                    <Scroll class="flex-1 min-h-0">
                      {() =>
                        scope.visibleStatusRows().map((row) => {
                          if (row.kind === "group" || row.kind === "dir") {
                            return (
                              <View
                                key={row.rowId}
                                onPress={() => scope.toggleRowExpanded(row.rowId)}
                                class={() =>
                                  `flex-row items-center justify-between px-3 py-1 border-b ${palette().border} ${palette().surfaceSoft}`
                                }
                              >
                                <Text
                                  class={() =>
                                    `text-[11px] font-semibold ${palette().textSecondary}`
                                  }
                                >
                                  {`${row.expanded ? "▾" : "▸"} ${row.label}`}
                                </Text>
                                <Badge label={String(row.fileCount)} />
                              </View>
                            );
                          }
                          const isSelectedFile = () => scope.selectedFilePath() === row.path;
                          return (
                            <View
                              key={row.rowId}
                              class={() =>
                                `flex-row items-center gap-2 px-3 py-1 border-b ${palette().border} ${
                                  isSelectedFile() ? palette().accentSoftBg : ""
                                }`
                              }
                            >
                              <View
                                onPress={() => scope.toggleCommitSelection(row.path)}
                                class={() =>
                                  `w-4 h-4 rounded border items-center justify-center ${
                                    row.selectedForCommit
                                      ? `${palette().accentBg} border-[#6db6d8]`
                                      : palette().borderStrong
                                  }`
                                }
                              >
                                <Text class="text-[10px] font-bold text-[#10232c]">
                                  {row.selectedForCommit ? "✓" : ""}
                                </Text>
                              </View>
                              <Text
                                class={() =>
                                  `text-[11px] font-mono font-semibold w-4 ${gitStatusTextColor(row.statusCode)}`
                                }
                              >
                                {row.statusCode}
                              </Text>
                              <View
                                onPress={() => void scope.openFileDiff(row.path)}
                                class="flex-1"
                              >
                                <Text class={() => `text-xs ${palette().text}`}>{row.label}</Text>
                              </View>
                            </View>
                          );
                        })
                      }
                    </Scroll>

                    {/* Pure-Local Signal Commit Composer (canCommit < 0.05ms, zero I/O) */}
                    <View
                      class={() =>
                        `p-2.5 border-t ${palette().border} ${palette().surfaceSoft} flex-col gap-2`
                      }
                    >
                      <Input
                        class={() =>
                          `w-full px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
                        }
                        placeholder="Commit summary..."
                        value={() => scope.commitSummary()}
                        onChange={({ value }: { value: string }) => scope.commitSummary.set(value)}
                      />
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="flex-row items-center gap-1">
                          <Button
                            label="Amend"
                            size="xs"
                            active={() => scope.amend()}
                            onPress={() => scope.amend.set(!scope.amend())}
                          />
                          <Button
                            label="Sign"
                            size="xs"
                            active={() => scope.sign()}
                            onPress={() => scope.sign.set(!scope.sign())}
                          />
                        </View>
                        <Button
                          label={() =>
                            scope.committing()
                              ? "Committing..."
                              : `Commit (${scope.statusSummary().selectedCount})`
                          }
                          variant="primary"
                          size="xs"
                          disabled={() => !scope.canCommit()}
                          onPress={() => {
                            const head = activeRepository()?.head ?? "";
                            void scope.submitCommit(head);
                          }}
                        />
                      </View>
                    </View>
                  </View>
                ) : null
              }

              {/* Primary Heavy 120Hz Native GPUI View — strictly ONE mounted at a time */}
              <View class="flex-1 min-w-0 min-h-0 flex-row">
                <View class="flex-1 min-w-0 min-h-0 flex-col">
                  {() =>
                    activeMode() === "changes" ? (
                      <NativeDiffView
                        class="flex-1 min-h-0"
                        sessionId={() => activeDiffSessionId()}
                        layout={() => diffLayout()}
                        interactiveStaging={true}
                        onSelectLine={(e: { selectedCount: number }) => {
                          if (scope) {
                            scope.selectedDiffLineCount.set(e.selectedCount);
                          } else {
                            fallbackSelectedLines.set(e.selectedCount);
                          }
                        }}
                      />
                    ) : activeMode() === "history" ? (
                      <NativeCommitGraph
                        class="flex-1 min-h-0"
                        graphId={() => activeGraphId()}
                        selectedOid={() =>
                          scope ? scope.selectedCommitOid() : fallbackSelectedOid()
                        }
                        onSelectCommit={(e: { oid: string; subject: string }) => {
                          if (scope) {
                            scope.selectedCommitOid.set(e.oid);
                            scope.selectedCommitSubject.set(e.subject);
                          } else {
                            fallbackSelectedOid.set(e.oid);
                          }
                        }}
                      />
                    ) : (
                      <NativeConflictView
                        class="flex-1 min-h-0"
                        sessionId={() => desktopState().activeConflictSession}
                        revision={() => desktopState().revision}
                      />
                    )
                  }
                </View>

                {/* Right AST Outline Strip (powered by native Rust Tree-sitter) */}
                {() =>
                  activeMode() === "changes" && scope && scope.diffOutline().length > 0 ? (
                    <View
                      class={() =>
                        `w-56 border-l ${palette().border} ${palette().surface} flex-col min-h-0`
                      }
                    >
                      <View class={() => `px-3 py-1.5 border-b ${palette().border}`}>
                        <Text class={() => `text-[11px] font-semibold ${palette().textMuted}`}>
                          AST Structure Outline
                        </Text>
                      </View>
                      <Scroll class="flex-1">
                        {() =>
                          scope.diffOutline().map((item) => (
                            <View
                              key={item.id}
                              class={() =>
                                `flex-row items-center justify-between px-3 py-1 border-b ${palette().border}`
                              }
                            >
                              <Text class={() => `text-xs ${palette().text}`}>{item.name}</Text>
                              <Badge
                                label={item.status}
                                tone={
                                  item.status === "added"
                                    ? "success"
                                    : item.status === "removed"
                                      ? "danger"
                                      : "accent"
                                }
                              />
                            </View>
                          ))
                        }
                      </Scroll>
                    </View>
                  ) : null
                }
              </View>
            </View>
          );
        }}
      </View>

      {/* Command Palette Modal */}
      <Dialog
        open={() => commandPaletteOpen()}
        title={() => t("palette.title")}
        widthClass="w-[520px]"
        onClose={() => {
          toggleCommandPalette(false);
          paletteQuery.set("");
        }}
      >
        <Input
          class={() =>
            `w-full px-3 py-1.5 rounded border ${palette().borderStrong} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder={t("palette.placeholder")}
          value={() => paletteQuery()}
          onChange={({ value }: { value: string }) => paletteQuery.set(value)}
        />
        <Scroll class="max-h-64">
          {() => {
            const list = filterPaletteCommands(paletteCommands(), paletteQuery());
            if (list.length === 0) {
              return (
                <View class="py-4 items-center">
                  <Text class={() => `text-xs ${palette().textMuted}`}>
                    {() => t("palette.noMatch", { query: paletteQuery() })}
                  </Text>
                </View>
              );
            }
            return list.map((cmd) => (
              <View
                key={cmd.id}
                onPress={() => {
                  toggleCommandPalette(false);
                  paletteQuery.set("");
                  cmd.run();
                }}
                class={() =>
                  `flex-row items-center justify-between px-2.5 py-1.5 rounded border-b ${palette().border}`
                }
              >
                <Text class={() => `text-xs ${palette().text}`}>{cmd.title}</Text>
                {cmd.shortcut ? (
                  <Text class={() => `text-[11px] ${palette().textMuted}`}>{cmd.shortcut}</Text>
                ) : null}
              </View>
            ));
          }}
        </Scroll>
      </Dialog>

      {/* Keyboard Shortcuts Settings Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "shortcuts"}
        title={() => t("titlebar.settings")}
        subtitle="Customize keyboard shortcuts with live conflict validation"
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
            {shortcutActions.slice(0, 12).map((item) => (
              <ShortcutRecorder
                key={item.id}
                action={item.id}
                label={t(item.labelKey)}
              />
            ))}
          </View>
        </Scroll>
      </Dialog>

      {/* Task Center Drawer Dialog */}
      <Dialog
        open={() => taskDrawerOpen()}
        title={() => t("titlebar.tasks")}
        widthClass="w-[500px]"
        onClose={() => toggleTaskDrawer(false)}
      >
        <Scroll class="max-h-64">
          {() => {
            const list = tasks();
            if (list.length === 0) {
              return (
                <View class="py-4 items-center">
                  <Text class={() => `text-xs ${palette().textMuted}`}>
                    No background Git tasks yet.
                  </Text>
                </View>
              );
            }
            return list.map((task) => (
              <View
                key={task.taskId}
                class={() =>
                  `flex-row items-center justify-between px-2.5 py-2 border-b ${palette().border}`
                }
              >
                <View class="flex-col gap-0.5">
                  <Text class={() => `text-xs font-medium ${palette().text}`}>
                    {task.operation}
                  </Text>
                  <Text class={() => `text-[11px] ${palette().textMuted}`}>
                    {task.message || task.phase}
                  </Text>
                </View>
                <Badge
                  label={task.status}
                  tone={
                    task.status === "failed"
                      ? "danger"
                      : task.status === "succeeded"
                        ? "success"
                        : "accent"
                  }
                />
              </View>
            ));
          }}
        </Scroll>
      </Dialog>

      {/* Floating Toast Notification Stack */}
      <ToastHost />
    </View>
  );
}

mount(() => <App />);
