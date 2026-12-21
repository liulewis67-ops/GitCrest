// AI / SmartMerge Conflict Suggestion Panel inside standalone ConflictWindow.

import { Scroll, Text, View } from "nsh";
import type { ConflictSuggestionDto } from "../../api/native";
import { Badge, Button } from "../../components";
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
      class={() =>
        `w-[340px] flex-col border-l ${palette().border} ${palette().surface} min-h-0`
      }
    >
      <View
        class={() =>
          `flex-row items-center justify-between px-3 py-2 border-b ${palette().border}`
        }
      >
        <View class="flex-row items-center gap-1.5">
          <Text class={() => `text-xs font-semibold ${palette().text}`}>
            Merge Suggestion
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
        <View class="flex-row items-center gap-1">
          <Button
            label={() => (props.loading() ? "Generating..." : "Refresh")}
            size="xs"
            variant="ghost"
            disabled={() => props.loading()}
            onPress={props.onRequest}
          />
          <Button label="×" size="xs" variant="ghost" onPress={props.onDismiss} />
        </View>
      </View>

      <View class="flex-1 flex-col min-h-0 p-3 gap-2">
        {() => {
          const err = props.error();
          if (err) {
            return (
              <View class="p-2.5 rounded-md border border-red-500/40 bg-red-500/10">
                <Text class="text-xs text-red-400">{err}</Text>
              </View>
            );
          }
          if (props.loading()) {
            return (
              <View class="flex-1 items-center justify-center">
                <Text class={() => `text-xs ${palette().textMuted}`}>
                  Analyzing BASE / OURS / THEIRS stages...
                </Text>
              </View>
            );
          }
          const s = props.suggestion();
          if (!s) {
            return (
              <View class="flex-1 items-center justify-center gap-2 px-3">
                <Text class={() => `text-xs text-center ${palette().textMuted}`}>
                  Request an AI merge proposal (falls back to deterministic Rust 3-way Smart Merge
                  when offline or unconfigured).
                </Text>
                <Button
                  label="Generate Proposal"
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
                <Text class={() => `text-[11px] ${palette().textMuted}`}>
                  {s.provider}
                  {s.usedFallback ? " (offline fallback)" : ""}
                </Text>
              </View>
              <Scroll
                class={() =>
                  `flex-1 min-h-0 rounded-md border p-2 ${palette().border} ${palette().canvas}`
                }
              >
                <Text class={() => `text-[11px] font-mono ${palette().text}`}>
                  {s.response}
                </Text>
              </Scroll>
              <View class="flex-row items-center justify-end gap-1.5 pt-1">
                <Button label="Dismiss" size="xs" variant="ghost" onPress={props.onDismiss} />
                <Button
                  label="Apply to Editor"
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
