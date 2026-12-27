// Durable operations recovery section inside Task Center, faithfully aligned with v0.1.13
// (`src/features/operations/ui/OperationRecoveryList.tsx` & `RepositoryOperationsSection.tsx`).

import { effect, signal, Text, View } from "nsh";
import { GitCrest, type DurableOperationDto } from "../../api/native";
import { Button } from "../../components";
import { formatCoreError, t, type MessageKey } from "../../domain/i18n";
import { refreshTasks } from "../../stores";
import { mix } from "../../theme/color";
import { palette } from "../../theme/tokens";
import { failureCodeHint } from "./taskPresentation";

const OP_STATUS_KEYS: Record<string, MessageKey> = {
  queued: "op.status.queued",
  running: "op.status.running",
  waitingForInput: "op.status.waitingForInput",
  recoveryRequired: "op.status.recoveryRequired",
  succeeded: "op.status.succeeded",
  failed: "op.status.failed",
  cancelled: "op.status.cancelled",
};

const OP_WAIT_KEYS: Record<string, MessageKey> = {
  historyConflict: "op.wait.historyConflict",
  restoreConflict: "op.wait.restoreConflict",
  outcomeUnknown: "op.wait.outcomeUnknown",
  externalChange: "op.wait.externalChange",
  unsupportedPreservation: "op.wait.unsupportedPreservation",
  executionFailed: "op.wait.executionFailed",
};

const OP_KIND_KEYS: Record<string, MessageKey> = {
  reconcileRestoreConflict: "op.kind.reconcileRestoreConflict",
  reviewFetchedPull: "op.kind.reviewFetchedPull",
  fastForwardPull: "op.kind.fastForwardPull",
  rebasePull: "op.kind.rebasePull",
  mergePull: "op.kind.mergePull",
  preservePull: "op.kind.preservePull",
  continuePullRebase: "op.kind.continuePullRebase",
  continuePullMerge: "op.kind.continuePullMerge",
  abortPullRebase: "op.kind.abortPullRebase",
  abortPullMerge: "op.kind.abortPullMerge",
  cancelPreparation: "op.kind.cancelPreparation",
};

type RecoveryGroup = "continue" | "abort" | "reconcile" | "resume" | "other";

function classifyActionGroup(kind: string): RecoveryGroup {
  if (/abort|cancel/i.test(kind)) return "abort";
  if (/reconcile/i.test(kind)) return "reconcile";
  if (/resume/i.test(kind)) return "resume";
  if (/continue|preserve|fastForward|rebase|merge|review/i.test(kind)) return "continue";
  return "other";
}

export function operationActionLabel(kind: string): string {
  if (Object.prototype.hasOwnProperty.call(OP_KIND_KEYS, kind)) {
    return t(OP_KIND_KEYS[kind]);
  }
  const group = classifyActionGroup(kind);
  const groupKey: Record<RecoveryGroup, MessageKey> = {
    continue: "op.group.continue",
    abort: "op.group.abort",
    reconcile: "op.group.reconcile",
    resume: "op.group.resume",
    other: "op.group.other",
  };
  return t(groupKey[group]);
}

function actionLabel(kind: string): string {
  return operationActionLabel(kind);
}

export function describeOperationStatus(status: string, hasChoices = false): string {
  if (status === "running" && hasChoices) return t("op.status.awaitingChoice");
  return Object.prototype.hasOwnProperty.call(OP_STATUS_KEYS, status)
    ? t(OP_STATUS_KEYS[status])
    : status;
}

export function describeOperationWaitReason(waitReason?: string): string {
  if (!waitReason) return "";
  return Object.prototype.hasOwnProperty.call(OP_WAIT_KEYS, waitReason)
    ? t(OP_WAIT_KEYS[waitReason])
    : waitReason;
}

function describeOperationState(op: DurableOperationDto, hasChoices: boolean): string {
  const status = describeOperationStatus(op.status, hasChoices);
  const reason = describeOperationWaitReason(op.waitReason);
  return reason ? `${status} (${reason})` : status;
}

function isConflictWait(op: DurableOperationDto): boolean {
  return (
    op.status === "waitingForInput" &&
    (op.waitReason === "historyConflict" || op.waitReason === "restoreConflict")
  );
}

