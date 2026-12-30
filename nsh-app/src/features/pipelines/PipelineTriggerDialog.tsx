// Automatic `afterPush` / `afterCommit` Pipeline Trigger Confirmation Dialog,
// aligned 1:1 with Electron v0.1.13 (`src/features/pipelines/ui/PipelineTriggerDialog.tsx`)
// and `DESIGN.md` Hook scope rules (never mutating global consent when "Don't ask again" is checked).

import { effect, Scroll, signal, Text, View } from "nsh";
import { GitCrest } from "../../api/native";
import { Badge, Button, Dialog, Icon } from "../../components";
import { formatCoreError, t, uiText } from "../../domain/i18n";
import {
  dismissPipelineTrigger,
  pendingPipelineTriggers,
  pushNotice,
  refreshTasks,
} from "../../stores";
import { palette } from "../../theme/tokens";

function isProtectedTarget(branch: string): boolean {
  const lower = branch.trim().toLowerCase();
  return (
    lower === "main" ||
    lower === "master" ||
    lower === "production" ||
    lower === "prod" ||
    lower.startsWith("release/") ||
    lower.startsWith("prod/")
  );
}

export function PipelineTriggerDialog() {
  const activePrompt = () => pendingPipelineTriggers()[0] ?? null;

  const selectedTargets = signal<string[]>([]);
  const executionMode = signal<string>("");
  const dontAsk = signal(false);
  const busy = signal(false);
  const errorText = signal("");

  let lastRunId = "";

  effect(() => {
    const prompt = activePrompt();
    if (!prompt) {
      lastRunId = "";
      return;
    }
    if (prompt.runId === lastRunId) return;
    lastRunId = prompt.runId;
    selectedTargets.set([...prompt.targets]);
    dontAsk.set(false);
    busy.set(false);
    errorText.set("");
    executionMode.set("");
    void GitCrest.getPipelineExecutionMode(prompt.repoId)
      .then((mode) => {
        if (activePrompt()?.runId === prompt.runId) {
          executionMode.set(mode);
        }
      })
      .catch(() => {
        // Non-fatal: mode hint is informational
      });
  });

  function toggleTarget(target: string) {
    const prompt = activePrompt();
    if (!prompt || busy()) return;
    const cur = selectedTargets();
    const exists = cur.includes(target);
    const next = prompt.targets.filter((name) =>
      name === target ? !exists : cur.includes(name),
    );
    selectedTargets.set(next);
  }

  function handleDismiss() {
    const prompt = activePrompt();
    if (!prompt || busy()) return;
    dismissPipelineTrigger(prompt.runId);
  }

  async function handleConfirmRun() {
    const prompt = activePrompt();
    if (!prompt || busy()) return;
    const chosen = selectedTargets();
    const hasCommandsOnly = prompt.targets.length === 0 && prompt.commandDescriptions.length > 0;
    if (!hasCommandsOnly && chosen.length === 0) return;

    const anyProtected =
      prompt.protectedTarget || prompt.targets.some((target) => isProtectedTarget(target));

    busy.set(true);
    errorText.set("");
    try {
      // Per DESIGN.md: choosing "Don't ask again" for a global hook creates a project override
      // rather than altering consent in every project.
      if (dontAsk() && !anyProtected && prompt.ruleId) {
        const projectRules = await GitCrest.listPipelineRules(prompt.repoId);
        const existingLocal = projectRules.find((r) => r.ruleId === prompt.ruleId);
        const matched =
          existingLocal ??
          (await GitCrest.listPipelineRules("")).find((r) => r.ruleId === prompt.ruleId);
        if (matched) {
          const updated = existingLocal
            ? projectRules.map((r) =>
                r.ruleId === prompt.ruleId ? { ...r, confirmation: "auto" } : r,
              )
            : [...projectRules, { ...matched, confirmation: "auto" }];
          await GitCrest.savePipelineRulesJson(prompt.repoId, JSON.stringify(updated));
        }
      }

      const targetsPayload =
        chosen.length === prompt.targets.length ? [] : chosen;
      await GitCrest.confirmPipelineRun(prompt.repoId, prompt.runId, targetsPayload);
      dismissPipelineTrigger(prompt.runId);
      pushNotice(
        "success",
        uiText("已启动自动化规则", "Automation started"),
        prompt.ruleName || prompt.sourceBranch,
      );
      void refreshTasks();
    } catch (err) {
      errorText.set(formatCoreError(err));
    } finally {
      busy.set(false);
    }
  }

  return (
    <Dialog
      open={() => activePrompt() !== null}
      title={() => {
        const p = activePrompt();
        if (!p) return "";
        return t("pl.trigger.title", { branch: p.sourceBranch || "HEAD" });
      }}
      subtitle={() => {
        const p = activePrompt();
        if (!p) return "";
        return t("pl.trigger.body", { rule: p.ruleName || p.ruleId });
      }}
      widthClass="w-[500px]"
      onClose={handleDismiss}
      footer={
        <View class="flex-row items-center gap-2">
          <Button
            label={() => t("pl.trigger.notNow")}
            variant="ghost"
            disabled={() => busy()}
            onPress={handleDismiss}
          />
          <Button
            label={() => (busy() ? t("pl.trigger.starting") : t("pl.trigger.run"))}
            variant="primary"
            disabled={() => {
              const p = activePrompt();
              if (!p || busy()) return true;
              const commandsOnly = p.targets.length === 0 && p.commandDescriptions.length > 0;
              return !commandsOnly && selectedTargets().length === 0;
            }}
            onPress={() => void handleConfirmRun()}
          />
        </View>
      }
    >
      {() => {
        const prompt = activePrompt();
        if (!prompt) return null;
        const anyProtected =
          prompt.protectedTarget || prompt.targets.some((target) => isProtectedTarget(target));
        const mode = executionMode();
        const queuedMore = pendingPipelineTriggers().length - 1;

        return (
          <View class="flex-col gap-3">
            {queuedMore > 0 ? (
              <View class="flex-row items-center justify-end">
                <Badge
                  label={uiText(`另有 ${queuedMore} 条规则待确认`, `${queuedMore} more pending`)}
                  tone="neutral"
                />
              </View>
            ) : null}

            {/* Target Branches Checklist */}
            {prompt.targets.length > 0 ? (
              <View class="flex-col gap-1.5">
                <Text class={`text-[12px] font-semibold ${palette().textSecondary}`}>
                  {() => t("pl.trigger.targets")}
                </Text>
                <Scroll smoothWheel class="max-h-40">
                  <View
                    class={`p-2 rounded-[6px] border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}
                  >
                    {prompt.targets.map((target) => {
                      const checked = selectedTargets().includes(target);
                      const prot = isProtectedTarget(target);
                      return (
                        <View
                          onPress={() => toggleTarget(target)}
                          class={`flex-row items-center justify-between gap-2 px-2 py-1.5 rounded-[4px] cursor-pointer ${palette().hoverSurface}`}
                        >
                          <View class="flex-row items-center gap-2 flex-1 min-w-0">
                            <View
                              class={`w-[15px] h-[15px] rounded-[3px] border items-center justify-center ${
                                checked
                                  ? `${palette().accentBg} ${palette().accentBorder}`
                                  : `${palette().surfaceRaised} ${palette().borderStrong}`
                              }`}
                            >
                              {checked ? <Icon name="check" size={11} tone="onAccent" /> : null}
                            </View>
                            <Text class={`text-[13px] font-mono truncate ${palette().text}`}>
                              {target}
                            </Text>
                          </View>
                          {prot ? (
                            <Badge label={() => t("pl.trigger.protected")} tone="warning" />
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                </Scroll>
              </View>
            ) : null}

            {/* Hook Commands Preview */}
            {prompt.commandDescriptions.length > 0 ? (
              <View class="flex-col gap-1.5">
                <Text class={`text-[12px] font-semibold ${palette().textSecondary}`}>
                  {() => uiText("将执行的钩子命令", "Hook commands")}
                </Text>
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().border} ${palette().surfaceSoft} flex-col gap-1`}
                >
                  {prompt.commandDescriptions.map((desc) => (
                    <Text class={`text-[12px] font-mono ${palette().textSecondary}`}>{desc}</Text>
                  ))}
                </View>
              </View>
            ) : null}

            {/* Execution Mode Explanation */}
            {mode && prompt.targets.length > 0 ? (
              <Text class={`text-[12px] ${palette().textMuted}`}>
                {mode === "temporaryWorktree"
                  ? t("pl.trigger.modeWorktree")
                  : t("pl.trigger.modeInPlace")}
              </Text>
            ) : null}

            {/* Don't Ask Again (Project-Scoped Override; Disabled for Protected Targets) */}
            {!anyProtected ? (
              <View
                onPress={() => {
                  if (!busy()) dontAsk.set(!dontAsk());
                }}
                class="flex-row items-center gap-2 cursor-pointer pt-1"
              >
                <View
                  class={`w-[15px] h-[15px] rounded-[3px] border items-center justify-center ${
                    dontAsk()
                      ? `${palette().accentBg} ${palette().accentBorder}`
                      : `${palette().surfaceRaised} ${palette().borderStrong}`
                  }`}
                >
                  {dontAsk() ? <Icon name="check" size={11} tone="onAccent" /> : null}
                </View>
                <Text class={`text-[12.5px] ${palette().textSecondary}`}>
                  {() => t("pl.trigger.dontAsk")}
                </Text>
              </View>
            ) : null}

            {errorText() ? (
              <View
                class={`p-2.5 rounded-[6px] border ${palette().dangerBorder} ${palette().dangerBg}`}
              >
                <Text class={`text-[12px] ${palette().dangerText}`}>{errorText()}</Text>
              </View>
            ) : null}
          </View>
        );
      }}
    </Dialog>
  );
}
