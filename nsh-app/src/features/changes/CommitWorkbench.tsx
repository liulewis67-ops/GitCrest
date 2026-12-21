// Commit Workbench: Summary + Description, Amend / Sign-off / Sign toggles,
// on-demand AI Commit Message Assistant, sensitive-file guard, and Commit / Commit & Push actions.

import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest, type CommitSuggestionDto } from "../../api/native";
import { Badge, Button } from "../../components";
import { formatCoreError } from "../../domain/i18n";
import {
  activeRepository,
  pushNotice,
  type RepoWorkspaceScope,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface CommitWorkbenchProps {
  scope: RepoWorkspaceScope;
}

export function CommitWorkbench(props: CommitWorkbenchProps) {
  const showDescription = signal(false);
  const aiOpen = signal(false);
  const aiLoading = signal(false);
  const aiSummaryMode = signal(false);
  const aiSuggestion = signal<CommitSuggestionDto | null>(null);

  async function requestAiSuggestion(summaryMode: boolean) {
    aiSummaryMode.set(summaryMode);
    aiOpen.set(true);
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
      showDescription.set(true);
    } else {
      props.scope.commitSummary.set(first);
      if (rest) {
        props.scope.commitDescription.set(rest);
        showDescription.set(true);
      }
    }
    aiOpen.set(false);
    pushNotice("success", "Applied suggested commit text");
  }

  return (
    <View
      class={() =>
        `p-2.5 border-t ${palette().border} ${palette().surfaceSoft} flex-col gap-2`
      }
    >
      {/* Sensitive file warning */}
      {() =>
        props.scope.statusSummary().hasSensitiveSelected ? (
          <View
            class={() =>
              `px-2 py-1 rounded border border-[#d4b477] bg-[#d4b477]/10 flex-row items-center justify-between`
            }
          >
            <Text class={() => `text-[11px] ${palette().warningText}`}>
              Sensitive file selected (.env / key / secret)
            </Text>
          </View>
        ) : null
      }

      {/* On-Demand AI Commit Message Assistant Panel */}
      {() =>
        aiOpen() ? (
          <View
            class={() =>
              `p-2 rounded border ${palette().borderStrong} ${palette().surfaceRaised} flex-col gap-1.5`
            }
          >
            <View class="flex-row items-center justify-between">
              <View class="flex-row items-center gap-1.5">
                <Text class={() => `text-[11px] font-semibold ${palette().accentText}`}>
                  Commit Assistant
                </Text>
                {aiSuggestion() ? (
                  <Badge
                    label={aiSuggestion()!.source === "ai" ? aiSuggestion()!.model : "Local Diff"}
                    tone="accent"
                  />
                ) : null}
              </View>
              <View class="flex-row items-center gap-1">
                <Button
                  label="Msg"
                  size="xs"
                  active={() => !aiSummaryMode()}
                  onPress={() => void requestAiSuggestion(false)}
                />
                <Button
                  label="Summary"
                  size="xs"
                  active={() => aiSummaryMode()}
                  onPress={() => void requestAiSuggestion(true)}
                />
                <Button label="✕" size="xs" variant="ghost" onPress={() => aiOpen.set(false)} />
              </View>
            </View>

            {aiLoading() ? (
              <Text class={() => `text-[11px] ${palette().textMuted}`}>
                Analyzing selected changes...
              </Text>
            ) : aiSuggestion() ? (
              <View class="flex-col gap-1.5">
                <View class={() => `p-2 rounded ${palette().canvas} border ${palette().border}`}>
                  <Text class={() => `text-[11px] font-mono ${palette().text}`}>
                    {aiSuggestion()!.text}
                  </Text>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class={() => `text-[10px] ${palette().textMuted}`}>
                    Reviewed {aiSuggestion()!.fileCount} file(s)
                  </Text>
                  <Button
                    label="Apply"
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

      {/* Summary & Optional Description Inputs */}
      <View class="flex-row items-center gap-1">
        <Input
          class={() =>
            `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder="Commit summary (required)..."
          value={() => props.scope.commitSummary()}
          onChange={({ value }: { value: string }) => props.scope.commitSummary.set(value)}
        />
        <Button
          label="✦ AI"
          size="xs"
          variant="secondary"
          onPress={() => void requestAiSuggestion(false)}
        />
      </View>

      {() =>
        showDescription() ? (
          <Input
            class={() =>
              `w-full px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
            }
            placeholder="Extended description (optional)..."
            value={() => props.scope.commitDescription()}
            onChange={({ value }: { value: string }) => props.scope.commitDescription.set(value)}
          />
        ) : null
      }

      {/* Commit Options Row */}
      <View class="flex-row items-center justify-between gap-1">
        <View class="flex-row items-center gap-1">
          <Button
            label="Amend"
            size="xs"
            active={() => props.scope.amend()}
            onPress={() => props.scope.amend.set(!props.scope.amend())}
          />
          <Button
            label="Sign-off"
            size="xs"
            active={() => props.scope.signOff()}
            onPress={() => props.scope.signOff.set(!props.scope.signOff())}
          />
          <Button
            label="GPG"
            size="xs"
            active={() => props.scope.sign()}
            onPress={() => props.scope.sign.set(!props.scope.sign())}
          />
          <Button
            label={showDescription() ? "−Body" : "+Body"}
            size="xs"
            variant="ghost"
            onPress={() => showDescription.set(!showDescription())}
          />
        </View>
      </View>

      {/* Primary Commit & Commit+Push Buttons */}
      <View class="flex-row items-center gap-1.5">
        <Button
          label={() =>
            props.scope.committing()
              ? "Committing..."
              : props.scope.amend()
                ? `Amend (${props.scope.statusSummary().selectedCount})`
                : `Commit (${props.scope.statusSummary().selectedCount})`
          }
          variant="primary"
          size="sm"
          disabled={() => !props.scope.canCommit()}
          onPress={() => {
            const head = activeRepository()?.head ?? "";
            void props.scope.submitCommit(head);
          }}
        />
        <Button
          label="Commit & Push"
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
