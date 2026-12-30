// Local searchable Quick Guide Dialog (v0.1.13 QuickGuideDialog) with direct quick-action links.

import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Button, Dialog, Icon, Kbd } from "../../components";
import { t, uiText, type MessageKey } from "../../domain/i18n";
import { displayShortcut, type ShortcutAction } from "../../domain/shortcuts";
import {
  activeDialog,
  activeRepoId,
  closeDialog,
  openBranchPicker,
  openDialog,
  openSettingsSection,
  shortcutPreferences,
  toggleCommandPalette,
} from "../../stores";
import { palette } from "../../theme/tokens";

const GUIDE_TOPICS: ReadonlyArray<{
  id: "review" | "commit" | "sync" | "branches" | "recovery";
  shortcut: ShortcutAction;
}> = [
  { id: "review", shortcut: "viewChanges" },
  { id: "commit", shortcut: "commit" },
  { id: "sync", shortcut: "push" },
  { id: "branches", shortcut: "branchSwitcher" },
  { id: "recovery", shortcut: "commandPalette" },
];

export function QuickGuideAndBranchDialogs() {
  const guideQuery = signal("");

  function runTopicAction(id: (typeof GUIDE_TOPICS)[number]["id"]) {
    const rid = activeRepoId();
    guideQuery.set("");
    closeDialog();
    if (id === "branches" && rid) {
      openBranchPicker(rid);
    } else if (id === "sync" && rid) {
      openDialog({ kind: "push", repoId: rid });
    } else if (id === "recovery") {
      toggleCommandPalette(true);
    } else {
      openSettingsSection("shortcuts");
    }
  }

  return (
    <>
      {/* Local Quick Guide Dialog (v0.1.13 QuickGuideDialog) */}
      <Dialog
        open={() => activeDialog()?.kind === "quickGuide"}
        title={() => t("guide.title")}
        widthClass="w-[620px]"
        onClose={() => {
          guideQuery.set("");
          closeDialog();
        }}
        footer={
          <View class="flex-row items-center justify-between w-full">
            <Button
              label={() => uiText("自定义快捷键", "Customize shortcuts")}
              variant="ghost"
              size="sm"
              onPress={() => {
                guideQuery.set("");
                closeDialog();
                openSettingsSection("shortcuts");
              }}
            />
            <Button
              label={() => t("common.close")}
              variant="secondary"
              size="sm"
              onPress={() => {
                guideQuery.set("");
                closeDialog();
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-3">
          <View class="flex-row items-center gap-2">
            <Icon name="search" size={14} tone="muted" />
            <Input
              autoFocus={true}
              class={`flex-1 h-[32px] px-2.5 ${palette().inputClass}`}
              placeholder={t("guide.search")}
              value={guideQuery()}
              onChange={({ value }: { value: string }) => guideQuery.set(value)}
            />
          </View>
          <Scroll smoothWheel class="max-h-[380px]">
            {() => {
              const q = guideQuery().trim().toLowerCase();
              const prefs = shortcutPreferences();
              const matches = GUIDE_TOPICS.filter(({ id }) => {
                if (!q) return true;
                const title = t(`guide.${id}.title` as MessageKey);
                const body = t(`guide.${id}.body` as MessageKey);
                return `${title} ${body}`.toLowerCase().includes(q);
              });
              if (matches.length === 0) {
                return (
                  <View class="py-6 items-center">
                    <Text class={`text-[13px] ${palette().textMuted}`}>
                      {() => t("guide.noMatches")}
                    </Text>
                  </View>
                );
              }
              return (
                <View class="flex-col gap-3">
                  {matches.map(({ id, shortcut }) => (
                    <View
                      onPress={() => runTopicAction(id)}
                      class={`flex-col gap-1.5 p-2.5 ${palette().radiusControl} border ${palette().border} cursor-pointer ${palette().hoverSoft}`}
                    >
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class={`text-[14px] font-semibold ${palette().text}`}>
                          {() => t(`guide.${id}.title` as MessageKey)}
                        </Text>
                        <Kbd label={() => displayShortcut(prefs[shortcut])} />
                      </View>
                      <Text class={`text-[13px] leading-relaxed ${palette().textSecondary}`}>
                        {() => t(`guide.${id}.body` as MessageKey)}
                      </Text>
                    </View>
                  ))}
                </View>
              );
            }}
          </Scroll>
        </View>
      </Dialog>
    </>
  );
}
