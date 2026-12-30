// Commit Inspector faithfully styled after v0.1.13 `.inspector` / `.commitDetails`.

import { Scroll, signal, Text, View } from "nsh";
import { GitCrest } from "../../api/native";
import { Badge, Button, ContextMenu, Icon, IconButton } from "../../components";
import { t, uiText } from "../../domain/i18n";
import { openDialog, pushNotice, type RepoWorkspaceScope } from "../../stores";
import { palette } from "../../theme/tokens";
import { buildCommitActionItems } from "./commitMenuItems";

function formatCommitDate(ms: number): string {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

function splitFilePath(path: string): { name: string; dir: string } {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return { name: path, dir: "" };
  return { name: path.slice(slash + 1), dir: path.slice(0, slash) };
}

export interface CommitInspectorProps {
  scope: RepoWorkspaceScope;
}

export function CommitInspector(props: CommitInspectorProps) {
  const actionsOpen = signal(false);

  return (
    <View
      class={`flex-1 min-h-0 min-w-0 ${palette().surface} flex-col`}
    >
      {/* 36px Inspector Header with CommitActionsMenu (`...`, v0.1.13) */}
      <View
        class={`relative z-30 h-[36px] flex-row items-center justify-between gap-2 px-3 border-b ${palette().border} min-w-0`}
      >
        <Text class={`text-[13px] font-semibold flex-1 min-w-0 truncate ${palette().text}`}>
          {() => uiText("提交详情", "Commit details")}
        </Text>
        {() => {
          if (props.scope.commitDetailError()) return null;
          const detail = props.scope.selectedCommitDetail();
          const oid = detail?.oid || props.scope.selectedCommitOid();
          if (!oid) return null;
          const subject = detail
            ? detail.message.split(/\r?\n/)[0] ?? ""
            : props.scope.selectedCommitSubject();
          return (
            <View class="relative shrink-0 flex-row items-center gap-1.5">
              <Badge label={detail ? detail.shortOid : oid.slice(0, 7)} tone="accent" />
              <IconButton
                svgIcon="more"
                iconSize={14}
                size="xs"
                tooltip={() => t("hv.actions")}
                active={() => actionsOpen()}
                onPress={() => actionsOpen.set(!actionsOpen())}
              />
              <ContextMenu
                open={() => actionsOpen()}
                onClose={() => actionsOpen.set(false)}
                widthClass="w-64"
                items={() =>
                  buildCommitActionItems(props.scope, {
                    oid,
                    subject,
                    parentOids: detail?.parents,
                  })
                }
              />
            </View>
          );
        }}
      </View>

      {() => {
        const selectedOid = props.scope.selectedCommitOid();
        const loading = props.scope.commitDetailLoading();
        const error = props.scope.commitDetailError();
        const detail = props.scope.selectedCommitDetail();

        if (!selectedOid && !detail) {
          return (
            <View class="flex-1 items-center justify-center p-6 flex-col gap-2">
              <View
                class={`w-[34px] h-[34px] rounded-full items-center justify-center ${palette().surfaceRaised}`}
              >
                <Icon name="commit" size={16} tone="muted" />
              </View>
              <Text class={`text-[13px] font-medium ${palette().textSecondary}`}>
                {() => t("cd.none")}
              </Text>
              <Text class={`text-[12px] text-center ${palette().textMuted}`}>
                {() => t("cd.noneHint")}
              </Text>
            </View>
          );
        }

        if (loading && (!detail || detail.oid !== selectedOid)) {
          return (
            <View class="flex-1 items-center justify-center p-6 flex-col gap-2">
              <Text class={`text-[12px] ${palette().textMuted}`}>{() => t("cd.loading")}</Text>
            </View>
          );
        }

        if (error && (!detail || detail.oid !== selectedOid)) {
          return (
            <View class="flex-1 items-center justify-center p-6 flex-col gap-2.5">
              <Text class={`text-[12px] text-center ${palette().dangerText}`}>{error}</Text>
              <Button
                label={() => t("hv.retryCommit")}
                size="xs"
                variant="secondary"
                onPress={() => void props.scope.inspectCommit(selectedOid)}
              />
            </View>
          );
        }

        if (!detail) return null;

        const lines = detail.message.split(/\r?\n/);
        const subject = lines[0] ?? "";
        const body = lines.slice(1).join("\n").trim();

        return (
          <View class="flex-1 flex-col min-h-0">
            {/* Metadata & Workflow Actions */}
            <View class={`p-3.5 border-b ${palette().border} flex-col gap-2.5`}>
              <Text class={`text-[14px] font-semibold leading-snug ${palette().text}`}>
                {subject}
              </Text>

              {body ? (
                <View class={`px-2.5 py-2 ${palette().radiusControl} ${palette().surfaceSoft} border-l-2 ${palette().borderStrong}`}>
                  <Text class={`text-[12px] leading-relaxed ${palette().textSecondary}`}>
                    {body}
                  </Text>
                </View>
              ) : null}

              <View class="flex-col gap-1">
                <Text class={`text-[12px] ${palette().textSecondary}`}>
                  {`${detail.authorName} <${detail.authorEmail}>`}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {formatCommitDate(detail.committedAtMs)}
                </Text>
                <View class="flex-row items-center gap-1.5 flex-wrap pt-0.5">
                  <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                    {detail.oid.slice(0, 14)}
                  </Text>
                  <Button
                    label={() => t("cd.copySha")}
                    icon="copy"
                    size="xs"
                    variant="ghost"
                    onPress={() => {
                      GitCrest.copyToClipboard(detail.oid);
                      pushNotice("info", uiText("已复制提交 SHA", "Copied commit SHA"), detail.shortOid);
                    }}
                  />
                  <Button
                    label={() => t("cd.copyMessage")}
                    size="xs"
                    variant="ghost"
                    onPress={() => {
                      GitCrest.copyToClipboard(detail.message);
                      pushNotice("info", uiText("已复制提交信息", "Copied commit message"));
                    }}
                  />
                </View>
              </View>

              {detail.parents.length > 0 ? (
                <View class="flex-row items-center gap-1 flex-wrap">
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() => uiText("父提交：", "Parents:")}
                  </Text>
                  {detail.parents.map((p) => (
                    <Button
                      label={p.slice(0, 7)}
                      size="xs"
                      variant="ghost"
                      onPress={() => void props.scope.inspectCommit(p)}
                    />
                  ))}
                </View>
              ) : null}

              {/* Focused High-Frequency Workflow Actions (Revert / Patch / Use msg live in header `···` menu) */}
              <View class="flex-row items-center gap-1.5 flex-wrap pt-0.5">
                <Button
                  label={() => uiText("遴选", "Cherry-pick")}
                  size="xs"
                  variant="ghost"
                  class={palette().surfaceSoft}
                  onPress={() =>
                    openDialog({
                      kind: "workflow",
                      repoId: props.scope.repoId,
                      action: "cherryPick",
                      targetOid: detail.oid,
                    })
                  }
                />
                <Button
                  label={() => uiText("标签", "Tag")}
                  icon="tag"
                  size="xs"
                  variant="ghost"
                  class={palette().surfaceSoft}
                  onPress={() =>
                    openDialog({ kind: "createTag", repoId: props.scope.repoId, oid: detail.oid })
                  }
                />
                <Button
                  label={() => uiText("对比", "Compare")}
                  size="xs"
                  variant="ghost"
                  class={palette().surfaceSoft}
                  onPress={() =>
                    openDialog({
                      kind: "compare",
                      repoId: props.scope.repoId,
                      base: detail.oid,
                      head: "HEAD",
                    })
                  }
                />
              </View>
            </View>

            {/* Changed Files Header */}
            <View
              class={`flex-row items-center justify-between gap-2 px-3 py-2 border-b ${palette().border} ${palette().surfaceSoft} min-w-0`}
            >
              <Text class={`text-[12px] font-semibold flex-1 min-w-0 truncate ${palette().textSecondary}`}>
                {() => uiText(`变更文件 (${detail.filesChanged})`, `Changed files (${detail.filesChanged})`)}
              </Text>
              <View class="flex-row items-center gap-2 shrink-0">
                <Text class={`text-[12px] font-mono ${palette().successText}`}>
                  +{detail.insertions}
                </Text>
                <Text class={`text-[12px] font-mono ${palette().dangerText}`}>
                  -{detail.deletions}
                </Text>
              </View>
            </View>

            {/* Changed Files List */}
            <Scroll smoothWheel class="flex-1 min-h-0 p-1.5">
              {detail.files.map((file) => {
                const isSelected = () => props.scope.selectedCommitFilePath() === file.path;
                const parts = splitFilePath(file.path);
                const dotColor =
                  file.additions > 0 && file.deletions === 0
                    ? palette().hex.gitAdded
                    : file.deletions > 0 && file.additions === 0
                      ? palette().hex.gitDeleted
                      : palette().hex.gitModified;
                return (
                  <View
                    class={`flex-row items-center justify-between px-2 py-1.5 my-[1px] rounded-[6px] gap-1.5 cursor-pointer ${
                      isSelected()
                        ? palette().accentSoftBg
                        : palette().hoverSoft
                    }`}
                  >
                    <View
                      onPress={() => void props.scope.openCommitFileDiff(detail.oid, file.path)}
                      class="flex-row items-center gap-2 flex-1 min-w-0"
                    >
                      <View
                        style={{ backgroundColor: dotColor }}
                        class="w-[6px] h-[6px] rounded-full shrink-0"
                      />
                      <View class="flex-col flex-1 min-w-0">
                        <Text
                          class={`text-[13px] truncate ${
                            isSelected()
                              ? `font-semibold ${palette().text}`
                              : `font-medium ${palette().text}`
                          }`}
                        >
                          {parts.name}
                        </Text>
                        {parts.dir ? (
                          <Text class={`text-[12px] truncate ${palette().textMuted}`}>
                            {parts.dir}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                    <View class="flex-row items-center gap-1 shrink-0">
                      {file.additions > 0 ? (
                        <Text class={`text-[12px] font-mono ${palette().successText}`}>
                          +{file.additions}
                        </Text>
                      ) : null}
                      {file.deletions > 0 ? (
                        <Text class={`text-[12px] font-mono ${palette().dangerText}`}>
                          -{file.deletions}
                        </Text>
                      ) : null}
                      <View class="opacity-50 hover:opacity-100">
                        <IconButton
                          svgIcon="external"
                          iconSize={13}
                          size="xs"
                          tooltip={() => t("ctx.openDiffWindow")}
                          onPress={() => {
                            GitCrest.openDiffWindow(
                              props.scope.repoId,
                              file.path,
                              "commit",
                              detail.oid,
                              "",
                              "",
                            );
                          }}
                        />
                      </View>
                    </View>
                  </View>
                );
              })}
            </Scroll>
          </View>
        );
      }}
    </View>
  );
}
