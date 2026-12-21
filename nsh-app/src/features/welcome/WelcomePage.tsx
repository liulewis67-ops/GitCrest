// Welcome Page: Native folder open/init actions, drag-and-drop hint, searchable Recent Repositories
// (favorites pinned first, availability state, star/unstar, locate missing, remove confirmation).

import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest } from "../../api/native";
import { Badge, Button, IconButton } from "../../components";
import { t } from "../../domain/i18n";
import { displayShortcut } from "../../domain/shortcuts";
import {
  catalogLoading,
  desktopState,
  openDialog,
  openRepository,
  shortcutPreferences,
  sortedRecentRepositories,
  toggleRepositoryFavorite,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface WelcomePageProps {
  onOpenLocalFolder: () => void;
  onInitLocalFolder: () => void;
}

export function WelcomePage(props: WelcomePageProps) {
  const searchQuery = signal("");
  const quickPath = signal("");

  const filteredRepos = computed(() => {
    const q = searchQuery().trim().toLowerCase();
    const list = sortedRecentRepositories();
    if (!q) return list;
    return list.filter(
      (repo) =>
        repo.name.toLowerCase().includes(q) ||
        repo.path.toLowerCase().includes(q) ||
        repo.branch.toLowerCase().includes(q),
    );
  });

  async function handleQuickOpen() {
    const path = quickPath().trim();
    if (!path) return;
    const id = await openRepository(path);
    if (id) quickPath.set("");
  }

  async function handleLocateRepo() {
    const chosen = await GitCrest.chooseFolder("Locate Repository Folder");
    if (chosen) {
      await openRepository(chosen);
    }
  }

  return (
    <View class="flex-1 flex-col items-center justify-between px-8 py-8 min-h-0">
      <View class="w-[680px] max-w-full flex-1 flex-col gap-5 min-h-0">
        {/* Hero Intro & Primary Repository Actions */}
        <View class="flex-col gap-2">
          <Text class={() => `text-2xl font-semibold ${palette().text}`}>
            {() => `${t("welcome.title1")} ${t("welcome.title2")}`}
          </Text>
          <Text class={() => `text-xs ${palette().textSecondary}`}>
            {() => t("welcome.subtitle")}
          </Text>
          <View class="flex-row items-center gap-2 mt-2">
            <Button
              label={() => (catalogLoading() ? t("welcome.opening") : t("welcome.openLocal"))}
              shortcut={displayShortcut(shortcutPreferences().openRepository)}
              variant="primary"
              disabled={() => catalogLoading()}
              onPress={props.onOpenLocalFolder}
            />
            <Button
              label={() => t("welcome.init")}
              shortcut={displayShortcut(shortcutPreferences().initializeRepository)}
              variant="secondary"
              disabled={() => catalogLoading()}
              onPress={props.onInitLocalFolder}
            />
            <Button
              label="Clone..."
              variant="secondary"
              disabled={() => catalogLoading()}
              onPress={() => openDialog({ kind: "clone" })}
            />
            <View class="flex-row items-center gap-1.5 flex-1 ml-2">
              <Input
                class={() =>
                  `flex-1 px-2.5 py-1 rounded border ${palette().border} ${palette().surface} text-xs ${palette().text}`
                }
                placeholder="Or paste local repository path..."
                value={() => quickPath()}
                onChange={({ value }: { value: string }) => quickPath.set(value)}
              />
              <Button
                label={t("welcome.open")}
                variant="secondary"
                size="sm"
                disabled={() => !quickPath().trim() || catalogLoading()}
                onPress={handleQuickOpen}
              />
            </View>
          </View>
        </View>

        {/* Recent Repositories Section */}
        <View class="flex-1 flex-col gap-2 min-h-0">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2">
              <Text class={() => `text-xs font-semibold ${palette().text}`}>
                {() => t("welcome.recent")}
              </Text>
              <Badge label={() => String(sortedRecentRepositories().length)} />
            </View>
            <Input
              class={() =>
                `w-64 px-2.5 py-1 rounded border ${palette().border} ${palette().surface} text-xs ${palette().text}`
              }
              placeholder={t("welcome.searchRecent")}
              value={() => searchQuery()}
              onChange={({ value }: { value: string }) => searchQuery.set(value)}
            />
          </View>

          <Scroll
            class={() =>
              `flex-1 min-h-0 rounded-md border ${palette().border} ${palette().surface}`
            }
          >
            {() => {
              const all = sortedRecentRepositories();
              if (all.length === 0) {
                return (
                  <View class="p-8 items-center justify-center flex-col gap-2">
                    <Text class={() => `text-sm font-medium ${palette().text}`}>
                      {() => t("welcome.emptyTitle")}
                    </Text>
                    <Text class={() => `text-xs ${palette().textMuted}`}>
                      Choose a folder above or drag & drop any Git repository folder onto this window.
                    </Text>
                  </View>
                );
              }
              const list = filteredRepos();
              if (list.length === 0) {
                return (
                  <View class="p-6 items-center">
                    <Text class={() => `text-xs ${palette().textMuted}`}>
                      {() => t("welcome.noMatches")}
                    </Text>
                  </View>
                );
              }
              return list.map((repo) => {
                const missing = repo.availability === "missing";
                const stateDot = missing
                  ? "bg-[#d98787]"
                  : repo.state !== "normal"
                    ? "bg-[#d4b477]"
                    : "bg-[#8fcba0]";
                return (
                  <View
                    key={repo.repoId}
                    class={() =>
                      `flex-row items-center justify-between px-3 py-2.5 border-b ${palette().border} gap-3`
                    }
                  >
                    <View
                      onPress={() => {
                        if (!missing) void openRepository(repo.path);
                      }}
                      class="flex-row items-center gap-2.5 flex-1 min-w-0"
                    >
                      <View class={`w-2 h-2 rounded-full ${stateDot}`} />
                      <View class="flex-col gap-0.5 flex-1 min-w-0">
                        <View class="flex-row items-center gap-1.5">
                          <Text class={() => `text-xs font-semibold ${palette().text}`}>
                            {repo.name}
                          </Text>
                          {repo.isFavorite ? <Badge label="★" tone="warning" /> : null}
                          {repo.state !== "normal" && !missing ? (
                            <Badge label={repo.state} tone="warning" />
                          ) : null}
                        </View>
                        <Text
                          class={() =>
                            `text-[11px] ${missing ? palette().dangerText : palette().textMuted}`
                          }
                        >
                          {missing ? `${t("rr.unavailable")} · ${repo.path}` : repo.path}
                        </Text>
                      </View>
                    </View>

                    <View class="flex-row items-center gap-1.5">
                      <Badge
                        label={
                          missing
                            ? t("rr.unavailable")
                            : repo.detached
                              ? "detached"
                              : repo.branch || "unborn"
                        }
                        tone={missing ? "danger" : "accent"}
                      />
                      <IconButton
                        icon={repo.isFavorite ? "★" : "☆"}
                        onPress={() => void toggleRepositoryFavorite(repo.repoId)}
                      />
                      {missing ? (
                        <Button
                          label={t("welcome.locate")}
                          size="xs"
                          variant="secondary"
                          onPress={() => void handleLocateRepo()}
                        />
                      ) : null}
                      <Button
                        label={t("welcome.remove")}
                        size="xs"
                        variant="ghost"
                        onPress={() =>
                          openDialog({
                            kind: "confirmRemoveRepo",
                            repoId: repo.repoId,
                            repoName: repo.name,
                          })
                        }
                      />
                    </View>
                  </View>
                );
              });
            }}
          </Scroll>
        </View>
      </View>

      {/* Footer */}
      <View
        class={() =>
          `w-[680px] max-w-full flex-row items-center justify-between pt-3 mt-3 border-t ${palette().border}`
        }
      >
        <Text class={() => `text-[11px] ${palette().textMuted}`}>
          {() => `${t("welcome.private")} · ${t("welcome.onDevice")} · Drop a folder anywhere to open`}
        </Text>
        <Text class={() => `text-[11px] font-mono ${palette().textMuted}`}>
          {() =>
            desktopState().coldStartMs > 0
              ? `GitCrest NSH · Cold ${desktopState().coldStartMs.toFixed(0)}ms`
              : "GitCrest NSH Native"
          }
        </Text>
      </View>
    </View>
  );
}
