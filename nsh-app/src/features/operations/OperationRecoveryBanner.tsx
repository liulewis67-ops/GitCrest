// Active Durable Operations (SQLite 0020-0023) & Conflict Recovery Banner.
// Surfaces interrupted durable checkout/pull operations and waiting conflict tasks inline.

import { effect, signal, Text, View } from "nsh";
import { GitCrest, type DurableOperationDto, type PipelineRunDto } from "../../api/native";
import { Badge, Button } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  describeOperationStatus,
  describeOperationWaitReason,
  operationActionLabel,
} from "../tasks/TaskOperationsSection";
import { taskPhaseLabel } from "../tasks/taskPresentation";
import {
  activeRepoId,
  activeRepository,
  pushNotice,
  refreshTasks,
  waitingConflictTasks,
} from "../../stores";
import { palette } from "../../theme/tokens";

function isBannerPipelineRun(run: PipelineRunDto): boolean {
  if (run.status === "interrupted" || run.status === "waitingForConflicts") return true;
  if (run.status === "running" && run.executionMode === "switchInPlace") return true;
  return run.steps.some((step) => step.state === "cleanupRequired");
}

export function OperationRecoveryBanner() {
  const operations = signal<DurableOperationDto[]>([]);
  const pipelineRuns = signal<PipelineRunDto[]>([]);
  const busy = signal(false);

  let refreshSeq = 0;

  async function refreshOperations(repoId: string) {
    const reqId = ++refreshSeq;
    if (!repoId) {
      operations.set([]);
      pipelineRuns.set([]);
      return;
    }
    try {
      const [ops, runs] = await Promise.all([
        GitCrest.listActiveOperations(repoId).catch(() => [] as DurableOperationDto[]),
        GitCrest.listPipelineRuns(repoId, 10).catch(() => [] as PipelineRunDto[]),
      ]);
      if (reqId !== refreshSeq || activeRepoId() !== repoId) return;
      operations.set(ops);
      pipelineRuns.set(runs.filter(isBannerPipelineRun));
    } catch {
      if (reqId !== refreshSeq || activeRepoId() !== repoId) return;
      operations.set([]);
      pipelineRuns.set([]);
    }
  }

  effect(() => {
    const rid = activeRepoId();
    queueMicrotask(() => void refreshOperations(rid));
    if (!rid) return;
    const unsub = GitCrest.onGlobalEvent((ev) => {
      if (
        (ev.eventType.startsWith("pipeline.") ||
          ev.eventType.startsWith("operations.") ||
          ev.eventType.startsWith("task.")) &&
        (!ev.repoId || ev.repoId === rid)
      ) {
        queueMicrotask(() => void refreshOperations(rid));
      }
    });
    return () => {
      try {
        unsub?.();
      } catch {
        // Ignore cleanup errors
      }
    };
  });

  return (
    <View>
      {() => {
        const repoId = activeRepoId();
        const repo = activeRepository();
        if (!repoId || !repo) return null;

        const waitingTask = waitingConflictTasks().find((t) => t.repoId === repoId);
        const activeOps = operations();
        const activeRuns = pipelineRuns();
        const hasExternalConflict = repo.state !== "normal" && !waitingTask;

        if (!waitingTask && activeOps.length === 0 && activeRuns.length === 0 && !hasExternalConflict) {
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
                <View class="flex-row items-center gap-1.5 shrink-0">
                  <Button
                    label={() => uiText("解决冲突", "Resolve conflicts")}
                    icon="external"
                    size="xs"
                    variant="secondary"
                    disabled={() => busy()}
                    onPress={() => GitCrest.openConflictWindow(repoId, waitingTask.taskId, "")}
                  />
                  <Button
                    label={() => uiText("取消任务", "Cancel task")}
                    size="xs"
                    variant="ghost"
                    disabled={() => busy()}
                    onPress={async () => {
                      busy.set(true);
                      try {
                        await GitCrest.cancelTask(waitingTask.taskId);
                        await refreshTasks();
                        pushNotice(
                          "info",
                          uiText("已取消待处理任务", "Cancelled waiting task"),
                        );
                      } catch (err) {
                        pushNotice(
                          "error",
                          uiText("取消任务失败", "Cancel task failed"),
                          formatCoreError(err),
                        );
                      } finally {
                        busy.set(false);
                      }
                    }}
                  />
                </View>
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
                        pushNotice(
                          "info",
                          uiText("当前没有可接管的 Git 冲突操作", "No active Git conflict operation to adopt"),
                        );
                      }
                    } catch (err) {
                      pushNotice("error", uiText("接管操作失败", "Adopt failed"), formatCoreError(err));
                    } finally {
                      busy.set(false);
                    }
                  }}
                />
              </View>
            ) : null}

            {/* Durable SQLite 0020-0023 Operations Recovery */}
            {activeOps.map((op) => {
              const statusText = describeOperationStatus(op.status, op.allowedActions.length > 0);
              const phaseText = taskPhaseLabel(op.phase);
              const waitText = describeOperationWaitReason(op.waitReason);
              return (
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <Badge label={statusText} tone="warning" />
                    <Text class={`text-[13px] font-medium ${palette().text}`}>
                      {op.commandLabel}
                    </Text>
                    <Text class={`text-[12px] truncate ${palette().textSecondary}`}>
                      {phaseText}
                      {waitText ? ` · ${waitText}` : ""}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    {op.allowedActions.slice(0, 4).map((act) => {
                      const label = operationActionLabel(act);
                      return (
                        <Button
                          label={label}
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
                              pushNotice(
                                "success",
                                uiText("已提交恢复操作", "Submitted recovery action"),
                                label,
                              );
                              void refreshTasks();
                              await refreshOperations(repoId);
                            } catch (err) {
                              pushNotice(
                                "error",
                                uiText("恢复操作失败", "Recovery action failed"),
                                formatCoreError(err),
                              );
                            } finally {
                              busy.set(false);
                            }
                          }}
                        />
                      );
                    })}
                  </View>
                </View>
              );
            })}

            {/* In-place / Recovery-required Pipeline Runs */}
            {activeRuns.map((run) => {
              const needsCleanup = run.steps.some((s) => s.state === "cleanupRequired");
              return (
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <Badge
                      label={
                        run.executionMode === "switchInPlace"
                          ? uiText("就地自动化", "In-place hook")
                          : uiText("自动化恢复", "Hook recovery")
                      }
                      tone={needsCleanup ? "danger" : "warning"}
                    />
                    <Text class={`text-[13px] font-medium truncate ${palette().text}`}>
                      {run.ruleName} · {run.sourceBranch}
                    </Text>
                    <Text class={`text-[12px] truncate ${palette().textSecondary}`}>
                      {run.status === "running"
                        ? uiText("正在当前工作树就地执行，请等待切回原分支…", "Running in place on your working tree; wait before editing…")
                        : run.recovery || run.status}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    {run.status !== "running" ? (
                      <>
                        <Button
                          label={() => uiText("继续", "Resume")}
                          size="xs"
                          variant="primary"
                          disabled={() => busy()}
                          onPress={async () => {
                            busy.set(true);
                            try {
                              await GitCrest.actPipelineRun(repoId, run.runId, "resume");
                              await refreshOperations(repoId);
                            } catch (err) {
                              pushNotice("error", uiText("恢复失败", "Resume failed"), formatCoreError(err));
                            } finally {
                              busy.set(false);
                            }
                          }}
                        />
                        <Button
                          label={() => uiText("跳过", "Skip")}
                          size="xs"
                          variant="secondary"
                          disabled={() => busy()}
                          onPress={async () => {
                            busy.set(true);
                            try {
                              await GitCrest.actPipelineRun(repoId, run.runId, "skipTarget");
                              await refreshOperations(repoId);
                            } catch (err) {
                              pushNotice("error", uiText("跳过失败", "Skip failed"), formatCoreError(err));
                            } finally {
                              busy.set(false);
                            }
                          }}
                        />
                        <Button
                          label={() => uiText(needsCleanup ? "放弃并清理" : "停止", needsCleanup ? "Discard" : "Stop")}
                          size="xs"
                          variant="danger"
                          disabled={() => busy()}
                          onPress={async () => {
                            busy.set(true);
                            try {
                              await GitCrest.actPipelineRun(
                                repoId,
                                run.runId,
                                needsCleanup ? "discard" : "stop",
                              );
                              await refreshOperations(repoId);
                            } catch (err) {
                              pushNotice("error", uiText("操作失败", "Action failed"), formatCoreError(err));
                            } finally {
                              busy.set(false);
                            }
                          }}
                        />
                      </>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        );
      }}
    </View>
  );
}
