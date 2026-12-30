// Welcome Page faithfully restored from v0.1.13 (`src/pages/welcome/WelcomePage.tsx` & `DESIGN.md` D4):
// Leads with "Recent repositories" when populated, single clean action row (Open / Clone / Initialize),
// borderless scannable repository rows with state icon, parent disambiguation, quiet HEAD/branch,
// star favorite toggle, locate/remove actions, and minimal privacy footer.

import { computed, Scroll, signal, Text, View } from "nsh";
import { GitCrest } from "../../api/native";
import { BrandMark, Button, Icon, IconButton, SearchField } from "../../components";
import { t } from "../../domain/i18n";
import {
  catalogLoading,
  openDialog,
  openRepository,
  sortedRecentRepositories,
  toggleRepositoryFavorite,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface WelcomePageProps {
  onOpenLocalFolder: () => void;
  onInitLocalFolder: () => void;
}

/** Disambiguate duplicate repository names by showing shortest parent folder name (v0.1.13 D4). */
function computeDuplicateParents(repos: ReadonlyArray<{ name: string; path: string }>): Map<string, string> {
  const counts = new Map<string, number>();
  for (const r of repos) {
    counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  }
  const map = new Map<string, string>();
  for (const r of repos) {
    if ((counts.get(r.name) ?? 0) > 1) {
      const parts = r.path.split(/[\\/]/).filter(Boolean);
      if (parts.length >= 2) {
        map.set(r.path, parts[parts.length - 2]);
      }
    }
  }
  return map;
}

export function WelcomePage(props: WelcomePageProps) {
  const searchQuery = signal("");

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

  const duplicateParents = computed(() => computeDuplicateParents(sortedRecentRepositories()));

  async function handleLocateRepo() {
    const chosen = await GitCrest.chooseFolder("Locate Repository Folder");
    if (chosen) {
      await openRepository(chosen);
    }
  }

  return (
    <View class="flex-1 flex-col items-center justify-between px-12 pt-10 pb-6 min-h-0">
      <View class="w-[960px] max-w-full flex-1 flex-col min-h-0">
        {/* Heading & Single Action Row (v0.1.13 D4: Recent repositories leads when populated) */}
        <View class="flex-col">
          <View class="flex-row items-center gap-3">
            <View
              class={`w-[36px] h-[36px] ${palette().radiusDialog} ${palette().surfaceSoft} border ${palette().border} items-center justify-center shrink-0`}
            >
              <BrandMark size={22} />
            </View>
            <View class="flex-col">
              <Text class={`text-[22px] font-semibold tracking-tight leading-tight ${palette().text}`}>
                {() =>
                  sortedRecentRepositories().length > 0
                    ? t("welcome.recent")
                    : `${t("welcome.title1")} ${t("welcome.title2")}`
                }
              </Text>
              {() =>
                sortedRecentRepositories().length === 0 ? (
                  <Text class={`text-[13px] mt-1 leading-relaxed ${palette().textSecondary}`}>
                    {() => t("welcome.subtitle")}
                  </Text>
                ) : null
              }
            </View>
          </View>

          <View class="flex-row items-center gap-2 mt-5 mb-6">
            <Button
              label={() => (catalogLoading() ? t("welcome.opening") : t("welcome.openLocal"))}
              icon="plus"
              variant="primary"
              size="md"
              disabled={() => catalogLoading()}
              onPress={props.onOpenLocalFolder}
            />
            <Button
              label={() => t("welcome.clone")}
              icon="download"
              variant="secondary"
              size="md"
              disabled={() => catalogLoading()}
              onPress={() => openDialog({ kind: "clone" })}
            />
            <Button
              label={() => t("welcome.init")}
              icon="folderPlus"
              variant="secondary"
              size="md"
              disabled={() => catalogLoading()}
              onPress={props.onInitLocalFolder}
            />
          </View>
        </View>

        {/* Recent Repositories List */}
        <View class="flex-1 flex-col min-h-0">
          {() => {
            const all = sortedRecentRepositories();
            if (all.length === 0) {
              return (
                <View
                  class={`flex-1 items-center justify-center ${palette().radiusLg} border ${palette().border} ${palette().surface} p-10`}
                >
                  <View class="items-center flex-col gap-3 max-w-[380px]">
                    <View
                      class={`w-[56px] h-[56px] rounded-full ${palette().surfaceSoft} border ${palette().border} items-center justify-center`}
                    >
                      <BrandMark size={30} />
                    </View>
                    <Text class={`text-[15px] font-semibold text-center ${palette().text}`}>
                      {() => t("welcome.emptyTitle")}
                    </Text>
                    <Text class={`text-[13px] text-center leading-relaxed ${palette().textSecondary}`}>
                      {() => t("welcome.emptyBody")}
                    </Text>
                  </View>
                </View>
              );
            }

            return (
              <View class="flex-1 flex-col min-h-0">
                {/* Search Header */}
                <View class="flex-row items-center justify-between gap-3 pb-3 min-w-0">
                  <SearchField
                    size="sm"
                    class="flex-1 min-w-[200px] max-w-[380px]"
                    placeholder={() => t("welcome.searchRecent")}
                    value={() => searchQuery()}
                    onChange={(value) => searchQuery.set(value)}
                  />
                  <Text class={`text-[12px] shrink-0 ${palette().textMuted}`}>
                    {() => t("welcome.favoritesFirst")}
                  </Text>
                </View>

                <View
                  class={`flex-1 min-h-0 rounded-[10px] border ${palette().border} ${palette().surface} overflow-hidden flex-col`}
                >
                  <Scroll smoothWheel class="flex-1 min-h-0">
                    {() => {
                      const list = filteredRepos();
                      const parents = duplicateParents();
                      if (list.length === 0) {
                        return (
                          <View class="py-10 px-6 items-center">
                            <Text class={`text-[13px] ${palette().textSecondary}`}>
                              {() => t("welcome.noMatches")}
                            </Text>
                          </View>
                        );
                      }
                      return list.map((repo, idx) => {
                        const missing = repo.availability === "missing";
                        const state = missing
                          ? "missing"
                          : repo.detached
                            ? "detached"
                            : repo.state !== "normal"
                              ? "busy"
                              : "ready";
                        const parentSuffix = parents.get(repo.path);

                        return (
                          <View
                            class={`flex-row items-center gap-3 min-h-[64px] px-4 py-2.5 ${
                              idx > 0 ? `border-t ${palette().border}` : ""
                            } ${palette().hoverSurface}`}
                          >
                          {/* State Indicator Icon (calm repo mark when ready; amber strictly for exceptions) */}
                          <View
                            class={`w-[28px] h-[28px] ${palette().radiusControl} items-center justify-center shrink-0 ${
                              state === "ready" ? palette().surfaceSoft : palette().warningBg
                            }`}
                          >
                            <Icon
                              name={state === "ready" ? "repo" : "warning"}
                              size={14}
                              tone={state === "ready" ? "secondary" : "warning"}
                            />
                          </View>

                          {/* Main Clickable Repository Identity + Branch */}
                          <View
                            onPress={() => {
                              if (missing) {
                                void handleLocateRepo();
                              } else {
                                void openRepository(repo.path);
                              }
                            }}
                            class="flex-1 flex-row items-center justify-between gap-4 py-1 cursor-pointer min-w-0"
                          >
                            <View class="flex-col gap-1 flex-1 min-w-0">
                              <View class="flex-row items-center gap-2 min-w-0">
                                <Text class={`text-[13px] font-semibold truncate ${palette().text}`}>
                                  {repo.name}
                                </Text>
                                {repo.isFavorite ? (
                                  <Text class={`text-[12px] ${palette().textMuted}`}>
                                    {() => t("welcome.favoriteSuffix")}
                                  </Text>
                                ) : null}
                                {parentSuffix ? (
                                  <Text class={`text-[12px] ${palette().textSecondary}`}>
                                    {parentSuffix}
                                  </Text>
                                ) : null}
                              </View>
                              <Text
                                class={`text-[12px] truncate ${
                                  missing ? palette().warningText : palette().textSecondary
                                }`}
                              >
                                {missing
                                  ? t("welcome.unavailable", { path: repo.path })
                                  : repo.path}
                              </Text>
                            </View>

                            {/* Quiet Tonal Branch Pill */}
                            <View
                              class={`shrink-0 flex-row items-center gap-1.5 px-2.5 py-1 ${palette().radiusControl} max-w-[240px] overflow-hidden ${
                                missing
                                  ? `${palette().warningBg}`
                                  : palette().surfaceSoft
                              }`}
                            >
                              {!missing && !repo.detached && repo.head ? (
                                <Text
                                  class={`text-[12px] shrink-0 font-semibold ${palette().accentStrongText}`}
                                >
                                  HEAD
                                </Text>
                              ) : null}
                              <Text
                                class={`text-[12px] font-mono flex-1 min-w-0 truncate ${
                                  missing ? palette().warningText : palette().textSecondary
                                }`}
                              >
                                {missing
                                  ? t("rr.unavailable")
                                  : repo.detached
                                    ? t("welcome.detached")
                                    : repo.branch || t("welcome.unborn")}
                              </Text>
                            </View>
                          </View>

                          {/* Row Actions */}
                          <View class="flex-row items-center gap-1 shrink-0">
                            <View
                              onPress={() => void toggleRepositoryFavorite(repo.repoId)}
                              class={`w-[28px] h-[28px] items-center justify-center ${palette().radiusControl} cursor-pointer ${
                                repo.isFavorite ? "opacity-100" : "opacity-45 hover:opacity-100"
                              } ${palette().hoverSurface}`}
                            >
                              <Icon
                                name={repo.isFavorite ? "starFilled" : "star"}
                                size={14}
                                tone={repo.isFavorite ? "warning" : "muted"}
                              />
                            </View>
                            {missing ? (
                              <Button
                                label={() => t("welcome.locate")}
                                size="xs"
                                variant="ghost"
                                onPress={() => void handleLocateRepo()}
                              />
                            ) : null}
                            <View class="opacity-45 hover:opacity-100">
                              <IconButton
                                svgIcon="close"
                                iconSize={13}
                                size="xs"
                                tooltip={() => t("welcome.remove")}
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
                        </View>
                      );
                    });
                  }}
                </Scroll>
                </View>
              </View>
            );
          }}
        </View>
      </View>

      {/* Calm v0.1.13 Footer */}
      <View
        class={`w-[960px] max-w-full flex-row items-center justify-between pt-5 mt-4 border-t ${palette().border}`}
      >
        <View class="flex-row items-center gap-2.5">
          <Text class={`text-[12px] ${palette().textSecondary}`}>
            {() => t("welcome.private")}
          </Text>
          <View class={`w-[1px] h-3 ${palette().borderStrong} border-l`} />
          <Text class={`text-[12px] ${palette().textSecondary}`}>
            {() => t("welcome.onDevice")}
          </Text>
        </View>
        <Text class={`text-[12px] ${palette().textMuted}`}>{`v${GitCrest.getAppVersion()}`}</Text>
      </View>
    </View>
  );
}
