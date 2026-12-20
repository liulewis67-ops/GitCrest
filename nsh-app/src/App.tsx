// GitCrest NSH Mixed-Mode Workbench (Phase 1 — 120Hz GPUI Native Views Proof-of-Concept)
// Fine-grained Signals drive UI state with zero Virtual DOM diffing; heavy buffers (Diff Rope,
// 100k Commit Graph DAG, 3-Pane Conflict Buffer) live 100% in Rust Arc memory.

import { computed, mount, nativeComponent, nativeModule, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";

interface DesktopState {
  revision: number;
  repoId: string;
  repoPath: string;
  branch: string;
  totalFiles: number;
  totalBranches: number;
  openMs: number;
  activeDiffSession: string;
  activeDiffPath: string;
  activeDiffRows: number;
  activeDiffBuildMs: number;
  activeGraphId: string;
  activeGraphCommits: number;
  activeGraphLayoutMs: number;
  activeConflictSession: string;
  activeConflictBlocks: number;
  activeConflictDirty: boolean;
  activeConflictEol: string;
  coldStartMs: number;
}

interface StatusRowDto {
  path: string;
  statusCode: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

interface GitCrestApi {
  snapshot(): DesktopState;
  openRepo(path: string): Promise<DesktopState>;
  readStatusSlice(start: number, count: number): StatusRowDto[];
  openFileDiff(path: string): Promise<DesktopState>;
  loadBenchmarkDiff(lines: number): DesktopState;
  loadBenchmarkGraph(commits: number): DesktopState;
  conflictAction(action: string, blockIndex: number): DesktopState;
  on(event: "change", listener: (state: DesktopState) => void): () => void;
}

const { GitCrest } = nativeModule<{ GitCrest: GitCrestApi }>("gitcrest/core");

const NativeDiffView = nativeComponent<
  { sessionId: string; layout: "split" | "unified"; interactiveStaging: boolean },
  { selectLine: { rowIndex: number; selected: boolean; selectedCount: number } }
>("gitcrest.diffView", {
  props: ["sessionId", "layout", "interactiveStaging"],
  events: ["selectLine"],
});

const NativeCommitGraph = nativeComponent<
  { graphId: string; selectedOid: string },
  { selectCommit: { oid: string; row: number; subject: string } }
>("gitcrest.commitGraph", {
  props: ["graphId", "selectedOid"],
  events: ["selectCommit"],
});

const NativeConflictView = nativeComponent<
  { sessionId: string; revision: number },
  { dirtyChange: { dirty: boolean; remainingBlocks: number } }
>("gitcrest.conflictView", {
  props: ["sessionId", "revision"],
  events: ["dirtyChange"],
});

type ActiveTab = "changes" | "history" | "conflicts";

const desktopState = signal<DesktopState>(GitCrest.snapshot());
GitCrest.on("change", (next) => desktopState.set(next));

function TabButton(props: { label: string; active: () => boolean; onPress: () => void }) {
  return (
    <View
      onPress={props.onPress}
      class={() =>
        props.active()
          ? "px-3 py-1.5 rounded-md bg-blue-600"
          : "px-3 py-1.5 rounded-md bg-neutral-800"
      }
    >
      <Text class="text-xs font-medium text-white">{props.label}</Text>
    </View>
  );
}

function ActionChip(props: { label: string; onPress: () => void }) {
  return (
    <View
      onPress={props.onPress}
      class="px-2.5 py-1 rounded bg-neutral-800 border border-neutral-700"
    >
      <Text class="text-xs text-neutral-200">{props.label}</Text>
    </View>
  );
}

function App() {
  const activeTab = signal<ActiveTab>("changes");
  const diffLayout = signal<"split" | "unified">("split");
  const repoInput = signal("");
  const statusRows = signal<StatusRowDto[]>([]);
  const selectedCommitOid = signal("");
  const selectedCommitSubject = signal("");
  const selectedDiffLines = signal(0);
  const errorMessage = signal("");

  const headerStats = computed(() => {
    const s = desktopState();
    const cold = s.coldStartMs > 0 ? `Cold ${s.coldStartMs.toFixed(0)}ms` : "Starting";
    const repo = s.repoPath
      ? `${s.branch} (${s.totalFiles} files, ${s.totalBranches} branches, open ${s.openMs.toFixed(1)}ms)`
      : "Benchmark & PoC Mode";
    return `${cold} | ${repo}`;
  });

  async function handleOpenRepo() {
    const path = repoInput().trim();
    if (!path) return;
    errorMessage.set("");
    try {
      await GitCrest.openRepo(path);
      statusRows.set(GitCrest.readStatusSlice(0, 60));
    } catch (err) {
      errorMessage.set(String(err));
    }
  }

  async function handleSelectStatusFile(path: string) {
    errorMessage.set("");
    try {
      await GitCrest.openFileDiff(path);
      activeTab.set("changes");
    } catch (err) {
      errorMessage.set(String(err));
    }
  }

  return (
    <View class="flex-1 flex-col bg-neutral-950 text-neutral-100">
      {/* Top Toolbar */}
      <View class="flex-row items-center justify-between px-4 py-2.5 bg-neutral-900 border-b border-neutral-800 gap-3">
        <View class="flex-row items-center gap-2">
          <Text class="text-sm font-semibold text-white">GitCrest NSH</Text>
          <TabButton
            label="Changes (Diff)"
            active={() => activeTab() === "changes"}
            onPress={() => activeTab.set("changes")}
          />
          <TabButton
            label="History (100k Graph)"
            active={() => activeTab() === "history"}
            onPress={() => activeTab.set("history")}
          />
          <TabButton
            label="Conflicts (3-Pane)"
            active={() => activeTab() === "conflicts"}
            onPress={() => activeTab.set("conflicts")}
          />
        </View>

        <View class="flex-row items-center gap-2 flex-1 justify-end">
          <Input
            class="w-72 px-2.5 py-1 rounded bg-neutral-950 border border-neutral-700 text-xs text-neutral-100"
            placeholder="Open local repo path..."
            value={() => repoInput()}
            onChange={({ value }: { value: string }) => repoInput.set(value)}
          />
          <ActionChip label="Open" onPress={handleOpenRepo} />
        </View>
      </View>

      {/* Metrics & Benchmark Strip */}
      <View class="flex-row items-center justify-between px-4 py-1.5 bg-neutral-900/60 border-b border-neutral-800">
        <Text class="text-xs text-neutral-400">{() => headerStats()}</Text>
        <View class="flex-row items-center gap-2">
          {() =>
            activeTab() === "changes" ? (
              <View class="flex-row items-center gap-2">
                <ActionChip
                  label={diffLayout() === "split" ? "Layout: Split" : "Layout: Unified"}
                  onPress={() => diffLayout.set(diffLayout() === "split" ? "unified" : "split")}
                />
                <ActionChip label="10k Lines Diff" onPress={() => GitCrest.loadBenchmarkDiff(10_000)} />
                <ActionChip label="50k Lines Diff" onPress={() => GitCrest.loadBenchmarkDiff(50_000)} />
                <Text class="text-xs text-neutral-400">
                  {() =>
                    `${desktopState().activeDiffRows} rows (${desktopState().activeDiffBuildMs.toFixed(1)}ms) · ${selectedDiffLines()} selected`
                  }
                </Text>
              </View>
            ) : activeTab() === "history" ? (
              <View class="flex-row items-center gap-2">
                <ActionChip label="100k Commits" onPress={() => GitCrest.loadBenchmarkGraph(100_000)} />
                <Text class="text-xs text-neutral-400">
                  {() =>
                    `${desktopState().activeGraphCommits} commits (layout ${desktopState().activeGraphLayoutMs.toFixed(1)}ms)`
                  }
                </Text>
              </View>
            ) : (
              <View class="flex-row items-center gap-2">
                <ActionChip label="Accept Ours" onPress={() => GitCrest.conflictAction("ours", 1)} />
                <ActionChip label="Accept Theirs" onPress={() => GitCrest.conflictAction("theirs", 1)} />
                <ActionChip label="Smart Merge" onPress={() => GitCrest.conflictAction("smartMerge", 1)} />
                <ActionChip label="Undo" onPress={() => GitCrest.conflictAction("undo", 1)} />
                <Text class="text-xs text-neutral-400">
                  {() =>
                    `${desktopState().activeConflictBlocks} conflicts · ${desktopState().activeConflictEol}`
                  }
                </Text>
              </View>
            )
          }
        </View>
      </View>

      {() =>
        errorMessage() ? (
          <View class="px-4 py-1.5 bg-red-950 border-b border-red-800">
            <Text class="text-xs text-red-200">{() => errorMessage()}</Text>
          </View>
        ) : null
      }

      {/* Main Workbench Area — strictly mounts ONE active heavy view at a time */}
      <View class="flex-1 flex-row min-h-0">
        {() =>
          activeTab() === "changes" && statusRows().length > 0 ? (
            <View class="w-64 border-r border-neutral-800 bg-neutral-900/40 flex-col">
              <View class="px-3 py-1.5 border-b border-neutral-800">
                <Text class="text-xs font-medium text-neutral-400">
                  {() => `Changed Files (${desktopState().totalFiles})`}
                </Text>
              </View>
              <Scroll class="flex-1">
                {() =>
                  statusRows().map((row) => (
                    <View
                      key={row.path}
                      onPress={() => handleSelectStatusFile(row.path)}
                      class="flex-row items-center gap-2 px-3 py-1 border-b border-neutral-900"
                    >
                      <Text class="text-xs font-mono text-amber-400">{row.statusCode}</Text>
                      <Text class="text-xs text-neutral-200 flex-1">{row.path}</Text>
                    </View>
                  ))
                }
              </Scroll>
            </View>
          ) : null
        }

        <View class="flex-1 min-h-0">
          {() => {
            const tab = activeTab();
            const state = desktopState();
            if (tab === "changes") {
              return (
                <NativeDiffView
                  class="flex-1"
                  sessionId={state.activeDiffSession}
                  layout={diffLayout()}
                  interactiveStaging={true}
                  onSelectLine={(evt) => selectedDiffLines.set(evt.selectedCount)}
                />
              );
            }
            if (tab === "history") {
              return (
                <NativeCommitGraph
                  class="flex-1"
                  graphId={state.activeGraphId}
                  selectedOid={selectedCommitOid()}
                  onSelectCommit={(evt) => {
                    selectedCommitOid.set(evt.oid);
                    selectedCommitSubject.set(evt.subject);
                  }}
                />
              );
            }
            return (
              <NativeConflictView
                class="flex-1"
                sessionId={state.activeConflictSession}
                revision={state.revision}
              />
            );
          }}
        </View>
      </View>

      {/* Status Footer */}
      <View class="flex-row items-center justify-between px-4 py-1 bg-neutral-900 border-t border-neutral-800">
        <Text class="text-xs text-neutral-500">
          {() =>
            activeTab() === "history" && selectedCommitSubject()
              ? `Selected: ${selectedCommitOid().slice(0, 7)} — ${selectedCommitSubject()}`
              : `Active Diff: ${desktopState().activeDiffPath}`
          }
        </Text>
        <Text class="text-xs text-neutral-500">nsh-platform-gpui · 120Hz GPU · Zero-Copy Rust Core</Text>
      </View>
    </View>
  );
}

mount(App);
