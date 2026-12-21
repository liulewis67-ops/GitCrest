// Active Durable Operations (SQLite 0020-0023) & Conflict Recovery Banner.
// Surfaces interrupted durable checkout/pull operations and waiting conflict tasks inline.

import { effect, signal, Text, View } from "nsh";
import { GitCrest, type DurableOperationDto } from "../../api/native";
import { Badge, Button } from "../../components";
import { formatCoreError } from "../../domain/i18n";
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
    void refreshOperations(rid);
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
            class={() =>
              `flex-col gap-1 px-3 py-1.5 border-b border-amber-500/35 bg-amber-500/10`
            }
          >
            {/* Waiting Conflict Task -> Open Standalone ConflictWindow */}
            {waitingTask ? (
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2">
                  <Badge label="Conflict Waiting" tone="warning" />
                  <Text class={() => `text-xs font-medium ${palette().text}`}>
                    {waitingTask.operation}: {waitingTask.message || "Resolve conflicted files to continue."}
                  </Text>
                </View>
                <Button
                  label="Open Conflict Window ↗"
                  size="xs"
                  variant="primary"
                  onPress={() => GitCrest.openConflictWindow(repoId, waitingTask.taskId, "")}
                />
              </View>
            ) : null}

            {/* External / Pre-restart Git Operation Adoption */}
            {hasExternalConflict ? (
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2">
                  <Badge label={repo.state} tone="warning" />
                  <Text class={() => `text-xs ${palette().text}`}>
                    Repository has an active Git operation ({repo.state}). Adopt it to resolve conflicts in GitCrest.
                  </Text>
                </View>
                <Button
                  label="Adopt & Resolve ↗"
                  size="xs"
                  variant="primary"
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
              <View key={op.operationId} class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2">
                  <Badge label={op.status} tone="warning" />
                  <Text class={() => `text-xs font-medium ${palette().text}`}>
                    {op.commandLabel}
                  </Text>
                  <Text class={() => `text-[11px] ${palette().textMuted}`}>
                    phase: {op.phase}
                    {op.waitReason ? ` · ${op.waitReason}` : ""}
                  </Text>
                </View>
                <View class="flex-row items-center gap-1">
                  {op.allowedActions.slice(0, 4).map((act) => (
                    <Button
                      key={act}
                      label={act}
                      size="xs"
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
