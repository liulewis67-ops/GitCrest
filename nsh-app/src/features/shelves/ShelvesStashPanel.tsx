// Full-height ShelfCenter & StashList tabs inside CommitPanel (matching v0.1.13 `.shelvesBody` / `.stashBody`).

import { effect, Scroll, signal, Text, View } from "nsh";
import { GitCrest, type ShelfItemDto, type StashItemDto } from "../../api/native";
import { Badge, Button, IconButton, type MenuActionItem } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  eventMenuPoint,
  openDialog,
  openFloatingContextMenu,
  pushNotice,
  refreshTasks,
  upsertTask,
  waitForTaskCompletion,
  type PointerPositionEvent,
  type RepoWorkspaceScope,
} from "../../stores";
import { palette } from "../../theme/tokens";

export function ShelfCenter(props: { scope: RepoWorkspaceScope }) {
  const shelves = signal<ShelfItemDto[]>([]);
  const loading = signal(false);

  async function refresh() {
    loading.set(true);
    try {
      shelves.set(await GitCrest.listShelves(props.scope.repoId));
    } catch (err) {
      pushNotice("error", uiText("无法加载搁置列表", "Could not load shelves"), formatCoreError(err));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    void props.scope.repoId;
    queueMicrotask(() => void refresh());
  });

  return (
    <View class={`flex-1 flex-col min-h-0 ${palette().surface}`}>
      <View
        class={`flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`}
      >
        <Button
          label={() => uiText("新建搁置", "New shelf")}
          icon="shelve"
          size="xs"
          variant="ghost"
          onPress={() => openDialog({ kind: "quickShelve", repoId: props.scope.repoId, paths: [] })}
        />
        <View class="flex-row items-center gap-1.5">
          <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
            {() => String(shelves().length)}
          </Text>
          <IconButton
            svgIcon="refresh"
            iconSize={13}
            size="xs"
            tooltip={() => uiText("刷新搁置列表", "Refresh shelves")}
            onPress={() => void refresh()}
          />
        </View>
      </View>

      <Scroll smoothWheel class="flex-1 min-h-0 px-1.5 py-1">
        {() => {
          if (loading() && shelves().length === 0) {
            return (
              <View class="p-4">
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => uiText("正在加载搁置架…", "Loading shelves…")}
                </Text>
              </View>
            );
          }
          const list = shelves();
          if (list.length === 0) {
            return (
              <View class="p-4 flex-col gap-1">
                <Text class={`text-[13px] font-medium ${palette().textSecondary}`}>
                  {() => uiText("暂无已保存的搁置", "No saved shelves yet")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() =>
                    uiText(
                      "可在提交标签页中将进行中的改动保存为本地补丁。",
                      "Shelve files from the Commit tab to save work-in-progress patches locally.",
                    )
                  }
                </Text>
              </View>
            );
          }
          return (
            <View class="flex-col">
              {list.map((shelf) => {
                const openShelfMenu = (ev?: PointerPositionEvent) => {
                  const pt = eventMenuPoint(ev, 240, 220);
                  const items: MenuActionItem[] = [
                    {
                      id: "preview",
                      label: uiText("预览补丁", "Preview patch"),
                      icon: "changes",
                      onSelect: async () => {
                        try {
                          const detail = await GitCrest.getShelfDetail(
                            props.scope.repoId,
                            shelf.shelfId,
                          );
                          openDialog({
                            kind: "patchPreview",
                            title: uiText(`搁置预览：${detail.name}`, `Shelf Preview: ${detail.name}`),
                            subtitle: detail.description || undefined,
                            paths: detail.paths,
                            patch: detail.patch,
                          });
                        } catch (err) {
                          pushNotice(
                            "error",
                            uiText("无法读取搁置补丁", "Could not load shelf diff"),
                            formatCoreError(err),
                          );
                        }
                      },
                    },
                    {
                      id: "delete",
                      label: uiText("删除搁置…", "Delete shelf…"),
                      icon: "trash",
                      danger: true,
                      separatorBefore: true,
                      onSelect: () =>
                        openDialog({
                          kind: "confirmAction",
                          title: uiText(`删除搁置「${shelf.name}」`, `Delete shelf "${shelf.name}"`),
                          subtitle: uiText(
                            "删除后该搁置补丁无法恢复。",
                            "Deleting this shelf permanently removes its saved patch.",
                          ),
                          confirmLabel: uiText("确认删除", "Delete Shelf"),
                          danger: true,
                          onConfirm: async () => {
                            try {
                              await GitCrest.deleteShelf(props.scope.repoId, shelf.shelfId);
                              pushNotice("info", uiText("已删除搁置", "Shelf deleted"), shelf.name);
                              await refresh();
                            } catch (err) {
                              pushNotice(
                                "error",
                                uiText("删除搁置失败", "Delete shelf failed"),
                                formatCoreError(err),
                              );
                            }
                          },
                        }),
                    },
                  ];
                  openFloatingContextMenu({ x: pt.x, y: pt.y, width: 200, items });
                };

                return (
                  <View
                    onContextMenu={(ev?: PointerPositionEvent) => openShelfMenu(ev)}
                    class={`px-2 py-2.5 border-b ${palette().border} ${palette().hoverSoft} flex-col gap-1.5`}
                  >
                    <View class="flex-row items-center justify-between gap-2 min-w-0">
                      <Text class={`text-[13px] font-semibold truncate flex-1 min-w-0 ${palette().text}`}>
                        {shelf.name}
                      </Text>
                      <Text class={`text-[12px] font-mono shrink-0 ${palette().textMuted}`}>
                        {uiText(`${shelf.paths.length} 文件`, `${shelf.paths.length}f`)}
                      </Text>
                    </View>
                    {shelf.description ? (
                      <Text class={`text-[12px] ${palette().textSecondary}`}>{shelf.description}</Text>
                    ) : null}
                    <View class="flex-row items-center justify-between pt-0.5">
                      <Button
                        label={() => uiText("应用", "Apply")}
                        size="xs"
                        variant="secondary"
                        onPress={async () => {
                          try {
                            const preview = await GitCrest.preflightApplyShelf(
                              props.scope.repoId,
                              shelf.shelfId,
                            );
                            const executeApply = async () => {
                              const task = await GitCrest.applyShelfReviewed(
                                props.scope.repoId,
                                shelf.shelfId,
                                preview.expectedHeadOid,
                                preview.previewRevision,
                              );
                              upsertTask(task);
                              const done = await waitForTaskCompletion(task.taskId);
                              void refreshTasks();
                              void props.scope.refreshStatus(true);
                              if (done?.status === "succeeded") {
                                pushNotice("success", uiText("已应用搁置", "Shelf applied"), shelf.name);
                              } else if (done?.status === "waitingForInput") {
                                pushNotice(
                                  "warning",
                                  uiText("应用搁置产生冲突", "Shelf apply has conflicts"),
                                  done.message || shelf.name,
                                );
                              } else {
                                pushNotice(
                                  "error",
                                  uiText("应用搁置失败", "Shelf apply failed"),
                                  done?.message || undefined,
                                );
                              }
                            };
                            if (preview.canApplyCleanly) {
                              await executeApply();
                            } else if (preview.canApplyWithConflicts) {
                              openDialog({
                                kind: "confirmAction",
                                title: uiText(
                                  `应用搁置「${shelf.name}」可能产生冲突`,
                                  `Applying "${shelf.name}" may cause conflicts`,
                                ),
                                subtitle: uiText(
                                  "当前工作区或 HEAD 与保存该搁置时已发生变化，继续应用将保留冲突标记供你解决。",
                                  "Your working tree or HEAD has diverged since this shelf was saved. Continue to apply with conflict markers?",
                                ),
                                confirmLabel: uiText("仍要应用", "Apply Anyway"),
                                onConfirm: executeApply,
                              });
                            } else {
                              pushNotice(
                                "warning",
                                uiText("当前无法应用此搁置", "Cannot apply shelf right now"),
                                uiText(
                                  "请先完成进行中的 Git 操作或解决现有冲突。",
                                  "Finish any in-progress Git operation or resolve existing conflicts first.",
                                ),
                              );
                            }
                          } catch (err) {
                            pushNotice("error", uiText("应用搁置失败", "Apply shelf failed"), formatCoreError(err));
                          }
                        }}
                      />
                      <IconButton
                        svgIcon="more"
                        iconSize={13}
                        size="xs"
                        tooltip={() => uiText("更多搁置操作", "More shelf actions")}
                        onPress={(ev?: PointerPositionEvent) => openShelfMenu(ev)}
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          );
        }}
      </Scroll>
    </View>
  );
}

export function StashList(props: { scope: RepoWorkspaceScope }) {
  const stashes = signal<StashItemDto[]>([]);
  const loading = signal(false);

  async function refresh() {
    loading.set(true);
    try {
      stashes.set(await GitCrest.listStashes(props.scope.repoId));
    } catch (err) {
      pushNotice("error", uiText("无法加载储藏列表", "Could not load stashes"), formatCoreError(err));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    void props.scope.repoId;
    queueMicrotask(() => void refresh());
  });

  return (
    <View class={`flex-1 flex-col min-h-0 ${palette().surface}`}>
      <View
        class={`flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`}
      >
        <Button
          label={() => uiText("创建储藏", "New stash")}
          icon="plus"
          size="xs"
          variant="ghost"
          onPress={() => {
            const selected = GitCrest.selectedCommitPaths(props.scope.repoId);
            openDialog({
              kind: "createStash",
              repoId: props.scope.repoId,
              paths: selected.length > 0 ? selected : undefined,
              onCreated: () => {
                void refresh();
                void props.scope.refreshStatus(true);
              },
            });
          }}
        />
        <View class="flex-row items-center gap-1.5">
          <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
            {() => String(stashes().length)}
          </Text>
          <IconButton
            svgIcon="refresh"
            iconSize={13}
            size="xs"
            tooltip={() => uiText("刷新储藏列表", "Refresh stashes")}
            onPress={() => void refresh()}
          />
        </View>
      </View>

      <Scroll smoothWheel class="flex-1 min-h-0 px-1.5 py-1">
        {() => {
          if (loading() && stashes().length === 0) {
            return (
              <View class="p-4">
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => uiText("正在加载储藏列表…", "Loading stashes…")}
                </Text>
              </View>
            );
          }
          const list = stashes();
          if (list.length === 0) {
            return (
              <View class="p-4 flex-col gap-1">
                <Text class={`text-[13px] font-medium ${palette().textSecondary}`}>
                  {() => uiText("暂无储藏记录", "No stashes yet")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() =>
                    uiText(
                      "创建 Git 储藏以临时保存当前工作区改动。",
                      "Create a Git stash to temporarily set aside working tree changes.",
                    )
                  }
                </Text>
              </View>
            );
          }
          return (
            <View class="flex-col">
              {list.map((entry) => {
                const openStashMenu = (ev?: PointerPositionEvent) => {
                  const pt = eventMenuPoint(ev, 240, 260);
                  const items: MenuActionItem[] = [
                    {
                      id: "preview",
                      label: uiText("预览 / 部分恢复…", "Preview / Restore Files…"),
                      icon: "changes",
                      onSelect: () =>
                        openDialog({
                          kind: "stashRestore",
                          repoId: props.scope.repoId,
                          oid: entry.oid,
                          index: entry.index,
                          message: entry.message,
                          onRestored: () => void props.scope.refreshStatus(true),
                        }),
                    },
                    {
                      id: "apply",
                      label: uiText("应用（保留储藏）", "Apply (keep stash)"),
                      icon: "check",
                      onSelect: async () => {
                        try {
                          const preview = await GitCrest.previewStash(props.scope.repoId, entry.oid);
                          if (!preview.canApply) {
                            pushNotice(
                              "warning",
                              uiText("暂时无法应用储藏", "Cannot apply stash right now"),
                              uiText(
                                "请先完成进行中的 Git 操作或解决冲突。",
                                "Finish the running Git operation or resolve conflicts first.",
                              ),
                            );
                            return;
                          }
                          const runApply = async () => {
                            const task = await GitCrest.applyStash(
                              props.scope.repoId,
                              entry.oid,
                              false,
                              [],
                            );
                            upsertTask(task);
                            const done = await waitForTaskCompletion(task.taskId);
                            void refreshTasks();
                            void props.scope.refreshStatus(true);
                            if (done?.status === "succeeded") {
                              pushNotice("success", uiText("已应用储藏", "Stash applied"));
                            } else if (done?.status === "waitingForInput") {
                              pushNotice(
                                "warning",
                                uiText("应用储藏产生冲突", "Stash apply has conflicts"),
                                done.message || undefined,
                              );
                            } else {
                              pushNotice(
                                "error",
                                uiText("应用储藏失败", "Stash apply failed"),
                                done?.message || undefined,
                              );
                            }
                          };
                          if (preview.overlappingDirtyPaths.length > 0) {
                            openDialog({
                              kind: "confirmAction",
                              title: uiText(
                                `应用 stash@{${entry.index}} 存在文件重叠`,
                                `Apply stash@{${entry.index}} with overlapping edits?`,
                              ),
                              subtitle: uiText(
                                "以下文件在工作区中已有本地改动，应用储藏可能产生冲突：",
                                "The following files already have uncommitted changes and may conflict:",
                              ),
                              targets: preview.overlappingDirtyPaths,
                              confirmLabel: uiText("仍要应用", "Apply Anyway"),
                              onConfirm: runApply,
                            });
                          } else {
                            await runApply();
                          }
                        } catch (err) {
                          pushNotice("error", uiText("应用储藏失败", "Stash apply failed"), formatCoreError(err));
                        }
                      },
                    },
                    {
                      id: "to-shelf",
                      label: uiText("导入为搁置", "Import to shelf"),
                      icon: "shelve",
                      onSelect: async () => {
                        try {
                          const imported = await GitCrest.importStashToShelf(
                            props.scope.repoId,
                            entry.oid,
                            entry.message,
                            false,
                          );
                          pushNotice("success", uiText("已导入为搁置", "Imported stash to shelf"), imported.name);
                        } catch (err) {
                          pushNotice("error", uiText("导入失败", "Import failed"), formatCoreError(err));
                        }
                      },
                    },
                    {
                      id: "drop",
                      label: uiText("丢弃储藏…", "Drop stash…"),
                      icon: "trash",
                      danger: true,
                      separatorBefore: true,
                      onSelect: () =>
                        openDialog({
                          kind: "confirmAction",
                          title: uiText(`丢弃储藏 stash@{${entry.index}}`, `Drop stash@{${entry.index}}`),
                          subtitle: uiText(
                            "丢弃后该 Git 储藏条目将从 stash 列表移除。",
                            "Dropping removes this stash entry from Git's stash list.",
                          ),
                          detail: entry.message,
                          confirmLabel: uiText("确认丢弃", "Drop Stash"),
                          danger: true,
                          onConfirm: async () => {
                            try {
                              await GitCrest.dropStash(props.scope.repoId, entry.oid);
                              pushNotice("info", uiText("已丢弃储藏", "Stash dropped"));
                              await refresh();
                            } catch (err) {
                              pushNotice(
                                "error",
                                uiText("丢弃失败", "Drop failed"),
                                formatCoreError(err),
                              );
                            }
                          },
                        }),
                    },
                  ];
                  openFloatingContextMenu({ x: pt.x, y: pt.y, width: 220, items });
                };

                return (
                  <View
                    onContextMenu={(ev?: PointerPositionEvent) => openStashMenu(ev)}
                    class={`px-2 py-2.5 border-b ${palette().border} ${palette().hoverSoft} flex-col gap-1.5`}
                  >
                    <View class="flex-row items-center justify-between gap-2 min-w-0">
                      <Text class={`text-[12px] font-mono shrink-0 ${palette().accentStrongText}`}>
                        {`stash@{${entry.index}}`}
                      </Text>
                      {entry.branch ? (
                        <View class={`max-w-[130px] px-1.5 py-0.5 rounded-full ${palette().mutedChipBg} overflow-hidden`}>
                          <Text class={`text-[12px] leading-tight truncate ${palette().textSecondary}`}>
                            {entry.branch}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text class={`text-[13px] ${palette().text}`}>{entry.message}</Text>
                    <View class="flex-row items-center justify-between pt-0.5">
                      <Button
                        label={() => uiText("弹出", "Pop")}
                        size="xs"
                        variant="secondary"
                        onPress={async () => {
                          try {
                            const preview = await GitCrest.previewStash(props.scope.repoId, entry.oid);
                            if (!preview.canApply) {
                              pushNotice(
                                "warning",
                                uiText("暂时无法弹出储藏", "Cannot pop stash right now"),
                                uiText(
                                  "请先完成进行中的 Git 操作或解决冲突。",
                                  "Finish the running Git operation or resolve conflicts first.",
                                ),
                              );
                              return;
                            }
                            const runPop = async () => {
                              const task = await GitCrest.applyStash(
                                props.scope.repoId,
                                entry.oid,
                                true,
                                [],
                              );
                              upsertTask(task);
                              const done = await waitForTaskCompletion(task.taskId);
                              void refreshTasks();
                              await refresh();
                              void props.scope.refreshStatus(true);
                              if (done?.status === "succeeded") {
                                pushNotice("success", uiText("已弹出储藏", "Stash popped"));
                              } else if (done?.status === "waitingForInput") {
                                pushNotice(
                                  "warning",
                                  uiText("弹出储藏产生冲突", "Stash pop has conflicts"),
                                  done.message || undefined,
                                );
                              } else {
                                pushNotice(
                                  "error",
                                  uiText("弹出储藏失败", "Stash pop failed"),
                                  done?.message || undefined,
                                );
                              }
                            };
                            if (preview.overlappingDirtyPaths.length > 0) {
                              openDialog({
                                kind: "confirmAction",
                                title: uiText(
                                  `弹出 stash@{${entry.index}} 存在文件重叠`,
                                  `Pop stash@{${entry.index}} with overlapping edits?`,
                                ),
                                subtitle: uiText(
                                  "以下文件在工作区中已有本地改动，若发生冲突储藏条目将被保留：",
                                  "The following files already have local edits; if conflicts occur, the stash entry will be kept:",
                                ),
                                targets: preview.overlappingDirtyPaths,
                                confirmLabel: uiText("仍要弹出", "Pop Anyway"),
                                onConfirm: runPop,
                              });
                            } else {
                              await runPop();
                            }
                          } catch (err) {
                            pushNotice("error", uiText("弹出储藏失败", "Stash pop failed"), formatCoreError(err));
                          }
                        }}
                      />
                      <IconButton
                        svgIcon="more"
                        iconSize={13}
                        size="xs"
                        tooltip={() => uiText("更多储藏操作", "More stash actions")}
                        onPress={(ev?: PointerPositionEvent) => openStashMenu(ev)}
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          );
        }}
      </Scroll>
    </View>
  );
}
