// Commit Composer faithfully styled after v0.1.13 `.commitComposer`:
// Summary input with 72-char counter + AI assistant trigger (disabled when no AI provider is configured),
// compact non-overlapping 2-row AI Assistant panel, optional Description field, clean checkboxes,
// sensitive-file advisory, and full bilingual localization.

import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, type CommitSuggestionDto } from "../../api/native";
import { Badge, Button, Icon, IconButton } from "../../components";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  activeRepository,
  aiConfigured,
  pushNotice,
  type RepoWorkspaceScope,
} from "../../stores";
import { palette } from "../../theme/tokens";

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
    onToggle: () => void;
  }) {
    return (
      <View
        onPress={opt.onToggle}
        class="flex-row items-center gap-1.5 cursor-pointer py-0.5"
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
            onToggle={() => props.scope.amend.set(!props.scope.amend())}
          />
          <OptionCheck
            label={() => uiText("署名", "Sign-off")}
            checked={() => props.scope.signOff()}
            onToggle={() => props.scope.signOff.set(!props.scope.signOff())}
          />
          <OptionCheck
            label={() => uiText("签名", "Sign")}
            checked={() => props.scope.sign()}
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

      {/* Optional Extended Description — flexes smoothly with vertical divider drag */}
      {() =>
        showDescription() ? (
          <Input
            multiline={true}
            class={`w-full flex-1 min-h-[40px] px-2.5 py-1.5 ${palette().inputClass}`}
            placeholder={uiText("补充提交说明（可选）…", "Extended description (optional)…")}
            value={props.scope.commitDescription()}
            onChange={({ value }: { value: string }) => props.scope.commitDescription.set(value)}
          />
        ) : null
      }

      {/* Primary Commit & Commit + Push Row */}
      <View class="shrink-0 flex-row items-center gap-2 pt-0.5">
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
      </View>
    </View>
  );
}
