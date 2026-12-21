// Commit Inspector: Full commit metadata, parents, action bar (Create Tag, Create Patch,
// Cherry-pick, Revert, Compare, Copy SHA, Use Message), and changed files list with DiffWindow pop-out.

import { Scroll, Text, View } from "nsh";
import { GitCrest } from "../../api/native";
import { Badge, Button, IconButton } from "../../components";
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

export interface CommitInspectorProps {
  scope: RepoWorkspaceScope;
}

export function CommitInspector(props: CommitInspectorProps) {
  return (
    <View
      class={() =>
        `w-80 border-l ${palette().border} ${palette().surface} flex-col min-h-0`
      }
    >
      <View
        class={() =>
          `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
        }
      >
        <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
          Commit Inspector
        </Text>
        {() => {
          const detail = props.scope.selectedCommitDetail();
          return detail ? <Badge label={detail.shortOid} tone="accent" /> : null;
        }}
      </View>

      {() => {
        const detail = props.scope.selectedCommitDetail();
        if (!detail) {
          return (
            <View class="flex-1 items-center justify-center p-6 flex-col gap-1">
              <Text class={() => `text-xs font-medium ${palette().textSecondary}`}>
                No commit selected
              </Text>
              <Text class={() => `text-[11px] text-center ${palette().textMuted}`}>
                Click any commit in the 120Hz graph to inspect metadata, changed files, and patches.
              </Text>
            </View>
          );
        }

        const lines = detail.message.split(/\r?\n/);
        const subject = lines[0] ?? "";
        const body = lines.slice(1).join("\n").trim();

        return (
          <View class="flex-1 flex-col min-h-0">
            {/* Metadata & Actions */}
            <View class={() => `p-3 border-b ${palette().border} flex-col gap-2`}>
              <Text class={() => `text-xs font-semibold ${palette().text}`}>{subject}</Text>
              {body ? (
                <View class={() => `p-2 rounded ${palette().canvas} border ${palette().border}`}>
                  <Text class={() => `text-[11px] font-mono ${palette().textSecondary}`}>
                    {body}
                  </Text>
                </View>
              ) : null}

              <View class="flex-col gap-0.5">
                <Text class={() => `text-[11px] ${palette().textSecondary}`}>
                  {`${detail.authorName} <${detail.authorEmail}>`}
                </Text>
                <Text class={() => `text-[10px] ${palette().textMuted}`}>
                  {formatCommitDate(detail.committedAtMs)}
                </Text>
                <View class="flex-row items-center gap-1.5 mt-0.5">
                  <Text class={() => `text-[10px] font-mono ${palette().textMuted}`}>
                    {detail.oid.slice(0, 16)}...
                  </Text>
                  <Button
                    label="Copy SHA"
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
                  <Text class={() => `text-[10px] ${palette().textMuted}`}>Parents:</Text>
                  {detail.parents.map((p) => (
                    <Button
                      key={p}
                      label={p.slice(0, 7)}
                      size="xs"
                      variant="ghost"
                      onPress={() => void props.scope.inspectCommit(p)}
                    />
                  ))}
                </View>
              ) : null}

              {/* Quick Commit Actions */}
              <View class="flex-row items-center gap-1 flex-wrap pt-1">
                <Button
                  label="Tag"
                  size="xs"
                  onPress={() =>
                    openDialog({ kind: "createTag", repoId: props.scope.repoId, oid: detail.oid })
                  }
                />
                <Button
                  label="Create Patch"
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
                  label="Use Msg"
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
              class={() =>
                `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
              }
            >
              <Text class={() => `text-[11px] font-semibold ${palette().textSecondary}`}>
                Changed Files ({detail.filesChanged})
              </Text>
              <View class="flex-row items-center gap-1.5">
                <Text class={() => `text-[11px] font-mono ${palette().successText}`}>
                  +{detail.insertions}
                </Text>
                <Text class={() => `text-[11px] font-mono ${palette().dangerText}`}>
                  -{detail.deletions}
                </Text>
              </View>
            </View>

            {/* Changed Files List */}
            <Scroll class="flex-1 min-h-0">
              {detail.files.map((file) => {
                const isSelected = () => props.scope.selectedCommitFilePath() === file.path;
                return (
                  <View
                    key={file.path}
                    class={() =>
                      `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} gap-1.5 ${
                        isSelected() ? palette().accentSoftBg : ""
                      }`
                    }
                  >
                    <View
                      onPress={() => void props.scope.openCommitFileDiff(detail.oid, file.path)}
                      class="flex-1 min-w-0"
                    >
                      <Text class={() => `text-xs font-mono ${palette().text}`}>{file.path}</Text>
                    </View>
                    <View class="flex-row items-center gap-1">
                      {file.additions >= 0 ? (
                        <Text class={() => `text-[10px] font-mono ${palette().successText}`}>
                          +{file.additions}
                        </Text>
                      ) : null}
                      {file.deletions >= 0 ? (
                        <Text class={() => `text-[10px] font-mono ${palette().dangerText}`}>
                          -{file.deletions}
                        </Text>
                      ) : null}
                      <IconButton
                        icon="↗"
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
