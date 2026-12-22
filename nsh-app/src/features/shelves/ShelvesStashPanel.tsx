// Full-height ShelfCenter & StashList tabs inside CommitPanel (matching v0.1.13 `.shelvesBody` / `.stashBody`).

import { effect, Scroll, signal, Text, View } from "nsh";
import { GitCrest, type ShelfItemDto, type StashItemDto } from "../../api/native";
import { Badge, Button, IconButton } from "../../components";
import { formatCoreError } from "../../domain/i18n";
import { openDialog, pushNotice, refreshTasks, type RepoWorkspaceScope } from "../../stores";
import { palette } from "../../theme/tokens";

export function ShelfCenter(props: { scope: RepoWorkspaceScope }) {
  const shelves = signal<ShelfItemDto[]>([]);
  const loading = signal(false);

  async function refresh() {
    loading.set(true);
    try {
      shelves.set(await GitCrest.listShelves(props.scope.repoId));
    } catch (err) {
      pushNotice("error", "Could not load shelves", formatCoreError(err));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    void props.scope.repoId;
    queueMicrotask(() => void refresh());
  });

  return (
    <View class={`flex-1 flex-col min-h-0 ${palette().surface}`}>
      <View
        class={`flex-row items-center justify-between px-3 py-2 border-b ${palette().border} ${palette().surfaceSoft}`}
      >
        <View class="flex-row items-center gap-1.5">
          <Text class={`text-[13px] font-semibold ${palette().text}`}>Shelves</Text>
          <Badge label={() => String(shelves().length)} />
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            label="Shelve"
            icon="shelve"
            size="xs"
            variant="secondary"
            onPress={() => openDialog({ kind: "quickShelve", repoId: props.scope.repoId, paths: [] })}
          />
          <IconButton svgIcon="refresh" iconSize={13} size="xs" onPress={() => void refresh()} />
        </View>
      </View>

      <Scroll class="flex-1 min-h-0 p-2">
        {() => {
          if (loading() && shelves().length === 0) {
            return (
              <View class="p-4">
                <Text class={`text-[12px] ${palette().textMuted}`}>Loading shelves…</Text>
              </View>
            );
          }
          const list = shelves();
          if (list.length === 0) {
            return (
              <View class="p-4 flex-col gap-1">
                <Text class={`text-[13px] font-medium ${palette().textSecondary}`}>
                  No saved shelves yet
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  Shelve files from the Commit tab to save work-in-progress patches locally.
                </Text>
              </View>
            );
          }
          return (
            <View class="flex-col gap-2">
              {list.map((shelf) => (
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().border} ${palette().surfaceRaised} flex-col gap-1.5`}
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class={`text-[13px] font-semibold truncate flex-1 ${palette().text}`}>
                      {shelf.name}
                    </Text>
                    <Badge label={`${shelf.paths.length} files`} tone="accent" />
                  </View>
                  {shelf.description ? (
                    <Text class={`text-[12px] ${palette().textSecondary}`}>{shelf.description}</Text>
                  ) : null}
                  <View class="flex-row items-center gap-1.5 pt-1">
                    <Button
                      label="Apply"
                      size="xs"
                      variant="primary"
                      onPress={async () => {
                        try {
                          await GitCrest.applyShelf(props.scope.repoId, shelf.shelfId);
                          pushNotice("success", "Shelf applied", shelf.name);
                          void refreshTasks();
                          void props.scope.refreshStatus(true);
                        } catch (err) {
                          pushNotice("error", "Apply shelf failed", formatCoreError(err));
                        }
                      }}
                    />
                    <Button
                      label="Delete"
                      size="xs"
                      variant="danger"
                      onPress={async () => {
                        try {
                          await GitCrest.deleteShelf(props.scope.repoId, shelf.shelfId);
                          pushNotice("info", "Shelf deleted", shelf.name);
                          await refresh();
                        } catch (err) {
                          pushNotice("error", "Delete shelf failed", formatCoreError(err));
                        }
                      }}
                    />
                  </View>
                </View>
              ))}
            </View>
          );
        }}
      </Scroll>
    </View>
  );
}

export function StashList(props: { scope: RepoWorkspaceScope }) {
  const stashes = signal<StashItemDto[]>([]);
  const loading = signal(false);

  async function refresh() {
    loading.set(true);
    try {
      stashes.set(await GitCrest.listStashes(props.scope.repoId));
    } catch (err) {
      pushNotice("error", "Could not load stashes", formatCoreError(err));
    } finally {
      loading.set(false);
    }
  }

  effect(() => {
    void props.scope.repoId;
    queueMicrotask(() => void refresh());
  });

  return (
    <View class={`flex-1 flex-col min-h-0 ${palette().surface}`}>
      <View
        class={`flex-row items-center justify-between px-3 py-2 border-b ${palette().border} ${palette().surfaceSoft}`}
      >
        <View class="flex-row items-center gap-1.5">
          <Text class={`text-[13px] font-semibold ${palette().text}`}>Git Stash</Text>
          <Badge label={() => String(stashes().length)} />
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            label="Stash"
            icon="plus"
            size="xs"
            variant="secondary"
            onPress={() => openDialog({ kind: "createStash", repoId: props.scope.repoId })}
          />
          <IconButton svgIcon="refresh" iconSize={13} size="xs" onPress={() => void refresh()} />
        </View>
      </View>

      <Scroll class="flex-1 min-h-0 p-2">
        {() => {
          if (loading() && stashes().length === 0) {
            return (
              <View class="p-4">
                <Text class={`text-[12px] ${palette().textMuted}`}>Loading stashes…</Text>
              </View>
            );
          }
          const list = stashes();
          if (list.length === 0) {
            return (
              <View class="p-4 flex-col gap-1">
                <Text class={`text-[13px] font-medium ${palette().textSecondary}`}>
                  No stashes yet
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  Create a Git stash to temporarily set aside working tree changes.
                </Text>
              </View>
            );
          }
          return (
            <View class="flex-col gap-2">
              {list.map((entry) => (
                <View
                  class={`p-2.5 rounded-[6px] border ${palette().border} ${palette().surfaceRaised} flex-col gap-1.5`}
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class={`text-[12px] font-mono ${palette().accentStrongText}`}>
                      {`stash@{${entry.index}}`}
                    </Text>
                    {entry.branch ? <Badge label={entry.branch} tone="neutral" /> : null}
                  </View>
                  <Text class={`text-[13px] ${palette().text}`}>{entry.message}</Text>
                  <View class="flex-row items-center gap-1.5 flex-wrap pt-1">
                    <Button
                      label="Apply"
                      size="xs"
                      onPress={async () => {
                        try {
                          await GitCrest.applyStash(props.scope.repoId, entry.oid, false);
                          pushNotice("success", "Stash apply started");
                          void refreshTasks();
                          void props.scope.refreshStatus(true);
                        } catch (err) {
                          pushNotice("error", "Stash apply failed", formatCoreError(err));
                        }
                      }}
                    />
                    <Button
                      label="Pop"
                      size="xs"
                      variant="primary"
                      onPress={async () => {
                        try {
                          await GitCrest.applyStash(props.scope.repoId, entry.oid, true);
                          pushNotice("success", "Stash pop started");
                          void refreshTasks();
                          await refresh();
                        } catch (err) {
                          pushNotice("error", "Stash pop failed", formatCoreError(err));
                        }
                      }}
                    />
                    <Button
                      label="To shelf"
                      size="xs"
                      variant="ghost"
                      onPress={async () => {
                        try {
                          const imported = await GitCrest.importStashToShelf(
                            props.scope.repoId,
                            entry.oid,
                            entry.message,
                            false,
                          );
                          pushNotice("success", "Imported stash to shelf", imported.name);
                        } catch (err) {
                          pushNotice("error", "Import failed", formatCoreError(err));
                        }
                      }}
                    />
                    <Button
                      label="Drop"
                      size="xs"
                      variant="danger"
                      onPress={async () => {
                        try {
                          await GitCrest.dropStash(props.scope.repoId, entry.oid);
                          pushNotice("info", "Stash dropped");
                          await refresh();
                        } catch (err) {
                          pushNotice("error", "Drop failed", formatCoreError(err));
                        }
                      }}
                    />
                  </View>
                </View>
              ))}
            </View>
          );
        }}
      </Scroll>
    </View>
  );
}
