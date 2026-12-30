// AI / SmartMerge Conflict Suggestion Panel inside standalone ConflictWindow.

import { Scroll, Text, View } from "nsh";
import type { ConflictSuggestionDto } from "../../api/native";
import { Badge, Button, IconButton } from "../../components";
import { uiText } from "../../domain/i18n";
import { palette } from "../../theme/tokens";

export function ConflictSuggestionPanel(props: {
  loading: () => boolean;
  suggestion: () => ConflictSuggestionDto | null;
  error: () => string;
  onRequest: () => void;
  onApply: (text: string) => void;
  onDismiss: () => void;
}) {
  return (
    <View
      class={`w-[340px] shrink-0 flex-col border-l ${palette().border} ${palette().surface} min-h-0`
      }
    >
      <View
        class={`flex-row items-center justify-between gap-2 px-3 py-2 border-b ${palette().border} min-w-0`
        }
      >
        <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
          <Text class={`text-[12px] font-semibold truncate ${palette().text}`}>
            {() => uiText("合并建议", "Merge Suggestion")}
          </Text>
          {() => {
            const s = props.suggestion();
            if (!s) return null;
            return (
              <Badge
                label={s.usedFallback ? "SmartMerge" : s.model || "AI"}
                tone={s.usedFallback ? "warning" : "accent"}
              />
            );
          }}
        </View>
        <View class="shrink-0 flex-row items-center gap-1">
          <Button
            label={() =>
              props.loading()
                ? uiText("正在生成…", "Generating...")
                : uiText("重新生成", "Refresh")
            }
            size="xs"
            variant="ghost"
            disabled={() => props.loading()}
            onPress={props.onRequest}
          />
          <IconButton
            svgIcon="close"
            iconSize={13}
            size="xs"
            tooltip={() => uiText("关闭建议面板", "Close suggestion panel")}
            onPress={props.onDismiss}
          />
        </View>
      </View>

      <View class="flex-1 flex-col min-h-0 p-3 gap-2">
        {() => {
          const err = props.error();
          if (err) {
            return (
              <View class={`p-2.5 rounded-md border ${palette().dangerBorder} ${palette().dangerBg}`}>
                <Text class={`text-[12px] ${palette().dangerText}`}>{err}</Text>
              </View>
            );
          }
          if (props.loading()) {
            return (
              <View class="flex-1 items-center justify-center">
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => uiText("正在分析 BASE / OURS / THEIRS 三方内容…", "Analyzing BASE / OURS / THEIRS stages...")}
                </Text>
              </View>
            );
          }
          const s = props.suggestion();
          if (!s) {
            return (
              <View class="flex-1 items-center justify-center gap-2 px-3">
                <Text class={`text-[12px] text-center ${palette().textMuted}`}>
                  {() =>
                    uiText(
                      "请求 AI 生成合并建议（离线或未配置 AI 时自动回退为本地 Rust 三方 SmartMerge）。",
                      "Request an AI merge proposal (falls back to deterministic Rust 3-way Smart Merge when offline or unconfigured).",
                    )
                  }
                </Text>
                <Button
                  label={() => uiText("生成建议", "Generate Proposal")}
                  size="sm"
                  variant="primary"
                  onPress={props.onRequest}
                />
              </View>
            );
          }
          return (
            <View class="flex-1 flex-col min-h-0 gap-2">
              <View class="flex-row items-center justify-between">
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {s.provider}
                  {s.usedFallback ? uiText("（本地回退）", " (offline fallback)") : ""}
                </Text>
              </View>
              <Scroll
                smoothWheel
                class={`flex-1 min-h-0 rounded-md border p-2 ${palette().border} ${palette().canvas}`
                }
              >
                <Text class={`text-[12px] font-mono ${palette().text}`}>
                  {s.response}
                </Text>
              </Scroll>
              <View class="flex-row items-center justify-end gap-1.5 pt-1">
                <Button
                  label={() => uiText("关闭", "Dismiss")}
                  size="xs"
                  variant="ghost"
                  onPress={props.onDismiss}
                />
                <Button
                  label={() => uiText("应用到编辑器", "Apply to Editor")}
                  size="xs"
                  variant="primary"
                  onPress={() => props.onApply(s.response)}
                />
              </View>
            </View>
          );
        }}
      </View>
    </View>
  );
}
