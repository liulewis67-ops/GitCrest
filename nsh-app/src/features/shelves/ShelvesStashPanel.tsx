// Full-height ShelfCenter & StashList tabs inside CommitPanel (matching v0.1.13 `.shelvesBody` / `.stashBody`).

import { effect, Scroll, signal, Text, View } from "nsh";
import { GitCrest, type ShelfItemDto, type StashItemDto } from "../../api/native";
import { Badge, Button, IconButton } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import { openDialog, pushNotice, refreshTasks, type RepoWorkspaceScope } from "../../stores";
import { palette } from "../../theme/tokens";

export function ShelfCenter(props: { scope: RepoWorkspaceScope }) {
  const shelves = signal<ShelfItemDto[]>([]);
  const loading = signal(false);

  async function refresh() {
    loading.set(true);
    try {
      shelves.set(await GitCrest.listShelves(props.scope.repoId));
    } catch (err) {
      pushNotice("error", "Could not load shelves", formatCoreError(err));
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
        class={`flex-row items-center justify-between px-3 py-2 border-b ${palette().border} ${palette().surfaceSoft}`}
      >
        <View class="flex-row items-center gap-1.5">
          <Text class={`text-[13px] font-semibold ${palette().text}`}>
            {() => uiText("搁置架", "Shelves")}
          </Text>
          <Badge label={() => String(shelves().length)} />
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            label={() => uiText("搁置", "Shelve")}
            icon="shelve"
            size="xs"
            variant="secondary"
            onPress={() => openDialog({ kind: "quickShelve", repoId: props.scope.repoId, paths: [] })}
          />
          <IconButton
            svgIcon="refresh"
            iconSize={13}
            size="xs"
            tooltip={() => uiText("刷新搁置列表", "Refresh shelves")}
            onPress={() => void refresh()}
          />
        </View>
      </View>

      <Scroll class="flex-1 min-h-0 p-2">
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
            <View class="flex-col gap-2">
              {list.map((shelf) => (
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().border} ${palette().surfaceRaised} flex-col gap-1.5`}
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class={`text-[13px] font-semibold truncate flex-1 ${palette().text}`}>
                      {shelf.name}
                    </Text>
                    <Badge label={`${shelf.paths.length} files`} tone="accent" />
                  </View>
                  {shelf.description ? (
                    <Text class={`text-[12px] ${palette().textSecondary}`}>{shelf.description}</Text>
                  ) : null}
                  <View class="flex-row items-center gap-1.5 pt-1 flex-wrap">
                    <Button
                      label={() => uiText("预览", "Preview")}
                      size="xs"
                      variant="secondary"
                      onPress={async () => {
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
                      }}
                    />
                    <Button
                      label={() => uiText("应用", "Apply")}
                      size="xs"
                      variant="primary"
                      onPress={async () => {
                        try {
                          const preview = await GitCrest.preflightApplyShelf(
                            props.scope.repoId,
                            shelf.shelfId,
                          );
                          const executeApply = async () => {
                            await GitCrest.applyShelfReviewed(
                              props.scope.repoId,
                              shelf.shelfId,
                              preview.expectedHeadOid,
                              preview.previewRevision,
                            );
                            pushNotice("success", uiText("已开始应用搁置", "Shelf apply started"), shelf.name);
                            void refreshTasks();
                            void props.scope.refreshStatus(true);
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
                    <Button
                      label={() => uiText("删除", "Delete")}
                      size="xs"
                      variant="danger"
                      onPress={() =>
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
                        })
                      }
                    />
                  </View>
                </View>
              ))}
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
      pushNotice("error", "Could not load stashes", formatCoreError(err));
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
        class={`flex-row items-center justify-between px-3 py-2 border-b ${palette().border} ${palette().surfaceSoft}`}
      >
        <View class="flex-row items-center gap-1.5">
          <Text class={`text-[13px] font-semibold ${palette().text}`}>
            {() => uiText("储藏 (Stash)", "Git Stash")}
          </Text>
          <Badge label={() => String(stashes().length)} />
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            label={() => uiText("储藏", "Stash")}
            icon="plus"
            size="xs"
            variant="secondary"
            onPress={() => openDialog({ kind: "createStash", repoId: props.scope.repoId })}
          />
          <IconButton
            svgIcon="refresh"
            iconSize={13}
            size="xs"
            tooltip={() => uiText("刷新储藏列表", "Refresh stashes")}
            onPress={() => void refresh()}
          />
        </View>
      </View>

      <Scroll class="flex-1 min-h-0 p-2">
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
            <View class="flex-col gap-2">
              {list.map((entry) => (
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().border} ${palette().surfaceRaised} flex-col gap-1.5`}
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class={`text-[12px] font-mono ${palette().accentStrongText}`}>
                      {`stash@{${entry.index}}`}
                    </Text>
                    {entry.branch ? <Badge label={entry.branch} tone="neutral" /> : null}
                  </View>
                  <Text class={`text-[13px] ${palette().text}`}>{entry.message}</Text>
                  <View class="flex-row items-center gap-1.5 flex-wrap pt-1">
                    <Button
                      label={() => uiText("预览", "Preview")}
                      size="xs"
                      variant="secondary"
                      onPress={async () => {
                        try {
                          const preview = await GitCrest.previewStash(props.scope.repoId, entry.oid);
                          const warning = preview.operationInProgress
                            ? uiText(
                                "当前仓库存在进行中的操作或未解决冲突，暂时无法应用此储藏。",
                                "An operation or conflict is currently in progress; this stash cannot be applied yet.",
                              )
                            : preview.overlappingDirtyPaths.length > 0
                              ? uiText(
                                  `以下 ${preview.overlappingDirtyPaths.length} 个文件在当前工作区已有未提交更改，应用时可能冲突：${preview.overlappingDirtyPaths.slice(0, 6).join(", ")}`,
                                  `${preview.overlappingDirtyPaths.length} file(s) already have local changes and may conflict: ${preview.overlappingDirtyPaths.slice(0, 6).join(", ")}`,
                                )
                              : undefined;
                          openDialog({
                            kind: "patchPreview",
                            title: `stash@{${entry.index}}`,
                            subtitle: entry.message,
                            paths: preview.paths,
                            warning,
                            patch: preview.patch,
                          });
                        } catch (err) {
                          pushNotice(
                            "error",
                            uiText("无法预览储藏内容", "Could not preview stash"),
                            formatCoreError(err),
                          );
                        }
                      }}
                    />
                    <Button
                      label={() => uiText("应用", "Apply")}
                      size="xs"
                      onPress={async () => {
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
                            await GitCrest.applyStash(props.scope.repoId, entry.oid, false);
                            pushNotice("success", uiText("已开始应用储藏", "Stash apply started"));
                            void refreshTasks();
                            void props.scope.refreshStatus(true);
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
                      }}
                    />
                    <Button
                      label={() => uiText("弹出", "Pop")}
                      size="xs"
                      variant="primary"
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
                            await GitCrest.applyStash(props.scope.repoId, entry.oid, true);
                            pushNotice("success", uiText("已开始弹出储藏", "Stash pop started"));
                            void refreshTasks();
                            await refresh();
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
                    <Button
                      label={() => uiText("转搁置", "To shelf")}
                      size="xs"
                      variant="ghost"
                      onPress={async () => {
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
                      }}
                    />
                    <Button
                      label={() => uiText("丢弃", "Drop")}
                      size="xs"
                      variant="danger"
                      onPress={() =>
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
                        })
                      }
                    />
                  </View>
                </View>
              ))}
            </View>
          );
        }}
      </Scroll>
    </View>
  );
}
