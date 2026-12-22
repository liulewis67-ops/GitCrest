// Standalone Reusable Read-Only DiffWindow (GPUI native window bound to `WindowCapability::DiffReadOnly`).
// Supports WorkingTree / Index / Commit / Range scopes, sibling tab discovery (up to 100 tabs),
// live tab push from Main Window via `host.on("diffTab")`, ImageDiff, Blame, and AST StructureOutline.

import { computed, effect, host, keymap, Scroll, signal, Text, View } from "nsh";
import {
  GitCrest,
  isComparableImagePath,
  NativeDiffView,
  type BlameLineDto,
  type ImageDiffDto,
  type StructureOutlineItemDto,
} from "../../api/native";
import { Badge, Button, IconButton, Tabs } from "../../components";
import { formatCoreError } from "../../domain/i18n";
import {
  cycleThemeMode,
  diffLayout,
  fullFileDiffMode,
  themeMode,
  toggleDiffLayout,
  toggleFullFileDiffMode,
} from "../../stores";
import { palette } from "../../theme/tokens";
import { ImageDiffView } from "./ImageDiffView";
import { StructureOutline } from "./StructureOutline";

type DiffTabScope = "workingTree" | "index" | "commit" | "range";

interface DiffTab {
  key: string;
  path: string;
  scope: DiffTabScope;
  commitOid: string;
  fromOid: string;
  toOid: string;
}

const MAX_DIFF_TABS = 100;

function makeTabKey(tab: Omit<DiffTab, "key">): string {
  return `${tab.scope}:${tab.commitOid}:${tab.fromOid}:${tab.toOid}:${tab.path}`;
}

