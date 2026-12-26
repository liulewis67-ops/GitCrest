// Commit Composer faithfully styled after v0.1.13 `.commitComposer`:
// Summary input with 72-char counter + AI assistant trigger (disabled when no AI provider is configured),
// compact non-overlapping 2-row AI Assistant panel, optional Description field, clean checkboxes,
// sensitive-file advisory, and full bilingual localization.

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, type CommitSuggestionDto } from "../../api/native";
import { Badge, Button, Icon, IconButton, type MenuActionItem } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  activeRepository,
  aiConfigured,
  eventMenuPoint,
  hasBlockingWriteTask,
  openFloatingContextMenu,
  pushNotice,
  setActivePage,
  settingsSection,
  type PointerPositionEvent,
  type RepoWorkspaceScope,
} from "../../stores";
import { palette } from "../../theme/tokens";

const COMMIT_TEMPLATES: ReadonlyArray<{ id: string; label: string; prefix: string }> = [
  { id: "plain", label: "Plain", prefix: "" },
  { id: "feat", label: "feat:", prefix: "feat: " },
  { id: "fix", label: "fix:", prefix: "fix: " },
  { id: "refactor", label: "refactor:", prefix: "refactor: " },
  { id: "chore", label: "chore:", prefix: "chore: " },
];

export interface CommitWorkbenchProps {
  scope: RepoWorkspaceScope;
  showDescription?: () => boolean;
  onShowDescriptionChange?: (open: boolean) => void;
  aiOpen?: () => boolean;
  onAiOpenChange?: (open: boolean) => void;
}

