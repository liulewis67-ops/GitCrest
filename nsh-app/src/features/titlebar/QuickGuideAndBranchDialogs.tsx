// v0.1.13 Branch Switcher Dialog & Quick Guide Dialog.

import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Button, Dialog, Icon, Kbd } from "../../components";
import { t, uiText, type MessageKey } from "../../domain/i18n";
import { displayShortcut, type ShortcutAction } from "../../domain/shortcuts";
import {
  activeDialog,
  activeRepository,
  closeDialog,
  getOrCreateRepoScope,
  openDialog,
  shortcutPreferences,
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
  const branchQuery = signal("");
  const guideQuery = signal("");

  const activeBranchRepoId = () => {
    const dlg = activeDialog();
    return dlg?.kind === "branchSwitcher" ? dlg.repoId : "";
  };

  const filteredBranches = computed(() => {
    const rid = activeBranchRepoId();
    if (!rid) return [];
    const scope = getOrCreateRepoScope(rid);
    const q = branchQuery().trim().toLowerCase();
    const list = scope
      .branches()
      .filter((b) => !(b.kind === "remote" && b.fullName.endsWith("/HEAD")))
      .sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    if (!q) return list;
    return list.filter(
      (b) => b.name.toLowerCase().includes(q) || b.fullName.toLowerCase().includes(q),
    );
  });

  const localMatches = computed(() => filteredBranches().filter((b) => b.kind === "local"));
  const remoteMatches = computed(() => filteredBranches().filter((b) => b.kind === "remote"));

  return (
    <>
      {/* Branch Switcher Dialog */}
      <Dialog
        open={() => activeDialog()?.kind === "branchSwitcher"}
        title={() => t("nav.branches")}
        subtitle={() => {
          const repo = activeRepository();
          if (!repo) return "";
          return repo.detached
            ? uiText(`HEAD 处于分离状态 (${repo.head.slice(0, 7)})`, `HEAD detached at ${repo.head.slice(0, 7)}`)
            : `${t("picker.branch")}: ${repo.branch || t("page.unbornBranch")}`;
        }}
        widthClass="w-[560px]"
        onClose={() => {
          branchQuery.set("");
          closeDialog();
        }}
        footer={
          <View class="flex-row items-center justify-between w-full">
            <View class="flex-row items-center gap-1.5">
              <Button
                label={() => uiText("新建分支…", "New branch…")}
                icon="plus"
                size="sm"
                variant="secondary"
                onPress={() => {
                  const rid = activeBranchRepoId();
                  branchQuery.set("");
                  if (rid) openDialog({ kind: "createBranch", repoId: rid });
                }}
              />
              <Button
                label={() => t("page.fetchAllShort")}
                icon="refresh"
                size="sm"
                variant="ghost"
                onPress={() => {
                  const rid = activeBranchRepoId();
                  if (rid) void getOrCreateRepoScope(rid).fetchRepo(true);
                }}
              />
            </View>
            <Button
              label={() => t("common.close")}
              size="sm"
              variant="ghost"
              onPress={() => {
                branchQuery.set("");
                closeDialog();
              }}
            />
          </View>
        }
      >
        <View class="flex-col gap-2.5">
          <View class="flex-row items-center gap-2">
            <Icon name="search" size={14} tone="muted" />
            <Input
              autoFocus={true}
              class={`flex-1 h-[32px] px-2.5 ${palette().inputClass}`}
              placeholder={t("bs.filterPlaceholder")}
              value={branchQuery()}
              onChange={({ value }: { value: string }) => branchQuery.set(value)}
            />
          </View>

          <Scroll class="max-h-[360px]">
            {() => {
              const rid = activeBranchRepoId();
              if (!rid) return null;
              const scope = getOrCreateRepoScope(rid);
              const locals = localMatches();
              const remotes = remoteMatches();
              if (locals.length === 0 && remotes.length === 0) {
                return (
                  <View class="py-6 items-center">
                    <Text class={`text-[13px] ${palette().textMuted}`}>
                      {() => t("nav.noBranches")}
                    </Text>
                  </View>
                );
              }
              return (
                <View class="flex-col gap-1">
                  {locals.length > 0 ? (
                    <Text class={`text-[12px] font-semibold px-2 pt-1 pb-0.5 ${palette().textMuted}`}>
                      {() => `${t("bs.local")} (${locals.length})`}
                    </Text>
                  ) : null}
                  {locals.slice(0, 120).map((b) => (
                    <View
                      onPress={() => {
                        if (!b.isCurrent) {
                          closeDialog();
                          branchQuery.set("");
                          void scope.switchBranch(b.name, false, false);
                        }
                      }}
                      class={`flex-row items-center justify-between gap-2 px-2.5 py-2 rounded-[5px] cursor-pointer ${
                        b.isCurrent ? palette().accentSoftBg : palette().hoverAccentSoft
                      }`}
                    >
                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                        <Icon
                          name="branch"
                          size={14}
                          tone={b.isCurrent ? "accentStrong" : "muted"}
                        />
                        <Text
                          class={`text-[13px] truncate ${
                            b.isCurrent ? `font-semibold ${palette().text}` : palette().textSecondary
                          }`}
                        >
                          {b.name}
                        </Text>
                        {b.isCurrent ? (
                          <View
                            class={`px-1.5 py-0.5 rounded-full border ${palette().borderStrong} ${palette().surfaceRaised}`}
                          >
                            <Text class={`text-[12px] leading-none font-semibold ${palette().accentStrongText}`}>
                              HEAD
                            </Text>
                          </View>
                        ) : null}
                        {b.isFavorite ? <Icon name="starFilled" size={12} tone="warning" /> : null}
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        {b.ahead > 0 ? (
                          <Text class={`text-[12px] font-mono ${palette().successText}`}>
                            ↑{b.ahead}
                          </Text>
                        ) : null}
                        {b.behind > 0 ? (
                          <Text class={`text-[12px] font-mono ${palette().warningText}`}>
                            ↓{b.behind}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  ))}

                  {remotes.length > 0 ? (
                    <Text class={`text-[12px] font-semibold px-2 pt-3 pb-0.5 ${palette().textMuted}`}>
                      {() => `${t("bs.remote")} (${remotes.length})`}
                    </Text>
                  ) : null}
                  {remotes.slice(0, 120).map((b) => (
                    <View
                      onPress={() => {
                        closeDialog();
                        branchQuery.set("");
                        void scope.switchBranch(b.name, true, false);
                      }}
                      class={`flex-row items-center justify-between gap-2 px-2.5 py-2 rounded-[5px] cursor-pointer ${palette().hoverAccentSoft}`}
                    >
                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                        <Icon name="cloud" size={14} tone="muted" />
                        <Text class={`text-[13px] truncate ${palette().textSecondary}`}>
                          {b.name}
                        </Text>
                      </View>
                      <Text class={`text-[12px] ${palette().textMuted}`}>
                        {() => uiText("检出", "Checkout")}
                      </Text>
                    </View>
                  ))}
                </View>
              );
            }}
          </Scroll>
        </View>
      </Dialog>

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
          <Button
            label={() => t("common.close")}
            variant="secondary"
            size="sm"
            onPress={() => {
              guideQuery.set("");
              closeDialog();
            }}
          />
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
          <Scroll class="max-h-[380px]">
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
                <View class="flex-col gap-4">
                  {matches.map(({ id, shortcut }) => (
                    <View
                      class={`flex-col gap-1.5 pb-3 border-b ${palette().border}`}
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