function fileBasename(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

export interface DiffWindowParams {
  repoId: string;
  path: string;
  scope: DiffTabScope;
  commitOid: string;
  fromOid: string;
  toOid: string;
}

export function DiffWindowApp(props: { initial: DiffWindowParams }) {
  const repoId = props.initial.repoId;
  const firstTab: DiffTab = {
    key: makeTabKey(props.initial),
    path: props.initial.path,
    scope: props.initial.scope,
    commitOid: props.initial.commitOid,
    fromOid: props.initial.fromOid,
    toOid: props.initial.toOid,
  };

  const tabs = signal<DiffTab[]>([firstTab]);
  const activeKey = signal(firstTab.key);
  const sessionId = signal("");
  const diffStats = signal({ rows: 0, added: 0, removed: 0, buildMs: 0 });
  const imageDiff = signal<ImageDiffDto | null>(null);
  const outline = signal<StructureOutlineItemDto[]>([]);
  const showOutline = signal(true);
  const scrollToLine = signal(0);
  const blameOn = signal(false);
  const blameLines = signal<BlameLineDto[]>([]);
  const errorText = signal("");

  const activeTab = computed(() => tabs().find((t) => t.key === activeKey()) ?? null);

  function addTabs(incoming: DiffTab[], focusLast: boolean) {
    const existing = tabs();
    const byKey = new Map(existing.map((t) => [t.key, t]));
    const next = [...existing];
    for (const tab of incoming) {
      if (!byKey.has(tab.key) && next.length < MAX_DIFF_TABS) {
        byKey.set(tab.key, tab);
        next.push(tab);
      }
    }
    tabs.set(next);
    if (focusLast && incoming.length > 0) {
      activeKey.set(incoming[incoming.length - 1].key);
    }
  }

  function closeTab(key: string) {
    const remaining = tabs().filter((t) => t.key !== key);
    tabs.set(remaining);
    if (activeKey() === key) {
      activeKey.set(remaining[remaining.length - 1]?.key ?? "");
    }
  }

  // Hydrate sibling tabs once for the initial scope using `DiffReadOnly` capability.
  void (async () => {
    if (!repoId) return;
    try {
      if (firstTab.scope === "commit" && firstTab.commitOid) {
        const detail = await GitCrest.readCommitDetail(repoId, firstTab.commitOid, true);
        addTabs(
          detail.files.map((f) => {
            const raw = {
              path: f.path,
              scope: "commit" as const,
              commitOid: firstTab.commitOid,
              fromOid: "",
              toOid: "",
            };
            return { key: makeTabKey(raw), ...raw };
          }),
          false,
        );
      } else if (firstTab.scope === "range" && firstTab.fromOid) {
        const cmp = await GitCrest.compareRevisions(
          repoId,
          firstTab.fromOid,
          firstTab.toOid,
          false,
          true,
        );
        addTabs(
          cmp.files.map((f) => {
            const raw = {
              path: f.path,
              scope: "range" as const,
              commitOid: "",
              fromOid: firstTab.fromOid,
              toOid: firstTab.toOid,
            };
            return { key: makeTabKey(raw), ...raw };
          }),
          false,
        );
      } else {
        const paths = await GitCrest.listDiffWindowStatusPaths(repoId);
        addTabs(
          paths.map((p) => {
            const raw = {
              path: p,
              scope: firstTab.scope,
              commitOid: "",
              fromOid: "",
              toOid: "",
            };
            return { key: makeTabKey(raw), ...raw };
          }),
          false,
        );
      }
    } catch {
      // Non-fatal: initial tab still loads cleanly
    }
  })();

  // Listen for live tab pushes when the main window reuses this DiffWindow for the same repoId.
  host.on<{
    repoId?: string;
    path?: string;
    scope?: DiffTabScope;
    commitOid?: string;
    fromOid?: string;
    toOid?: string;
  }>("diffTab", (payload) => {
    if (!payload || !payload.path || (payload.repoId && payload.repoId !== repoId)) return;
    const raw = {
      path: payload.path,
      scope: (payload.scope ?? "workingTree") as DiffTabScope,
      commitOid: payload.commitOid ?? "",
      fromOid: payload.fromOid ?? "",
      toOid: payload.toOid ?? "",
    };
    addTabs([{ key: makeTabKey(raw), ...raw }], true);
  });

  // Bind Mod+\ inside DiffWindow for instant Split/Unified layout toggle.
  try {
    keymap.bind("mod+\\", () => toggleDiffLayout());
  } catch {
    // Ignore if unsupported
  }

  // Load diff whenever activeTab or fullFileDiffMode changes (strictly `readOnly: true`).
  effect(() => {
    const tab = activeTab();
    const full = fullFileDiffMode();
    queueMicrotask(() => {
      if (!tab || !repoId) {
        sessionId.set("");
        imageDiff.set(null);
        outline.set([]);
        return;
      }

      errorText.set("");
      scrollToLine.set(0);

      if (isComparableImagePath(tab.path) && tab.scope !== "range") {
        void GitCrest.readImageDiff(repoId, tab.path, tab.scope, tab.commitOid, true)
          .then((img) => {
            imageDiff.set(img);
            sessionId.set("");
            outline.set([]);
          })
          .catch((err) => {
            imageDiff.set(null);
            errorText.set(formatCoreError(err));
          });
        return;
      }

      imageDiff.set(null);
      const loader =
        tab.scope === "commit" && tab.commitOid
          ? GitCrest.openCommitFileDiff(repoId, tab.commitOid, tab.path, full, true)
          : tab.scope === "range" && tab.fromOid
            ? GitCrest.openRangeFileDiff(repoId, tab.fromOid, tab.toOid, tab.path, full, true)
            : GitCrest.openScopedFileDiff(
                repoId,
                tab.path,
                tab.scope === "index" ? "index" : "workingTree",
                full,
                true,
              );

      void loader
        .then((res) => {
          sessionId.set(res.sessionId);
          diffStats.set({
            rows: res.rows,
            added: res.addedCount,
            removed: res.removedCount,
            buildMs: res.buildMs,
          });
          outline.set(GitCrest.readDiffOutline(res.sessionId));
        })
        .catch((err) => {
          errorText.set(formatCoreError(err));
        });
    });
  });

  // Load Blame when toggled on.
  effect(() => {
    const enabled = blameOn();
    const tab = activeTab();
    queueMicrotask(() => {
      if (!enabled || !tab || tab.scope === "range") {
        blameLines.set([]);
        return;
      }
      void GitCrest.readFileBlame(repoId, tab.path, tab.commitOid, true)
        .then((lines) => blameLines.set(lines))
        .catch(() => blameLines.set([]));
    });
  });

  return (
    <View class={`flex-1 flex-col min-h-0 ${palette().canvas} ${palette().text}`}>
      {/* DiffWindow Top Tab Bar */}
      <View
        class={`flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surface} gap-2`
        }
      >
        <View class="flex-row items-center gap-2 flex-1 min-w-0">
          <Badge label="Read-Only Diff" tone="accent" />
          <Scroll horizontal class="flex-1 min-w-0">
            <Tabs
              items={() =>
                tabs().map((tab) => ({
                  id: tab.key,
                  label: fileBasename(tab.path),
                  meta:
                    tab.scope === "commit"
                      ? tab.commitOid.slice(0, 7)
                      : tab.scope === "range"
                        ? "compare"
                        : tab.scope === "index"
                          ? "staged"
                          : undefined,
                  closable: tabs().length > 1,
                }))
              }
              activeId={() => activeKey()}
              onSelect={(k) => activeKey.set(k)}
              onClose={(k) => closeTab(k)}
            />
          </Scroll>
        </View>

        <View class="flex-row items-center gap-1.5">
          <Button
            label={() => (diffLayout() === "split" ? "Split" : "Unified")}
            size="xs"
            onPress={toggleDiffLayout}
          />
          <Button
            label={() => (fullFileDiffMode() ? "Full" : "Hunks")}
            size="xs"
            active={() => fullFileDiffMode()}
            onPress={toggleFullFileDiffMode}
          />
          <Button
            label="Blame"
            size="xs"
            active={() => blameOn()}
            onPress={() => blameOn.set(!blameOn())}
          />
          <Button
            label="Outline"
            size="xs"
            active={() => showOutline()}
            onPress={() => showOutline.set(!showOutline())}
          />
          <IconButton
            icon={() => (themeMode() === "dark" ? "◐" : "☀")}
            onPress={cycleThemeMode}
          />
        </View>
      </View>

      {/* Active File Path & Telemetry Sub-bar */}
      <View
        class={`flex-row items-center justify-between px-3 py-1 border-b ${palette().border} ${palette().surfaceSoft}`
        }
      >
        <Text class={`text-xs font-mono ${palette().textSecondary}`}>
          {() => activeTab()?.path ?? "No file selected"}
        </Text>
        <View class="flex-row items-center gap-2">
          {() =>
            !imageDiff() && sessionId() ? (
              <View class="flex-row items-center gap-1.5">
                <Text class={`text-[11px] font-mono ${palette().successText}`}>
                  +{diffStats().added}
                </Text>
                <Text class={`text-[11px] font-mono ${palette().dangerText}`}>
                  -{diffStats().removed}
                </Text>
                <Badge label={`${diffStats().rows} rows · ${diffStats().buildMs.toFixed(1)}ms`} />
              </View>
            ) : null
          }
        </View>
      </View>

      {/* Optional Blame Strip */}
      {() => {
        if (!blameOn()) return null;
        const lines = blameLines();
        const first = lines[0];
        return (
          <View
            class={`px-3 py-1 border-b ${palette().border} ${palette().surface} flex-row items-center justify-between`
            }
          >
            <Text class={`text-[11px] font-mono ${palette().textSecondary}`}>
              {first
                ? `Blame (${lines.length} lines): L${first.lineNumber} ${first.shortOid} · ${first.authorName} — ${first.summary}`
                : "No blame metadata for this file."}
            </Text>
          </View>
        );
      }}

      {/* Error Banner */}
      {() =>
        errorText() ? (
          <View class="px-3 py-2 bg-[#d98787]/15 border-b border-[#d98787]">
            <Text class={`text-xs ${palette().dangerText}`}>{() => errorText()}</Text>
          </View>
        ) : null
      }

      {/* Main 120Hz Diff Content + Optional AST Outline */}
      <View class="flex-1 flex-row min-h-0 min-w-0">
        <View class="flex-1 min-w-0 min-h-0 flex-col">
          {() =>
            imageDiff() ? (
              <ImageDiffView diff={() => imageDiff()} />
            ) : (
              <NativeDiffView
                class="flex-1 min-h-0"
                sessionId={sessionId()}
                layout={diffLayout()}
                interactiveStaging={false}
                scrollToLine={scrollToLine()}
              />
            )
          }
        </View>
        {() =>
          showOutline() && outline().length > 0 ? (
            <StructureOutline
              items={() => outline()}
              onSelectLine={(line) => {
                if (scrollToLine() === line) scrollToLine.set(0);
                scrollToLine.set(line);
              }}
            />
          ) : null
        }
      </View>
    </View>
  );
}
