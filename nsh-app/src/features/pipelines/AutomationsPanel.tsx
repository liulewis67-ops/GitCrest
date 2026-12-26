// Automations & Pipelines Panel aligned with Electron v0.1.13 (`DESIGN.md` Hook scope):
// Opens on Global (all projects) by default, clean segmented scope switch, consistent card & input tokens,
// 12px typography floor, manual run execution, recovery controls, and 120Hz <NativeLogConsole />.

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  NativeLogConsole,
  type PipelineRuleDto,
  type PipelineRunDto,
} from "../../api/native";
import { Badge, Button, IconButton } from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import { activeRepository, getOrCreateRepoScope, openDialog, pushNotice } from "../../stores";
import { palette } from "../../theme/tokens";

export function AutomationsPanel() {
  // Per DESIGN.md: Hook settings open on Global (all projects) by default.
  const scopeTab = signal<"global" | "project">("global");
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
    return scopeTab() === "project" ? (activeRepository()?.repoId ?? "") : "";
  }

  function currentProjectInfo(): { name: string; worktreeCount: number } | null {
    const repo = activeRepository();
    if (!repo) return null;
    const scope = getOrCreateRepoScope(repo.repoId);
    const worktrees = scope.worktrees();
    const mainWt = worktrees.find((w) => w.isMain);
    const name =
      (mainWt?.path.split(/[\\/]/).filter(Boolean).pop()) || repo.name;
    return { name, worktreeCount: worktrees.length };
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
    const rev = GitCrest.setLogConsole(
      `pipeline:${run.runId}`,
      `${run.ruleName} (${run.status})`,
      lines,
    );
    logRevision.set(rev);
  }

  async function refresh() {
    loading.set(true);
    try {
      const active = activeRepository();
      if (active) {
        const scope = getOrCreateRepoScope(active.repoId);
        if (scope.worktrees().length === 0) {
          void scope.refreshWorktrees();
        }
      }
      const rid = currentRepoId();
      if (scopeTab() === "project" && !rid) {
        rules.set([]);
        runs.set([]);
        return;
      }
      const fetchedRules = await GitCrest.listPipelineRules(rid);
      rules.set(fetchedRules);
      if (active?.repoId) {
        const fetchedRuns = await GitCrest.listPipelineRuns(active.repoId, 25);
        runs.set(fetchedRuns);
        const chosen = fetchedRuns.find((r) => r.runId === selectedRunId()) ?? fetchedRuns[0];
        if (chosen) {
          selectedRunId.set(chosen.runId);
          syncRunLogs(chosen);
        }
      }
    } catch (err) {
      pushNotice("error", uiText("无法加载自动化规则", "Could not load automation rules"), formatCoreError(err));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    void scopeTab();
    void activeRepository()?.repoId;
    queueMicrotask(() => void refresh());
  });

  async function persistRules(nextRules: PipelineRuleDto[]) {
    const rid = currentRepoId();
    try {
      const saved = await GitCrest.savePipelineRulesJson(rid, JSON.stringify(nextRules));
      rules.set(saved);
      pushNotice("success", uiText("已保存自动化规则", "Saved automation rules"));
    } catch (err) {
      pushNotice("error", uiText("保存规则失败", "Failed to save rules"), formatCoreError(err));
    }
  }

  const editingRuleId = signal<string | null>(null);

  function startEditRule(rule: PipelineRuleDto) {
    editingRuleId.set(rule.ruleId);
    newName.set(rule.name);
    newPattern.set(rule.branchPattern);
    newTrigger.set(rule.triggerKind === "afterCommit" ? "afterCommit" : "afterPush");
    const firstTarget = rule.targets[0];
    newTargetBranch.set(firstTarget?.branch ?? "");
    newTargetRemote.set(firstTarget?.remote ?? "origin");
    const firstCmd = rule.commands[0];
    newCmdProgram.set(firstCmd?.program ?? "");
    newCmdArgs.set(firstCmd ? firstCmd.args.join(" ") : "");
  }

  function cancelEditRule() {
    editingRuleId.set(null);
    newName.set("");
    newCmdProgram.set("");
    newCmdArgs.set("");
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
            args: newCmdArgs().trim().split(/\s+/).filter(Boolean),
            timeoutSeconds: 60,
          },
        ]
      : [];
    const editId = editingRuleId();
    if (editId) {
      const updated = rules().map((existing) => {
        if (existing.ruleId !== editId) return existing;
        const primaryTarget = newTargetBranch().trim()
          ? [
              {
                branch: newTargetBranch().trim(),
                remote: newTargetRemote().trim() || "origin",
              },
            ]
          : [];
        const preservedTargets = existing.targets.slice(1);
        const primaryCommand = newCmdProgram().trim()
          ? [
              {
                program: newCmdProgram().trim(),
                args: newCmdArgs().trim().split(/\s+/).filter(Boolean),
                timeoutSeconds: existing.commands[0]?.timeoutSeconds ?? 60,
              },
            ]
          : [];
        const preservedCommands = existing.commands.slice(1);
        return {
          ...existing,
          name,
          triggerKind: newTrigger(),
          branchPattern: pattern,
          targets: [...primaryTarget, ...preservedTargets],
          commands: [...primaryCommand, ...preservedCommands],
        };
      });
      await persistRules(updated);
      cancelEditRule();
      return;
    }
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
      {/* Scope Switcher Bar */}
      <View
        class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-3`}
      >
        <View class="flex-col gap-0.5 flex-1">
          <Text class={`text-[13px] font-semibold ${palette().text}`}>
            {() => uiText("规则作用域", "Rule scope")}
          </Text>
          <Text class={`text-[12px] ${palette().textMuted}`}>
            {() => {
              if (scopeTab() === "global") {
                return uiText(
                  "全局规则适用于所有项目，可被项目级同名规则覆盖。",
                  "Global rules apply to all projects and can be overridden per Git project.",
                );
              }
              const project = currentProjectInfo();
              if (!project) {
                return uiText(
                  "请先打开一个项目以配置项目级规则。",
                  "Open a Git project to configure project-scoped rules.",
                );
              }
              if (project.worktreeCount > 1) {
                return uiText(
                  `针对当前 Git 项目（${project.name}）及其全部 ${project.worktreeCount} 个工作树共享生效。`,
                  `Shared across the current Git project (${project.name}) and all ${project.worktreeCount} worktrees.`,
                );
              }
              return uiText(
                `针对当前 Git 项目（${project.name}）及其所有工作树共享生效。`,
                `Shared across the current Git project (${project.name}) and all of its worktrees.`,
              );
            }}
          </Text>
        </View>
        <View class="flex-row items-center gap-2">
          <View
            class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
          >
            <View
              onPress={() => scopeTab.set("global")}
              class={`px-3 h-[28px] items-center justify-center rounded-[4px] cursor-pointer ${
                scopeTab() === "global"
                  ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                  : palette().hoverSoft
              }`}
            >
              <Text
                class={`text-[13px] ${
                  scopeTab() === "global" ? `font-semibold ${palette().text}` : palette().textSecondary
                }`}
              >
                {() => uiText("全局规则", "Global")}
              </Text>
            </View>
            <View
              onPress={() => scopeTab.set("project")}
              class={`px-3 h-[28px] items-center justify-center rounded-[4px] cursor-pointer ${
                scopeTab() === "project"
                  ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                  : palette().hoverSoft
              }`}
            >
              <Text
                class={`text-[13px] ${
                  scopeTab() === "project" ? `font-semibold ${palette().text}` : palette().textSecondary
                }`}
              >
                {() => uiText("当前项目", "Current project")}
              </Text>
            </View>
          </View>
          <IconButton
            svgIcon="refresh"
            iconSize={14}
            size="sm"
            tooltip={() => uiText("刷新规则与运行记录", "Refresh rules and runs")}
            onPress={() => void refresh()}
          />
        </View>
      </View>

      {/* Existing Rules Card */}
      <View
        class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
      >
        <View class="flex-row items-center justify-between gap-2 flex-wrap">
          <Text class={`text-[13px] font-semibold ${palette().text}`}>
            {() =>
              uiText(
                `已配置的自动化与合并规则 (${rules().length})`,
                `Configured hook & merge rules (${rules().length})`,
              )
            }
          </Text>
          {() => {
            const rid = currentRepoId();
            if (scopeTab() !== "project" || !rid) return null;
            return (
              <View class="flex-row items-center gap-1.5">
                <Button
                  label={() => uiText("导出到仓库", "Export to repo")}
                  size="xs"
                  variant="secondary"
                  tooltip={() =>
                    uiText(
                      "将当前项目规则写入 .gitcrest/pipelines.json 以便提交共享",
                      "Write project rules to .gitcrest/pipelines.json for team sharing",
                    )
                  }
                  onPress={async () => {
                    try {
                      const relPath = await GitCrest.writePipelineRulesFile(rid);
                      pushNotice(
                        "success",
                        uiText("已导出规则文件", "Exported rules file"),
                        relPath,
                      );
                    } catch (err) {
                      pushNotice(
                        "error",
                        uiText("导出规则失败", "Export failed"),
                        formatCoreError(err),
                      );
                    }
                  }}
                />
                <Button
                  label={() => uiText("导入规则…", "Import…")}
                  size="xs"
                  variant="secondary"
                  onPress={() =>
                    openDialog({
                      kind: "pipelineImport",
                      repoId: rid,
                      onImported: () => void refresh(),
                    })
                  }
                />
              </View>
            );
          }}
        </View>

        {() => {
          const list = rules();
          if (list.length === 0) {
            return (
              <Text class={`text-[12px] ${palette().textMuted}`}>
                {() =>
                  uiText(
                    "当前作用域下尚未配置任何自动化规则。",
                    "No pipeline or hook rules configured for this scope.",
                  )
                }
              </Text>
            );
          }
          const repo = activeRepository();
          return (
            <View class="flex-col gap-2">
              {list.map((rule) => (
                <View
                  class={`p-3 rounded-[6px] border ${palette().border} ${palette().surfaceSoft} flex-col gap-2`}
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-1.5 flex-wrap">
                      <Text class={`text-[13px] font-semibold ${palette().text}`}>{rule.name}</Text>
                      <Badge
                        label={
                          rule.triggerKind === "afterPush"
                            ? uiText("推送后", "After push")
                            : uiText("提交后", "After commit")
                        }
                        tone="accent"
                      />
                      <Badge label={rule.branchPattern} tone="neutral" />
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <Button
                        label={rule.enabled ? uiText("已启用", "Enabled") : uiText("已停用", "Disabled")}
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
                          label={() => uiText("立即运行", "Run now")}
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
                              pushNotice("success", uiText("已启动自动化任务", "Pipeline run started"), rule.name);
                              selectedRunId.set(run.runId);
                              await refresh();
                            } catch (err) {
                              pushNotice("error", uiText("启动失败", "Run failed"), formatCoreError(err));
                            }
                          }}
                        />
                      ) : null}
                      <Button
                        label={() => uiText("编辑", "Edit")}
                        size="xs"
                        variant="ghost"
                        active={() => editingRuleId() === rule.ruleId}
                        onPress={() => startEditRule(rule)}
                      />
                      <Button
                        label={() => uiText("删除", "Delete")}
                        size="xs"
                        variant="danger"
                        onPress={() => {
                          if (editingRuleId() === rule.ruleId) cancelEditRule();
                          void persistRules(rules().filter((r) => r.ruleId !== rule.ruleId));
                        }}
                      />
                    </View>
                  </View>
                  <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                    {() =>
                      uiText(
                        `目标：${rule.targets.map((t) => `${t.remote}/${t.branch}`).join(", ") || "无"} · 命令：${rule.commands.map((c) => c.program).join(", ") || "无"}`,
                        `Targets: ${rule.targets.map((t) => `${t.remote}/${t.branch}`).join(", ") || "none"} · Commands: ${rule.commands.map((c) => c.program).join(", ") || "none"}`,
                      )
                    }
                  </Text>
                </View>
              ))}
            </View>
          );
        }}

        {/* Add Rule Form */}
        <View class={`pt-3.5 border-t ${palette().border} flex-col gap-3`}>
          <View class="flex-row items-center justify-between gap-2">
            <Text class={`text-[13px] font-semibold ${palette().text}`}>
              {() =>
                editingRuleId()
                  ? uiText("编辑自动化规则", "Edit automation rule")
                  : uiText("新增自动化规则", "Add automation rule")
              }
            </Text>
            <View
              class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
            >
              <View
                onPress={() => newTrigger.set("afterPush")}
                class={`px-2.5 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                  newTrigger() === "afterPush"
                    ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                    : palette().hoverSoft
                }`}
              >
                <Text
                  class={`text-[12px] ${
                    newTrigger() === "afterPush" ? `font-semibold ${palette().text}` : palette().textSecondary
                  }`}
                >
                  {() => uiText("推送后触发", "After push")}
                </Text>
              </View>
              <View
                onPress={() => newTrigger.set("afterCommit")}
                class={`px-2.5 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                  newTrigger() === "afterCommit"
                    ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                    : palette().hoverSoft
                }`}
              >
                <Text
                  class={`text-[12px] ${
                    newTrigger() === "afterCommit" ? `font-semibold ${palette().text}` : palette().textSecondary
                  }`}
                >
                  {() => uiText("提交后触发", "After commit")}
                </Text>
              </View>
            </View>
          </View>

          <View class="flex-row items-end gap-3">
            <View class="flex-1 flex-col gap-1.5">
              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                {() => uiText("规则名称", "Rule name")}
              </Text>
              <Input
                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                placeholder={uiText("例如：自动合并到 develop", "e.g. Auto-merge to develop")}
                value={newName()}
                onChange={({ value }: { value: string }) => newName.set(value)}
              />
            </View>
            <View class="flex-1 flex-col gap-1.5">
              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                {() => uiText("匹配分支", "Branch pattern")}
              </Text>
              <Input
                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                placeholder="feature/*"
                value={newPattern()}
                onChange={({ value }: { value: string }) => newPattern.set(value)}
              />
            </View>
          </View>

          <View class="flex-row items-end gap-3">
            <View class="flex-1 flex-col gap-1.5">
              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                {() => uiText("目标分支", "Target branch")}
              </Text>
              <Input
                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                placeholder="develop"
                value={newTargetBranch()}
                onChange={({ value }: { value: string }) => newTargetBranch.set(value)}
              />
            </View>
            <View class="flex-1 flex-col gap-1.5">
              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                {() => uiText("远程", "Remote")}
              </Text>
              <Input
                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                placeholder="origin"
                value={newTargetRemote()}
                onChange={({ value }: { value: string }) => newTargetRemote.set(value)}
              />
            </View>
          </View>

          <View class="flex-row items-end gap-3">
            <View class="w-[200px] flex-col gap-1.5">
              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                {() => uiText("自定义命令（可选）", "Hook command (optional)")}
              </Text>
              <Input
                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                placeholder="pnpm"
                value={newCmdProgram()}
                onChange={({ value }: { value: string }) => newCmdProgram.set(value)}
              />
            </View>
            <View class="flex-1 flex-col gap-1.5">
              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                {() => uiText("命令参数", "Arguments")}
              </Text>
              <Input
                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                placeholder="test --run"
                value={newCmdArgs()}
                onChange={({ value }: { value: string }) => newCmdArgs.set(value)}
              />
            </View>
            {() =>
              editingRuleId() ? (
                <Button
                  label={() => uiText("取消", "Cancel")}
                  size="sm"
                  variant="ghost"
                  onPress={cancelEditRule}
                />
              ) : null
            }
            <Button
              label={() =>
                editingRuleId()
                  ? uiText("保存修改", "Save rule")
                  : uiText("添加规则", "Add rule")
              }
              size="sm"
              variant="primary"
              class="w-[96px]"
              disabled={() => !newName().trim() || !newPattern().trim()}
              onPress={() => void handleAddRule()}
            />
          </View>
        </View>
      </View>

      {/* Recent Runs & 120Hz NativeLogConsole */}
      <View
        class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
      >
        <Text class={`text-[13px] font-semibold ${palette().text}`}>
          {() =>
            uiText(
              `最近运行记录 (${runs().length})`,
              `Recent pipeline runs (${runs().length})`,
            )
          }
        </Text>

        <Scroll class="max-h-40">
          <View class="flex-col gap-1.5">
            {() => {
              const list = runs();
              if (list.length === 0) {
                return (
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() =>
                      uiText(
                        "当前仓库暂无自动化运行记录。",
                        "No pipeline executions recorded yet for the active repository.",
                      )
                    }
                  </Text>
                );
              }
              return list.map((run) => (
                <View
                  onPress={() => {
                    selectedRunId.set(run.runId);
                    syncRunLogs(run);
                  }}
                  class={`p-2.5 rounded-[5px] border cursor-pointer flex-row items-center justify-between gap-2 ${palette().border} ${
                    selectedRunId() === run.runId ? palette().accentSoftBg : palette().surfaceSoft
                  }`}
                >
                  <View class="flex-col gap-0.5 flex-1">
                    <Text class={`text-[13px] font-medium ${palette().text}`}>
                      {run.ruleName} · {run.sourceBranch}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {run.steps.length} {uiText("步", "step(s)")} ·{" "}
                      {run.executionMode === "temporaryWorktree"
                        ? t("pl.runs.worktree")
                        : t("pl.runs.inPlace")}
                      {run.recovery ? ` · ${run.recovery}` : ""}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    {run.status === "interrupted" || run.status === "waitingForConflicts" ? (
                      <>
                        <Button
                          label={() => uiText("继续", "Resume")}
                          size="xs"
                          variant="primary"
                          onPress={() =>
                            void GitCrest.actPipelineRun(run.repoId, run.runId, "resume")
                              .then(() => refresh())
                              .catch((err) =>
                                pushNotice("error", uiText("恢复失败", "Resume failed"), formatCoreError(err)),
                              )
                          }
                        />
                        <Button
                          label={() => uiText("跳过", "Skip")}
                          size="xs"
                          onPress={() =>
                            void GitCrest.actPipelineRun(run.repoId, run.runId, "skipTarget")
                              .then(() => refresh())
                              .catch((err) =>
                                pushNotice("error", uiText("跳过失败", "Skip failed"), formatCoreError(err)),
                              )
                          }
                        />
                        <Button
                          label={() => uiText("停止", "Stop")}
                          size="xs"
                          variant="danger"
                          onPress={() =>
                            void GitCrest.actPipelineRun(run.repoId, run.runId, "stop")
                              .then(() => refresh())
                              .catch((err) =>
                                pushNotice("error", uiText("停止失败", "Stop failed"), formatCoreError(err)),
                              )
                          }
                        />
                      </>
                    ) : null}
                    <Badge
                      label={
                        run.status === "succeeded"
                          ? uiText("成功", "Succeeded")
                          : run.status === "failed"
                            ? uiText("失败", "Failed")
                            : run.status === "running"
                              ? uiText("运行中", "Running")
                              : run.status === "waitingForConflicts"
                                ? uiText("等待解决冲突", "Waiting for conflicts")
                                : run.status === "interrupted"
                                  ? uiText("已中断", "Interrupted")
                                  : run.status === "pendingConfirmation"
                                    ? uiText("待确认", "Pending confirmation")
                                    : run.status === "stopped"
                                      ? uiText("已停止", "Stopped")
                                      : run.status === "cancelled"
                                        ? uiText("已取消", "Cancelled")
                                        : run.status
                      }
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
            consoleId={selectedRunId() ? `pipeline:${selectedRunId()}` : "pipeline:empty"}
            revision={logRevision()}
            followTail={true}
          />
        </View>
      </View>
    </View>
  );
}
