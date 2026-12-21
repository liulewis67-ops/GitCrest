// Automations & Pipelines Panel:
// Hook/Pipeline rules CRUD (repo & global), manual run execution, run recovery actions,
// and 120Hz <NativeLogConsole /> streaming step execution logs.

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  NativeLogConsole,
  type PipelineRuleDto,
  type PipelineRunDto,
} from "../../api/native";
import { Badge, Button } from "../../components";
import { formatCoreError } from "../../domain/i18n";
import { activeRepository, pushNotice } from "../../stores";
import { palette } from "../../theme/tokens";

export function AutomationsPanel() {
  const scopeTab = signal<"repo" | "global">("repo");
  const rules = signal<PipelineRuleDto[]>([]);
  const runs = signal<PipelineRunDto[]>([]);
  const selectedRunId = signal<string>("");
  const logRevision = signal(1);
  const loading = signal(false);

  // Add-rule draft state
  const newName = signal("");
  const newTrigger = signal<"afterPush" | "afterCommit">("afterPush");
  const newPattern = signal("feature/*");
  const newTargetBranch = signal("develop");
  const newTargetRemote = signal("origin");
  const newCmdProgram = signal("");
  const newCmdArgs = signal("");

  function currentRepoId(): string {
    return scopeTab() === "repo" ? (activeRepository()?.repoId ?? "") : "";
  }

  function syncRunLogs(run: PipelineRunDto | undefined) {
    if (!run) return;
    const lines: string[] = [
      `$ pipeline "${run.ruleName}" [${run.executionMode}] (${run.status})`,
      `  source: ${run.sourceBranch} @ ${run.sourceOid.slice(0, 8)}`,
    ];
    for (const step of run.steps) {
      const prefix =
        step.state === "failed" || step.state === "cleanupRequired"
          ? "ERROR"
          : step.state === "succeeded" || step.state === "pushed"
            ? "✓"
            : ">";
      lines.push(
        `${prefix} step #${step.position + 1} -> ${step.remote}/${step.targetBranch} [${step.state}]${
          step.message ? `: ${step.message}` : ""
        }`,
      );
    }
    if (run.recovery) {
      lines.push(`WARN recovery required: ${run.recovery}`);
    }
    const rev = GitCrest.setLogConsole(`pipeline:${run.runId}`, `${run.ruleName} (${run.status})`, lines);
    logRevision.set(rev);
  }

  async function refresh() {
    loading.set(true);
    try {
      const rid = currentRepoId();
      if (scopeTab() === "repo" && !rid) {
        rules.set([]);
        runs.set([]);
        return;
      }
      const fetchedRules = await GitCrest.listPipelineRules(rid);
      rules.set(fetchedRules);
      if (activeRepository()?.repoId) {
        const fetchedRuns = await GitCrest.listPipelineRuns(activeRepository()!.repoId, 25);
        runs.set(fetchedRuns);
        const chosen =
          fetchedRuns.find((r) => r.runId === selectedRunId()) ?? fetchedRuns[0];
        if (chosen) {
          selectedRunId.set(chosen.runId);
          syncRunLogs(chosen);
        }
      }
    } catch (err) {
      pushNotice("error", "Could not load automation rules", formatCoreError(err));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    void scopeTab();
    void activeRepository()?.repoId;
    void refresh();
  });

  async function persistRules(nextRules: PipelineRuleDto[]) {
    const rid = currentRepoId();
    try {
      const saved = await GitCrest.savePipelineRulesJson(rid, JSON.stringify(nextRules));
      rules.set(saved);
      pushNotice("success", "Saved automation rules");
    } catch (err) {
      pushNotice("error", "Failed to save rules", formatCoreError(err));
    }
  }

  async function handleAddRule() {
    const name = newName().trim();
    const pattern = newPattern().trim();
    if (!name || !pattern) return;
    const targets = newTargetBranch().trim()
      ? [{ branch: newTargetBranch().trim(), remote: newTargetRemote().trim() || "origin" }]
      : [];
    const commands = newCmdProgram().trim()
      ? [
          {
            program: newCmdProgram().trim(),
            args: newCmdArgs()
              .trim()
              .split(/\s+/)
              .filter(Boolean),
            timeoutSeconds: 60,
          },
        ]
      : [];
    const rule: PipelineRuleDto = {
      ruleId: `rule-${Date.now()}`,
      name,
      enabled: true,
      triggerKind: newTrigger(),
      branchPattern: pattern,
      targets,
      commands,
      mergeMode: "noFastForward",
      commitMessageTemplate: "Merge branch '{source}' into {target}",
      pushAfterMerge: true,
      onConflict: "openResolver",
      afterConflictResolved: "ask",
      confirmation: "ask",
    };
    await persistRules([...rules(), rule]);
    newName.set("");
    newCmdProgram.set("");
    newCmdArgs.set("");
  }

  return (
    <View class="flex-col gap-4">
      <View class="flex-row items-center justify-between">
        <View class="flex-row items-center gap-1.5">
          <Button
            label="Repository Rules"
            size="xs"
            active={() => scopeTab() === "repo"}
            onPress={() => scopeTab.set("repo")}
          />
          <Button
            label="Global Rules"
            size="xs"
            active={() => scopeTab() === "global"}
            onPress={() => scopeTab.set("global")}
          />
        </View>
        <Button
          label={() => (loading() ? "Refreshing..." : "Refresh")}
          size="xs"
          variant="ghost"
          onPress={() => void refresh()}
        />
      </View>

      {/* Existing Rules */}
      <View class="flex-col gap-2">
        <Text class={() => `text-xs font-semibold ${palette().text}`}>
          Configured Hook & Merge Rules ({() => rules().length})
        </Text>
        {() => {
          const list = rules();
          if (list.length === 0) {
            return (
              <View class={() => `p-3 rounded border ${palette().border} ${palette().surfaceSoft}`}>
                <Text class={() => `text-xs ${palette().textMuted}`}>
                  No pipeline or hook rules configured for this scope.
                </Text>
              </View>
            );
          }
          const repo = activeRepository();
          return list.map((rule) => (
            <View
              key={rule.ruleId}
              class={() =>
                `p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-col gap-1.5`
              }
            >
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-1.5">
                  <Text class={() => `text-xs font-semibold ${palette().text}`}>{rule.name}</Text>
                  <Badge label={rule.triggerKind} tone="accent" />
                  <Badge label={rule.branchPattern} tone="neutral" />
                </View>
                <View class="flex-row items-center gap-1">
                  <Button
                    label={rule.enabled ? "Enabled" : "Disabled"}
                    size="xs"
                    active={rule.enabled}
                    onPress={() =>
                      void persistRules(
                        rules().map((r) =>
                          r.ruleId === rule.ruleId ? { ...r, enabled: !r.enabled } : r,
                        ),
                      )
                    }
                  />
                  {repo && repo.head ? (
                    <Button
                      label="Run Now"
                      size="xs"
                      variant="primary"
                      onPress={async () => {
                        try {
                          const run = await GitCrest.startPipelineRun(
                            repo.repoId,
                            rule.ruleId,
                            repo.branch,
                            repo.head,
                            "",
                          );
                          pushNotice("success", "Pipeline run started", rule.name);
                          selectedRunId.set(run.runId);
                          await refresh();
                        } catch (err) {
                          pushNotice("error", "Run failed", formatCoreError(err));
                        }
                      }}
                    />
                  ) : null}
                  <Button
                    label="Delete"
                    size="xs"
                    variant="danger"
                    onPress={() =>
                      void persistRules(rules().filter((r) => r.ruleId !== rule.ruleId))
                    }
                  />
                </View>
              </View>
              <Text class={() => `text-[11px] ${palette().textMuted}`}>
                Targets: {rule.targets.map((t) => `${t.remote}/${t.branch}`).join(", ") || "none"} ·
                Commands: {rule.commands.map((c) => c.program).join(", ") || "none"}
              </Text>
            </View>
          ));
        }}
      </View>

      {/* Add Rule Form */}
      <View class={() => `p-3 rounded-lg border ${palette().border} ${palette().surfaceSoft} flex-col gap-2`}>
        <Text class={() => `text-xs font-semibold ${palette().text}`}>Add Automation Rule</Text>
        <View class="flex-row items-center gap-1.5">
          <Input
            class={() =>
              `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Rule name (e.g. Auto-merge to develop)"
            value={() => newName()}
            onChange={({ value }: { value: string }) => newName.set(value)}
          />
          <Button
            label={() => (newTrigger() === "afterPush" ? "After Push" : "After Commit")}
            size="xs"
            onPress={() =>
              newTrigger.set(newTrigger() === "afterPush" ? "afterCommit" : "afterPush")
            }
          />
        </View>
        <View class="flex-row items-center gap-1.5">
          <Input
            class={() =>
              `w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Branch pattern (feature/*)"
            value={() => newPattern()}
            onChange={({ value }: { value: string }) => newPattern.set(value)}
          />
          <Input
            class={() =>
              `w-32 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Target branch"
            value={() => newTargetBranch()}
            onChange={({ value }: { value: string }) => newTargetBranch.set(value)}
          />
          <Input
            class={() =>
              `w-24 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Remote"
            value={() => newTargetRemote()}
            onChange={({ value }: { value: string }) => newTargetRemote.set(value)}
          />
        </View>
        <View class="flex-row items-center gap-1.5">
          <Input
            class={() =>
              `w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Optional hook command (e.g. pnpm)"
            value={() => newCmdProgram()}
            onChange={({ value }: { value: string }) => newCmdProgram.set(value)}
          />
          <Input
            class={() =>
              `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Command args (e.g. test --run)"
            value={() => newCmdArgs()}
            onChange={({ value }: { value: string }) => newCmdArgs.set(value)}
          />
          <Button
            label="Add Rule"
            size="xs"
            variant="primary"
            disabled={() => !newName().trim() || !newPattern().trim()}
            onPress={() => void handleAddRule()}
          />
        </View>
      </View>

      {/* Recent Runs & 120Hz NativeLogConsole */}
      <View class="flex-col gap-2">
        <Text class={() => `text-xs font-semibold ${palette().text}`}>
          Recent Pipeline Runs ({() => runs().length})
        </Text>
        <Scroll class="max-h-40">
          <View class="flex-col gap-1.5">
            {() => {
              const list = runs();
              if (list.length === 0) {
                return (
                  <Text class={() => `text-xs ${palette().textMuted}`}>
                    No pipeline executions recorded yet for the active repository.
                  </Text>
                );
              }
              return list.map((run) => (
                <View
                  key={run.runId}
                  onPress={() => {
                    selectedRunId.set(run.runId);
                    syncRunLogs(run);
                  }}
                  class={() =>
                    `p-2 rounded border cursor-pointer flex-row items-center justify-between gap-2 ${palette().border} ${
                      selectedRunId() === run.runId ? palette().surfaceRaised : palette().surfaceSoft
                    }`
                  }
                >
                  <View class="flex-col gap-0.5 flex-1">
                    <Text class={() => `text-xs font-medium ${palette().text}`}>
                      {run.ruleName} · {run.sourceBranch}
                    </Text>
                    <Text class={() => `text-[11px] ${palette().textMuted}`}>
                      {run.steps.length} step(s) · {run.executionMode}
                      {run.recovery ? ` · recovery: ${run.recovery}` : ""}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1">
                    {run.status === "interrupted" || run.status === "waitingForConflict" ? (
                      <>
                        <Button
                          label="Resume"
                          size="xs"
                          variant="primary"
                          onPress={() =>
                            void GitCrest.actPipelineRun(run.repoId, run.runId, "resume").then(() =>
                              refresh(),
                            )
                          }
                        />
                        <Button
                          label="Skip"
                          size="xs"
                          onPress={() =>
                            void GitCrest.actPipelineRun(run.repoId, run.runId, "skipTarget").then(
                              () => refresh(),
                            )
                          }
                        />
                        <Button
                          label="Stop"
                          size="xs"
                          variant="danger"
                          onPress={() =>
                            void GitCrest.actPipelineRun(run.repoId, run.runId, "stop").then(() =>
                              refresh(),
                            )
                          }
                        />
                      </>
                    ) : null}
                    <Badge
                      label={run.status}
                      tone={
                        run.status === "succeeded"
                          ? "success"
                          : run.status === "failed"
                            ? "danger"
                            : "warning"
                      }
                    />
                  </View>
                </View>
              ));
            }}
          </View>
        </Scroll>

        <View class="h-[180px] w-full">
          <NativeLogConsole
            class="flex-1 min-h-0"
            consoleId={() => (selectedRunId() ? `pipeline:${selectedRunId()}` : "pipeline:empty")}
            revision={() => logRevision()}
            followTail={true}
          />
        </View>
      </View>
    </View>
  );
}