export interface TaskOperationsSectionProps {
  repoId: () => string;
  refreshToken: () => string;
}

export function TaskOperationsSection(props: TaskOperationsSectionProps) {
  const operations = signal<DurableOperationDto[]>([]);
  const error = signal("");
  const submittingId = signal("");

  let refreshSeq = 0;

  async function refresh(repoId: string) {
    const reqId = ++refreshSeq;
    if (!repoId) {
      operations.set([]);
      error.set("");
      return;
    }
    try {
      const list = await GitCrest.listActiveOperations(repoId);
      if (reqId !== refreshSeq || props.repoId() !== repoId) return;
      operations.set(list);
      error.set("");
    } catch (reason) {
      if (reqId !== refreshSeq || props.repoId() !== repoId) return;
      error.set(formatCoreError(reason));
    }
  }

  effect(() => {
    const rid = props.repoId();
    // Track refresh token so operation tasks finishing trigger a fresh read.
    void props.refreshToken();
    queueMicrotask(() => void refresh(rid));
  });

  async function submitAction(op: DurableOperationDto, kind: string) {
    submittingId.set(op.operationId);
    error.set("");
    try {
      await GitCrest.submitOperationAction(op.repoId, op.operationId, op.version, kind);
      void refreshTasks();
      await refresh(op.repoId);
    } catch (reason) {
      error.set(formatCoreError(reason));
    } finally {
      submittingId.set("");
    }
  }

  return (
    <>
      {() => {
        const list = operations();
        const err = error();
        if (list.length === 0 && !err) return null;
        const p = palette();
        const cardBg = mix(p.fullHex.surfaceRaised, p.fullHex.amber, 0.06);
        const cardBorder = mix(p.fullHex.line, p.fullHex.amber, 0.36);

        return (
          <View class="flex-col gap-2 min-w-0">
            <Text class={`px-0.5 text-[12px] font-semibold tracking-wide ${p.warningText}`}>
              {() => t("op.title")}
            </Text>

            {err ? (
              <View class={`px-3 py-2 rounded-[6px] border ${p.dangerBorder} ${p.dangerBg}`}>
                <Text class={`text-[12px] ${p.dangerText}`}>{err}</Text>
              </View>
            ) : null}

            {list.map((op) => {
              const actions = op.allowedActions;
              const hint = !isConflictWait(op) ? failureCodeHint(op.failureCode) : undefined;
              return (
                <View
                  style={{ backgroundColor: cardBg, borderColor: cardBorder }}
                  class="px-3.5 py-2.5 rounded-[8px] border flex-col gap-2 min-w-0"
                >
                  <View class="flex-col gap-1">
                    <Text class={`text-[12px] font-semibold ${p.text}`}>
                      {() =>
                        t("op.state", {
                          state: describeOperationState(op, actions.length > 0),
                        })
                      }
                    </Text>
                    {op.commandLabel ? (
                      <Text class={`text-[12px] ${p.textSecondary}`}>{op.commandLabel}</Text>
                    ) : null}
                    {hint ? <Text class={`text-[12px] ${p.textSecondary}`}>{hint}</Text> : null}
                    {op.retainedBackupCount > 0 ? (
                      <Text class={`text-[12px] ${p.textSecondary}`}>
                        {() => t("op.backups.retained", { count: String(op.retainedBackupCount) })}
                      </Text>
                    ) : null}
                    {isConflictWait(op) ? (
                      <Text class={`text-[12px] ${p.textSecondary}`}>
                        {() => t("op.hint.conflict")}
                      </Text>
                    ) : actions.length === 0 ? (
                      <Text class={`text-[12px] ${p.textMuted}`}>{() => t("op.noActions")}</Text>
                    ) : null}
                  </View>

                  {actions.length > 0 ? (
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      {actions.map((kind) => (
                        <Button
                          label={() => actionLabel(kind)}
                          variant={classifyActionGroup(kind) === "abort" ? "danger" : "secondary"}
                          size="xs"
                          disabled={() => submittingId() === op.operationId}
                          onPress={() => void submitAction(op, kind)}
                        />
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        );
      }}
    </>
  );
}
