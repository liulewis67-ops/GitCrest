// Active Durable Operations (SQLite 0020-0023) & Conflict Recovery Banner.
// Surfaces interrupted durable checkout/pull operations and waiting conflict tasks inline.

import { effect, signal, Text, View } from "nsh";
import { GitCrest, type DurableOperationDto } from "../../api/native";
import { Badge, Button } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  activeRepoId,
  activeRepository,
  pushNotice,
  refreshTasks,
  waitingConflictTasks,
} from "../../stores";
import { palette } from "../../theme/tokens";

export function OperationRecoveryBanner() {
  const operations = signal<DurableOperationDto[]>([]);
  const busy = signal(false);

  async function refreshOperations(repoId: string) {
    if (!repoId) {
      operations.set([]);
      return;
    }
    try {
      operations.set(await GitCrest.listActiveOperations(repoId));
    } catch {
      operations.set([]);
    }
  }

  effect(() => {
    const rid = activeRepoId();
    queueMicrotask(() => void refreshOperations(rid));
  });

  return (
    <View>
      {() => {
        const repoId = activeRepoId();
        const repo = activeRepository();
        if (!repoId || !repo) return null;

        const waitingTask = waitingConflictTasks().find((t) => t.repoId === repoId);
        const activeOps = operations();
        const hasExternalConflict = repo.state !== "normal" && !waitingTask;

        if (!waitingTask && activeOps.length === 0 && !hasExternalConflict) {
          return null;
        }

        return (
          <View
            class={`flex-col gap-1.5 px-4 py-2 border-b ${palette().conflictedBorder} ${palette().conflictedBg}`}
          >
            {/* Waiting Conflict Task -> Open Standalone ConflictWindow */}
            {waitingTask ? (
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Badge label={() => uiText("冲突", "Conflicts")} tone="conflicted" />
                  <Text class={`text-[13px] font-medium truncate ${palette().text}`}>
                    {waitingTask.operation}:{" "}
                    {waitingTask.message ||
                      uiText("请先解决冲突文件以继续。", "Resolve conflicted files to continue.")}
                  </Text>
                </View>
                <Button
                  label={() => uiText("解决冲突", "Resolve conflicts")}
                  icon="external"
                  size="xs"
                  variant="secondary"
                  onPress={() => GitCrest.openConflictWindow(repoId, waitingTask.taskId, "")}
                />
              </View>
            ) : null}

            {/* External / Pre-restart Git Operation Adoption */}
            {hasExternalConflict ? (
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Badge label={repo.state} tone="conflicted" />
                  <Text class={`text-[13px] truncate ${palette().textSecondary}`}>
                    {() =>
                      uiText(
                        `仓库存在进行中的 Git 操作（${repo.state}），接管后可在 GitCrest 中解决冲突。`,
                        `Repository has an active Git operation (${repo.state}). Adopt it to resolve conflicts in GitCrest.`,
                      )
                    }
                  </Text>
                </View>
                <Button
                  label={() => uiText("接管并解决", "Adopt & resolve")}
                  icon="external"
                  size="xs"
                  variant="secondary"
                  disabled={() => busy()}
                  onPress={async () => {
                    busy.set(true);
                    try {
                      const res = await GitCrest.adoptWorkflow(repoId);
                      void refreshTasks();
                      if (res.taskId) {
                        GitCrest.openConflictWindow(repoId, res.taskId, "");
                      } else {
                        pushNotice("info", "No active Git conflict operation to adopt");
                      }
                    } catch (err) {
                      pushNotice("error", "Adopt failed", formatCoreError(err));
                    } finally {
                      busy.set(false);
                    }
                  }}
                />
              </View>
            ) : null}

            {/* Durable SQLite 0020-0023 Operations Recovery */}
            {activeOps.map((op) => (
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Badge label={op.status} tone="warning" />
                  <Text class={`text-[13px] font-medium ${palette().text}`}>
                    {op.commandLabel}
                  </Text>
                  <Text class={`text-[12px] truncate ${palette().textSecondary}`}>
                    {op.phase}
                    {op.waitReason ? ` · ${op.waitReason}` : ""}
                  </Text>
                </View>
                <View class="flex-row items-center gap-1.5">
                  {op.allowedActions.slice(0, 4).map((act) => (
                    <Button
                      label={act}
                      size="xs"
                      variant="secondary"
                      disabled={() => busy()}
                      onPress={async () => {
                        busy.set(true);
                        try {
                          await GitCrest.submitOperationAction(
                            repoId,
                            op.operationId,
                            op.version,
                            act,
                          );
                          pushNotice("success", `Submitted recovery action`, act);
                          void refreshTasks();
                          await refreshOperations(repoId);
                        } catch (err) {
                          pushNotice("error", "Recovery action failed", formatCoreError(err));
                        } finally {
                          busy.set(false);
                        }
                      }}
                    />
                  ))}
                </View>
              </View>
            ))}
          </View>
        );
      }}
    </View>
  );
}