export function CommitWorkbench(props: CommitWorkbenchProps) {
  const localShowDescription = signal(false);
  const localAiOpen = signal(false);
  const showDescription = () =>
    props.showDescription ? props.showDescription() : localShowDescription();
  const setShowDescription = (open: boolean) => {
    if (props.onShowDescriptionChange) {
      props.onShowDescriptionChange(open);
    } else {
      localShowDescription.set(open);
    }
  };
  const aiOpen = () => (props.aiOpen ? props.aiOpen() : localAiOpen());
  const setAiOpen = (open: boolean) => {
    if (props.onAiOpenChange) {
      props.onAiOpenChange(open);
    } else {
      localAiOpen.set(open);
    }
  };
  const aiLoading = signal(false);
  const aiSummaryMode = signal(false);
  const aiSuggestion = signal<CommitSuggestionDto | null>(null);
  let lastSeenAiTick = props.scope.commitAiTriggerTick();

  // Hydrate effective repository Git identity & default commit signing config on mount.
  void props.scope.refreshCommitContext();

  // Open & run AI Commit Assistant when triggered by global shortcut (`Mod+G`).
  effect(() => {
    const tick = props.scope.commitAiTriggerTick();
    if (tick > lastSeenAiTick) {
      lastSeenAiTick = tick;
      queueMicrotask(() => {
        if (!aiConfigured()) {
          pushNotice(
            "info",
            uiText("请先在设置中配置 AI 服务商", "Configure an AI provider in Settings first"),
          );
          return;
        }
        void requestAiSuggestion(false);
      });
    }
  });

  function applyTemplatePrefix(prefix: string) {
    const stripped = props.scope
      .commitSummary()
      .replace(/^(?:feat|fix|refactor|chore|docs|style|test|perf|ci|build)(?:\([^)]*\))?:\s*/i, "");
    props.scope.commitSummary.set(prefix ? `${prefix}${stripped}` : stripped);
  }

  function openCommitActionMenu(ev?: PointerPositionEvent) {
    const pt = eventMenuPoint(ev, 240, 560);
    const head = activeRepository()?.head ?? "";
    const disabled = !props.scope.canCommit();
    const items: MenuActionItem[] = [
      {
        id: "commit-only",
        label: uiText("提交", "Commit"),
        icon: "check",
        disabled,
        onSelect: () => void props.scope.submitCommit(head),
      },
      {
        id: "commit-push",
        label: uiText("提交并推送", "Commit & Push"),
        icon: "upload",
        disabled,
        onSelect: () => void props.scope.submitCommitAndPush(head),
      },
      {
        id: "commit-push-to",
        label: uiText("提交并推送到…", "Commit & Push to…"),
        icon: "branch",
        disabled,
        onSelect: () => void props.scope.submitCommitAndPushTo(head),
      },
      {
        id: "commit-force-push",
        label: uiText("提交并安全强推 (--force-with-lease)", "Commit & Force Push (--force-with-lease)"),
        icon: "warning",
        danger: true,
        separatorBefore: true,
        disabled,
        onSelect: () => void props.scope.submitCommitAndForcePush(head),
      },
    ];
    openFloatingContextMenu({ x: pt.x, y: pt.y - 120, width: 268, items });
  }

  async function requestAiSuggestion(summaryMode: boolean) {
    if (!aiConfigured()) return;
    aiSummaryMode.set(summaryMode);
    setAiOpen(true);
    aiLoading.set(true);
    try {
      const res = await GitCrest.generateCommitMessage(props.scope.repoId, summaryMode);
      aiSuggestion.set(res);
    } catch (err) {
      pushNotice("error", formatCoreError(err));
    } finally {
      aiLoading.set(false);
    }
  }

  function applySuggestion() {
    const s = aiSuggestion();
    if (!s) return;
    const lines = s.text.split(/\r?\n/);
    const first = lines[0]?.trim() ?? "";
    const rest = lines.slice(1).join("\n").trim();
    if (aiSummaryMode()) {
      props.scope.commitDescription.set(s.text);
      setShowDescription(true);
    } else {
      props.scope.commitSummary.set(first);
      if (rest) {
        props.scope.commitDescription.set(rest);
        setShowDescription(true);
      }
    }
    setAiOpen(false);
    pushNotice("success", uiText("已应用建议的提交信息", "Applied suggested commit text"));
  }

  function OptionCheck(opt: {
    label: () => string;
    checked: () => boolean;
    disabled?: () => boolean;
    onToggle: () => void;
  }) {
    const isDisabled = () => Boolean(opt.disabled?.());
    return (
      <View
        onPress={() => {
          if (!isDisabled()) opt.onToggle();
        }}
        class={`flex-row items-center gap-1.5 py-0.5 ${
          isDisabled() ? "opacity-45" : "cursor-pointer"
        }`}
      >
        <View
          class={`w-[13px] h-[13px] rounded-[3px] border items-center justify-center ${
            opt.checked()
              ? `${palette().accentBg} ${palette().accentBorder}`
              : `${palette().borderStrong} ${palette().canvas}`
          }`}
        >
          {opt.checked() ? <Icon name="check" size={9} tone="onAccent" /> : null}
        </View>
        <Text
          class={`text-[12px] ${
            opt.checked() ? palette().text : palette().textSecondary
          }`}
        >
          {() => opt.label()}
        </Text>
      </View>
    );
  }

  return (
    <View
      class={`flex-1 min-h-0 px-3 py-2.5 border-t ${palette().border} ${palette().surfaceSoft} flex-col gap-2`}
    >
      {/* Missing Git Identity Advisory (v0.1.13 parity) */}
      {() =>
        props.scope.identityMissing() ? (
          <View
            class={`shrink-0 px-2.5 py-1.5 rounded-[5px] border ${palette().dangerBorder} ${palette().dangerBg} flex-row items-center justify-between gap-2`}
          >
            <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
              <Icon name="warning" size={13} tone="danger" />
              <Text class={`text-[12px] truncate flex-1 ${palette().dangerText}`}>
                {() => uiText("尚未配置 Git 作者名或邮箱", "Git author name or email is missing")}
              </Text>
            </View>
            <Button
              label={() => uiText("去设置", "Set Identity")}
              size="xs"
              variant="secondary"
              onPress={() => {
                settingsSection.set("general");
                setActivePage("settings");
              }}
            />
          </View>
        ) : null
      }

      {/* Amend Advisory */}
      {() =>
        props.scope.amend() ? (
          <View
            class={`shrink-0 px-2.5 py-1 rounded-[5px] border ${palette().accentBorder} ${palette().accentSoftBg} flex-row items-center gap-1.5`}
          >
            <Icon name="info" size={12} tone="accentStrong" />
            <Text class={`text-[11.5px] flex-1 truncate ${palette().textSecondary}`}>
              {() =>
                uiText(
                  "将替换最近一次提交；随后推送会使用 --force-with-lease。",
                  "Replaces the previous commit; pushing uses --force-with-lease.",
                )
              }
            </Text>
          </View>
        ) : null
      }

      {/* Sensitive file advisory */}
      {() =>
        props.scope.statusSummary().hasSensitiveSelected ? (
          <View
            class={`shrink-0 px-2.5 py-1.5 rounded-[5px] border ${palette().warningBorder} ${palette().warningBg} flex-row items-center gap-1.5`}
          >
            <Icon name="warning" size={13} tone="warning" />
            <Text class={`text-[12px] flex-1 ${palette().warningText}`}>
              {() =>
                uiText(
                  "已选中敏感文件（.env / 密钥）",
                  "Sensitive file selected (.env / key / secret)",
                )
              }
            </Text>
          </View>
        ) : null
      }

      {/* On-Demand AI Commit Message Assistant Panel (2-row header so nothing ever overlaps in 300px rail) */}
      {() =>
        aiConfigured() && aiOpen() ? (
          <View
            class={`shrink-0 p-2.5 rounded-[6px] border ${palette().borderStrong} ${palette().surfaceRaised} flex-col gap-2 overflow-hidden`}
          >
            {/* Row 1: Title + Close */}
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                <Icon name="sparkles" size={13} tone="accentStrong" />
                <Text class={`text-[12px] font-semibold truncate ${palette().text}`}>
                  {() => uiText("AI 提交助手", "Commit Assistant")}
                </Text>
                {aiSuggestion() ? (
                  <Badge
                    label={aiSuggestion()!.source === "ai" ? aiSuggestion()!.model : "Local"}
                    tone="accent"
                  />
                ) : null}
              </View>
              <IconButton svgIcon="close" iconSize={12} size="xs" onPress={() => setAiOpen(false)} />
            </View>

            {/* Row 2: Clean Segmented Mode Switcher */}
            <View
              class={`flex-row items-center gap-0.5 p-[2px] rounded-[5px] border ${palette().border} ${palette().canvas}`}
            >
              <View
                onPress={() => void requestAiSuggestion(false)}
                class={`flex-1 items-center justify-center h-[24px] rounded-[4px] cursor-pointer ${
                  !aiSummaryMode()
                    ? `${palette().surfaceRaised} border ${palette().border}`
                    : palette().hoverSoft
                }`}
              >
                <Text
                  class={`text-[12px] ${
                    !aiSummaryMode() ? `font-medium ${palette().text}` : palette().textMuted
                  }`}
                >
                  {() => uiText("提交信息", "Message")}
                </Text>
              </View>
              <View
                onPress={() => void requestAiSuggestion(true)}
                class={`flex-1 items-center justify-center h-[24px] rounded-[4px] cursor-pointer ${
                  aiSummaryMode()
                    ? `${palette().surfaceRaised} border ${palette().border}`
                    : palette().hoverSoft
                }`}
              >
                <Text
                  class={`text-[12px] ${
                    aiSummaryMode() ? `font-medium ${palette().text}` : palette().textMuted
                  }`}
                >
                  {() => uiText("变更摘要", "Summary")}
                </Text>
              </View>
            </View>

            {aiLoading() ? (
              <Text class={`text-[12px] ${palette().textMuted}`}>
                {() => uiText("正在分析已选变更…", "Analyzing selected changes…")}
              </Text>
            ) : aiSuggestion() ? (
              <View class="flex-col gap-2">
                <Scroll
                  class={`max-h-[110px] p-2 rounded-[4px] ${palette().canvas} border ${palette().border}`}
                >
                  <Text class={`text-[12px] font-mono ${palette().text}`}>
                    {aiSuggestion()!.text}
                  </Text>
                </Scroll>
                <View class="flex-row items-center justify-between">
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() =>
                      uiText(
                        `已分析 ${aiSuggestion()!.fileCount} 个文件`,
                        `${aiSuggestion()!.fileCount} file(s)`,
                      )
                    }
                  </Text>
                  <Button
                    label={() => uiText("应用", "Apply")}
                    size="xs"
                    variant="primary"
                    onPress={applySuggestion}
                  />
                </View>
              </View>
            ) : null}
          </View>
        ) : null
      }

      {/* Commit Options Row */}
      <View class="shrink-0 flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-3 flex-wrap">
          <OptionCheck
            label={() => uiText("修订", "Amend")}
            checked={() => props.scope.amend()}
            disabled={() => !activeRepository()?.head || props.scope.committing()}
            onToggle={() => {
              const head = activeRepository()?.head ?? "";
              void props.scope.setAmend(!props.scope.amend(), head);
            }}
          />
          <OptionCheck
            label={() => uiText("署名", "Sign-off")}
            checked={() => props.scope.signOff()}
            disabled={() => props.scope.committing()}
            onToggle={() => props.scope.signOff.set(!props.scope.signOff())}
          />
          <OptionCheck
            label={() => uiText("签名", "Sign")}
            checked={() => props.scope.sign()}
            disabled={() => props.scope.committing()}
            onToggle={() => props.scope.sign.set(!props.scope.sign())}
          />
        </View>
        <View
          onPress={() => setShowDescription(!showDescription())}
          class="cursor-pointer"
        >
          <Text class={`text-[12px] ${palette().accentStrongText}`}>
            {() =>
              showDescription()
                ? uiText("− 详细说明", "− Body")
                : uiText("+ 详细说明", "+ Body")
            }
          </Text>
        </View>
      </View>

      {/* Summary Field with 72-char Length Counter + AI Sparkle Button (disabled when unconfigured) */}
      <View class="shrink-0 flex-row items-center gap-1.5">
        <View class="relative flex-1 flex-row items-center">
          <Input
            class={`flex-1 h-[32px] pl-2.5 pr-12 ${palette().inputClass}`}
            placeholder={uiText("输入提交摘要（必填）…", "Summary (required)…")}
            value={props.scope.commitSummary()}
            onChange={({ value }: { value: string }) => props.scope.commitSummary.set(value)}
          />
          {() => {
            const len = props.scope.commitSummary().length;
            if (len === 0) return null;
            return (
              <Text
                class={`absolute right-2 text-[12px] ${
                  len > 72 ? `font-semibold ${palette().warningText}` : palette().textMuted
                }`}
              >
                {`${len}/72`}
              </Text>
            );
          }}
        </View>
        <IconButton
          svgIcon="sparkles"
          iconSize={14}
          variant="secondary"
          size="sm"
          tooltip={() =>
            aiConfigured()
              ? uiText("使用 AI 生成提交信息", "Generate commit message with AI")
              : uiText("请先在设置中配置 AI 服务商", "Configure an AI provider in Settings first")
          }
          disabled={() => !aiConfigured()}
          active={() => aiConfigured() && aiOpen()}
          onPress={() => {
            if (!aiConfigured()) return;
            void requestAiSuggestion(false);
          }}
        />
      </View>

      {/* Optional Extended Description & Conventional Prefix Templates */}
      {() =>
        showDescription() ? (
          <View class="flex-1 min-h-0 flex-col gap-1.5">
            <Input
              multiline={true}
              class={`w-full flex-1 min-h-[40px] px-2.5 py-1.5 ${palette().inputClass}`}
              placeholder={uiText("补充提交说明（可选）…", "Extended description (optional)…")}
              value={props.scope.commitDescription()}
              onChange={({ value }: { value: string }) => props.scope.commitDescription.set(value)}
            />
            <View class="shrink-0 flex-row items-center gap-1 flex-wrap">
              <Text class={`text-[11px] mr-0.5 ${palette().textMuted}`}>
                {() => uiText("模板:", "Prefix:")}
              </Text>
              {COMMIT_TEMPLATES.map((tpl) => {
                const active = () =>
                  tpl.prefix
                    ? props.scope.commitSummary().toLowerCase().startsWith(tpl.prefix)
                    : !/^(?:feat|fix|refactor|chore):/i.test(props.scope.commitSummary());
                return (
                  <View
                    onPress={() => applyTemplatePrefix(tpl.prefix)}
                    class={`px-1.5 py-[1px] rounded-[4px] border cursor-pointer ${
                      active()
                        ? `${palette().accentBorder} ${palette().accentSoftBg}`
                        : `${palette().border} ${palette().canvas} ${palette().hoverSoft}`
                    }`}
                  >
                    <Text
                      class={`text-[11px] font-mono ${
                        active() ? palette().accentStrongText : palette().textMuted
                      }`}
                    >
                      {tpl.label}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        ) : null
      }

      {/* Target Branch & Actionable Next-Step Status Strip */}
      {() => {
        const repo = activeRepository();
        const summary = props.scope.statusSummary();
        const targetLabel = repo?.detached
          ? uiText("分离 HEAD", "Detached HEAD")
          : repo?.branch || uiText("初始分支", "Unborn branch");
        const busyTask = hasBlockingWriteTask(props.scope.repoId);
        let hint: string | null = null;
        let showSelectAll = false;
        if (!props.scope.committing()) {
          if (busyTask) {
            hint = uiText("等待当前 Git 任务完成…", "Waiting for active Git task…");
          } else if (summary.conflictedCount > 0) {
            hint = uiText("请先解决冲突", "Resolve conflicts first");
          } else if (summary.selectedCount === 0 && !props.scope.amend()) {
            hint = uiText("未选择文件", "No files selected");
            showSelectAll = summary.totalFiles > 0;
          } else if (!props.scope.commitSummary().trim()) {
            hint = uiText("请输入提交摘要", "Write a summary");
          }
        }
        return (
          <View class="shrink-0 flex-row items-center justify-between gap-2">
            <Text class={`text-[11px] font-mono truncate ${palette().textMuted}`}>
              {`→ ${targetLabel}`}
            </Text>
            <View class="flex-row items-center gap-1.5 shrink-0">
              {hint ? (
                <Text class={`text-[11px] ${palette().textMuted}`}>{hint}</Text>
              ) : (
                <Text class={`text-[11px] ${palette().textMuted}`}>
                  {uiText(
                    `已选 ${summary.selectedCount} 个文件`,
                    `${summary.selectedCount} selected`,
                  )}
                </Text>
              )}
              {showSelectAll ? (
                <View
                  onPress={() => props.scope.selectAllForCommit(true)}
                  class="cursor-pointer"
                >
                  <Text class={`text-[11px] font-medium ${palette().accentStrongText}`}>
                    {() => uiText("全选", "Select all")}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
        );
      }}

      {/* Primary Commit & Split Commit + Push Row */}
      <View class="shrink-0 flex-row items-center gap-1.5 pt-0.5">
        <Button
          label={() => {
            const count = props.scope.statusSummary().selectedCount;
            if (props.scope.committing()) return uiText("提交中…", "Committing…");
            if (props.scope.amend()) return uiText(`修订 (${count})`, `Amend (${count})`);
            return uiText(`提交 (${count})`, `Commit (${count})`);
          }}
          variant="primary"
          size="sm"
          class="flex-1"
          disabled={() => !props.scope.canCommit()}
          onPress={() => {
            const head = activeRepository()?.head ?? "";
            void props.scope.submitCommit(head);
          }}
        />
        <Button
          label={() => uiText("提交并推送", "Commit & Push")}
          variant="secondary"
          size="sm"
          disabled={() => !props.scope.canCommit()}
          onPress={() => {
            const head = activeRepository()?.head ?? "";
            void props.scope.submitCommitAndPush(head);
          }}
        />
        <IconButton
          svgIcon="chevronDown"
          iconSize={12}
          variant="secondary"
          size="sm"
          tooltip={() => uiText("更多提交与推送操作", "More commit & push actions")}
          disabled={() => props.scope.committing()}
          onPress={(ev?: PointerPositionEvent) => openCommitActionMenu(ev)}
        />
      </View>
    </View>
  );
}
