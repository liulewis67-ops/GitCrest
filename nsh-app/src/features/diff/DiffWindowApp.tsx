// Standalone Reusable Read-Only DiffWindow (GPUI native window bound to `WindowCapability::DiffReadOnly`).
// Supports WorkingTree / Index / Commit / Range scopes, sibling tab discovery (up to 100 tabs),
// live tab push from Main Window via `host.on("diffTab")`, ImageDiff, Blame, and AST StructureOutline.

import { computed, effect, host, keymap, Scroll, reduceMotion, signal, Text, View } from "nsh";
import {
  GitCrest,
  isComparableImagePath,
  NativeDiffView,
  type BlameLineDto,
  type ImageDiffDto,
  type StructureOutlineItemDto,
} from "../../api/native";
import {
  Badge,
  BrandMark,
  Button,
  IconButton,
  Tabs,
  WindowCaptionControls,
} from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  cycleThemeMode,
  diffLayout,
  fullFileDiffMode,
  isMacPlatform,
  setDiffLayout,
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
    const currentActive = activeKey();
    for (const tab of incoming) {
      if (byKey.has(tab.key)) continue;
      if (next.length >= MAX_DIFF_TABS) {
        if (!focusLast) continue;
        const evictIdx = next.findIndex((t) => t.key !== currentActive);
        if (evictIdx >= 0) {
          const [evicted] = next.splice(evictIdx, 1);
          if (evicted) byKey.delete(evicted.key);
        } else {
          continue;
        }
      }
      byKey.set(tab.key, tab);
      next.push(tab);
    }
    tabs.set(next);
    if (focusLast && incoming.length > 0) {
      const targetKey = incoming[incoming.length - 1].key;
      if (byKey.has(targetKey)) {
        activeKey.set(targetKey);
      }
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

  const revision = signal(0);
  const liveEvent = signal(0);
  if (repoId) {
    let pending = false;
    GitCrest.onRepoEvent(repoId, (event) => {
      if (pending) return;
      if (event.eventType === "status.changed" && !event.fullRefresh && event.changedPaths?.length) {
        const path = activeTab()?.path.toLowerCase();
        if (path && !event.changedPaths.some((p) => p.toLowerCase() === path || path.startsWith(p.toLowerCase() + "/"))) return;
      }
      if (event.eventType === "status.changed" || event.eventType === "repository.updated" ||
          event.eventType === "events.resync" || event.eventType === "task.completed") {
        pending = true;
        setTimeout(() => {
          pending = false;
          liveEvent.set(event.seq);
        }, 8);
      }
    });
  }

  let diffRequestSeq = 0;
  let blameRequestSeq = 0;

  // Load diff whenever activeTab or fullFileDiffMode changes (strictly `readOnly: true`).
  effect(() => {
    const tab = activeTab();
    if (tab && (tab.scope === "workingTree" || tab.scope === "index" ||
        (tab.scope === "range" && !tab.toOid))) liveEvent();
    const full = fullFileDiffMode();
    const reqId = ++diffRequestSeq;
    queueMicrotask(() => {
      if (reqId !== diffRequestSeq) return;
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
            if (reqId !== diffRequestSeq) return;
            imageDiff.set(img);
            sessionId.set("");
            outline.set([]);
          })
          .catch((err) => {
            if (reqId !== diffRequestSeq) return;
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
          if (reqId !== diffRequestSeq) return;
          sessionId.set(res.sessionId);
          revision.set(revision() + 1);
          diffStats.set({
            rows: res.rows,
            added: res.addedCount,
            removed: res.removedCount,
            buildMs: res.buildMs,
          });
          void GitCrest.readDiffOutlineAsync(res.sessionId)
            .then((items) => {
              if (reqId === diffRequestSeq && sessionId() === res.sessionId) outline.set(items);
            })
            .catch(() => {});
        })
        .catch((err) => {
          if (reqId !== diffRequestSeq) return;
          errorText.set(formatCoreError(err));
        });
    });
  });

  // Load Blame when toggled on.
  effect(() => {
    const enabled = blameOn();
    const tab = activeTab();
    const reqId = ++blameRequestSeq;
    queueMicrotask(() => {
      if (reqId !== blameRequestSeq) return;
      if (!enabled || !tab || tab.scope === "range") {
        blameLines.set([]);
        return;
      }
      void GitCrest.readFileBlame(repoId, tab.path, tab.commitOid, true)
        .then((lines) => {
          if (reqId === blameRequestSeq) blameLines.set(lines);
        })
        .catch(() => {
          if (reqId === blameRequestSeq) blameLines.set([]);
        });
    });
  });

  return (
    <View class={`flex-1 flex-col min-h-0 ${palette().canvas} ${palette().text}`}>
      {/* DiffWindow Self-Drawn Frameless Header Bar (aligned to 40px Main Titlebar + macOS traffic lights) */}
      <View
        desktop={{ windowDrag: true }}
        class={`h-[40px] flex-row items-center justify-between ${isMacPlatform() ? "pl-[76px]" : "pl-3.5"} pr-0 border-t ${palette().border} border-b ${palette().border} ${palette().canvas} gap-3`}
      >
        <View class="flex-row items-center gap-2.5 flex-1 min-w-0 overflow-hidden">
          <BrandMark size={20} />
          <Text class={`text-[13px] font-semibold shrink-0 max-w-[55%] truncate ${palette().text}`}>
            {() => (activeTab() ? fileBasename(activeTab()!.path) : "Diff")}
          </Text>
          <Text class={`text-[12px] font-mono flex-1 min-w-0 truncate ${palette().textMuted}`}>
            {() => {
              const p = activeTab()?.path ?? "";
              const slash = p.lastIndexOf("/");
              return slash > 0 ? p.slice(0, slash) : "";
            }}
          </Text>
          <View
            class={`shrink-0 px-2 py-0.5 rounded-full border ${palette().border}`}
          >
            <Text class={`text-[12px] leading-tight whitespace-nowrap ${palette().textMuted}`}>
              {() => uiText("只读", "Read-only")}
            </Text>
          </View>
        </View>

        <View desktop={{ windowDrag: false }} class="shrink-0 flex-row items-center h-full gap-2">
          {() =>
            !imageDiff() && sessionId() ? (
              <View class="shrink-0 flex-row items-center gap-1.5 mr-1">
                <Text class={`text-[12px] font-mono whitespace-nowrap ${palette().successText}`}>
                  +{diffStats().added}
                </Text>
                <Text class={`text-[12px] font-mono whitespace-nowrap ${palette().dangerText}`}>
                  -{diffStats().removed}
                </Text>
              </View>
            ) : null
          }

          <View
            class={`shrink-0 flex-row items-center gap-0.5 p-[2px] rounded-full ${
              palette().mode === "dark" ? palette().surfaceSoft : palette().surface
            }`}
          >
            <View
              onPress={() => setDiffLayout("split")}
              class={`px-2.5 h-[24px] items-center justify-center rounded-full cursor-pointer ${
                diffLayout() === "split"
                  ? `${palette().surfaceRaised} shadow-sm`
                  : palette().hoverSurface
              }`}
            >
              <Text
                class={`text-[12px] leading-tight whitespace-nowrap ${
                  diffLayout() === "split"
                    ? `font-medium ${palette().text}`
                    : palette().textMuted
                }`}
              >
                {() => t("dw.split")}
              </Text>
            </View>
            <View
              onPress={() => setDiffLayout("unified")}
              class={`px-2.5 h-[24px] items-center justify-center rounded-full cursor-pointer ${
                diffLayout() === "unified"
                  ? `${palette().surfaceRaised} shadow-sm`
                  : palette().hoverSurface
              }`}
            >
              <Text
                class={`text-[12px] leading-tight whitespace-nowrap ${
                  diffLayout() === "unified"
                    ? `font-medium ${palette().text}`
                    : palette().textMuted
                }`}
              >
                {() => t("dw.unified")}
              </Text>
            </View>
          </View>

          <Button
            label={() => (fullFileDiffMode() ? uiText("全文", "Full") : uiText("变更块", "Hunks"))}
            size="xs"
            variant="ghost"
            active={() => fullFileDiffMode()}
            onPress={toggleFullFileDiffMode}
          />
          <Button
            label={() => uiText("追溯", "Blame")}
            size="xs"
            variant="ghost"
            active={() => blameOn()}
            onPress={() => blameOn.set(!blameOn())}
          />
          <Button
            label={() => uiText("大纲", "Outline")}
            size="xs"
            variant="ghost"
            active={() => showOutline()}
            onPress={() => showOutline.set(!showOutline())}
          />
          <IconButton
            svgIcon={() => (themeMode() === "dark" ? "moon" : "sun")}
            iconSize={14}
            size="xs"
            tooltip={() => t("titlebar.theme")}
            onPress={cycleThemeMode}
          />
          <WindowCaptionControls />
        </View>
      </View>

      {/* Document Tabs Strip (v0.1.13 `.diffWindowTabs`) */}
      {() =>
        tabs().length > 1 ? (
          <View class={`h-[36px] flex-row items-end px-2.5 border-b ${palette().border} ${palette().canvas}`}>
            <Scroll smoothWheel horizontal class="flex-1 min-w-0 h-full">
              <Tabs
                variant="document"
                items={() =>
                  tabs().map((tab) => ({
                    id: tab.key,
                    label: fileBasename(tab.path),
                    dotColor:
                      tab.scope === "index"
                        ? palette().hex.green
                        : tab.scope === "workingTree"
                          ? palette().hex.amber
                          : palette().hex.accentStrong,
                    closable: tabs().length > 1,
                  }))
                }
                activeId={() => activeKey()}
                onSelect={(k) => activeKey.set(k)}
                onClose={(k) => closeTab(k)}
              />
            </Scroll>
          </View>
        ) : null
      }

      {/* Optional Blame Strip */}
      {() => {
        if (!blameOn()) return null;
        const lines = blameLines();
        const first = lines[0];
        return (
          <View
            class={`px-3 py-1 border-b ${palette().border} ${palette().surfaceSoft} flex-row items-center justify-between min-w-0`}
          >
            <Text class={`text-[12px] font-mono flex-1 min-w-0 truncate ${palette().textSecondary}`}>
              {first
                ? uiText(
                    `追溯 (${lines.length} 行): L${first.lineNumber} ${first.shortOid} · ${first.authorName} — ${first.summary}`,
                    `Blame (${lines.length} lines): L${first.lineNumber} ${first.shortOid} · ${first.authorName} — ${first.summary}`,
                  )
                : uiText("该文件暂无追溯注释记录。", "No blame metadata for this file.")}
            </Text>
          </View>
        );
      }}

      {/* Error Banner */}
      {() =>
        errorText() ? (
          <View class={`px-3 py-2 border-b ${palette().dangerBg} ${palette().dangerBorder}`}>
            <Text class={`text-[12px] ${palette().dangerText}`}>{() => errorText()}</Text>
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
                reduceMotion={reduceMotion()}
                class="flex-1 min-h-0"
                sessionId={sessionId()}
                revision={revision()}
                layout={diffLayout()}
                interactiveStaging={false}
                scrollToLine={scrollToLine()}
                windowRole="diff"
              />
            )
          }
        </View>
        {() =>
          showOutline() && outline().length > 0 ? (
            <StructureOutline
              side="right"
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
