// Commit Inspector faithfully styled after v0.1.13 `.inspector` / `.commitDetails`.

import { Scroll, Text, View } from "nsh";
import { GitCrest } from "../../api/native";
import { Badge, Button, Icon, IconButton } from "../../components";
import { openDialog, pushNotice, type RepoWorkspaceScope } from "../../stores";
import { palette } from "../../theme/tokens";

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
  return (
    <View
      class={`w-[300px] border-l ${palette().border} ${palette().surface} flex-col min-h-0`}
    >
      {/* 36px Inspector Header */}
      <View
        class={`h-[36px] flex-row items-center justify-between px-3 border-b ${palette().border}`}
      >
        <Text class={`text-[13px] font-semibold ${palette().text}`}>Commit details</Text>
        {() => {
          const detail = props.scope.selectedCommitDetail();
          return detail ? <Badge label={detail.shortOid} tone="accent" /> : null;
        }}
      </View>

      {() => {
        const detail = props.scope.selectedCommitDetail();
        if (!detail) {
          return (
            <View class="flex-1 items-center justify-center p-6 flex-col gap-2">
              <View
                class={`w-[34px] h-[34px] rounded-full items-center justify-center ${palette().surfaceRaised}`}
              >
                <Icon name="commit" size={16} tone="muted" />
              </View>
              <Text class={`text-[13px] font-medium ${palette().textSecondary}`}>
                No commit selected
              </Text>
              <Text class={`text-[12px] text-center ${palette().textMuted}`}>
                Select a commit in the graph to inspect its metadata and changed files.
              </Text>
            </View>
          );
        }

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
                <View class={`p-2.5 rounded-[5px] ${palette().canvas} border ${palette().border}`}>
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
                <View class="flex-row items-center gap-1.5 pt-0.5">
                  <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                    {detail.oid.slice(0, 14)}
                  </Text>
                  <Button
                    label="Copy SHA"
                    icon="copy"
                    size="xs"
                    variant="ghost"
                    onPress={() => {
                      GitCrest.copyToClipboard(detail.oid);
                      pushNotice("info", "Copied commit SHA", detail.shortOid);
                    }}
                  />
                </View>
              </View>

              {detail.parents.length > 0 ? (
                <View class="flex-row items-center gap-1 flex-wrap">
                  <Text class={`text-[12px] ${palette().textMuted}`}>Parents:</Text>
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

              {/* Workflow Actions */}
              <View class="flex-row items-center gap-1.5 flex-wrap pt-1">
                <Button
                  label="Tag"
                  icon="tag"
                  size="xs"
                  onPress={() =>
                    openDialog({ kind: "createTag", repoId: props.scope.repoId, oid: detail.oid })
                  }
                />
                <Button
                  label="Patch"
                  icon="download"
                  size="xs"
                  onPress={() => void props.scope.exportCommitPatch(detail.oid)}
                />
                <Button
                  label="Cherry-pick"
                  size="xs"
                  onPress={() => void props.scope.runCommitWorkflow("cherryPick", detail.oid)}
                />
                <Button
                  label="Revert"
                  size="xs"
                  onPress={() => void props.scope.runCommitWorkflow("revert", detail.oid)}
                />
                <Button
                  label="Compare"
                  size="xs"
                  onPress={() =>
                    openDialog({
                      kind: "compare",
                      repoId: props.scope.repoId,
                      base: detail.oid,
                      head: "HEAD",
                    })
                  }
                />
                <Button
                  label="Use msg"
                  size="xs"
                  variant="ghost"
                  onPress={() => {
                    props.scope.commitSummary.set(subject);
                    if (body) props.scope.commitDescription.set(body);
                    props.scope.mode.set("changes");
                    pushNotice("info", "Copied commit message to draft");
                  }}
                />
              </View>
            </View>

            {/* Changed Files Header */}
            <View
              class={`flex-row items-center justify-between px-3 py-2 border-b ${palette().border} ${palette().surfaceSoft}`}
            >
              <Text class={`text-[12px] font-semibold ${palette().textSecondary}`}>
                {`Changed files (${detail.filesChanged})`}
              </Text>
              <View class="flex-row items-center gap-2">
                <Text class={`text-[12px] font-mono ${palette().successText}`}>
                  +{detail.insertions}
                </Text>
                <Text class={`text-[12px] font-mono ${palette().dangerText}`}>
                  -{detail.deletions}
                </Text>
              </View>
            </View>

            {/* Changed Files List */}
            <Scroll class="flex-1 min-h-0 p-1.5">
              {detail.files.map((file) => {
                const isSelected = () => props.scope.selectedCommitFilePath() === file.path;
                const parts = splitFilePath(file.path);
                return (
                  <View
                    class={`flex-row items-center justify-between px-2 py-1.5 rounded-[5px] gap-1.5 cursor-pointer ${
                      isSelected()
                        ? `${palette().accentSoftBg} border-l-2 ${palette().accentBorder}`
                        : palette().hoverSoft
                    }`}
                  >
                    <View
                      onPress={() => void props.scope.openCommitFileDiff(detail.oid, file.path)}
                      class="flex-col flex-1 min-w-0"
                    >
                      <Text
                        class={`text-[13px] truncate ${
                          isSelected()
                            ? `font-semibold ${palette().text}`
                            : palette().textSecondary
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
                    <View class="flex-row items-center gap-1">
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
                      <IconButton
                        svgIcon="external"
                        iconSize={13}
                        size="xs"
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
                );
              })}
            </Scroll>
          </View>
        );
      }}
    </View>
  );
}
