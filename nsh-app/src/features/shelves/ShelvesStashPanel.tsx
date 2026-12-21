// ShelfCenter & StashList panels integrated into ChangesWorkbench left rail.

import { effect, Scroll, signal, Text, View } from "nsh";
import { GitCrest, type ShelfItemDto, type StashItemDto } from "../../api/native";
import { Badge, Button } from "../../components";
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
    void refresh();
  });

  return (
    <View class={() => `flex-col border-t ${palette().border} ${palette().surfaceSoft} max-h-64`}>
      <View class={() => `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border}`}>
        <Text class={() => `text-[11px] font-semibold ${palette().text}`}>
          Saved Shelves ({() => shelves().length})
        </Text>
        <Button label="↻" size="xs" variant="ghost" onPress={() => void refresh()} />
      </View>
      <Scroll class="max-h-52">
        {() => {
          if (loading() && shelves().length === 0) {
            return (
              <View class="p-3 items-center">
                <Text class={() => `text-xs ${palette().textMuted}`}>Loading shelves...</Text>
              </View>
            );
          }
          const list = shelves();
          if (list.length === 0) {
            return (
              <View class="p-3 items-center gap-1">
                <Text class={() => `text-xs ${palette().textMuted}`}>No saved shelves yet.</Text>
                <Text class={() => `text-[10px] ${palette().textMuted}`}>
                  Right-click a changed file to shelve changes.
                </Text>
              </View>
            );
          }
          return list.map((shelf) => (
            <View
              key={shelf.shelfId}
              class={() => `px-2.5 py-2 border-b ${palette().border} flex-col gap-1`}
            >
              <View class="flex-row items-center justify-between gap-1">
                <Text class={() => `text-xs font-medium ${palette().text}`}>{shelf.name}</Text>
                <Badge label={`${shelf.paths.length} files`} tone="accent" />
              </View>
              {shelf.description ? (
                <Text class={() => `text-[11px] ${palette().textMuted}`}>{shelf.description}</Text>
              ) : null}
              <View class="flex-row items-center gap-1 pt-0.5">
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
          ));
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
    void refresh();
  });

  return (
    <View class={() => `flex-col border-t ${palette().border} ${palette().surfaceSoft} max-h-64`}>
      <View class={() => `flex-row items-center justify-between px-2.5 py-1.5 border-b ${palette().border}`}>
        <Text class={() => `text-[11px] font-semibold ${palette().text}`}>
          Git Stashes ({() => stashes().length})
        </Text>
        <View class="flex-row items-center gap-1">
          <Button
            label="+ Stash"
            size="xs"
            variant="primary"
            onPress={() => openDialog({ kind: "createStash", repoId: props.scope.repoId })}
          />
          <Button label="↻" size="xs" variant="ghost" onPress={() => void refresh()} />
        </View>
      </View>
      <Scroll class="max-h-52">
        {() => {
          if (loading() && stashes().length === 0) {
            return (
              <View class="p-3 items-center">
                <Text class={() => `text-xs ${palette().textMuted}`}>Loading stashes...</Text>
              </View>
            );
          }
          const list = stashes();
          if (list.length === 0) {
            return (
              <View class="p-3 items-center">
                <Text class={() => `text-xs ${palette().textMuted}`}>Stash stack is empty.</Text>
              </View>
            );
          }
          return list.map((entry) => (
            <View
              key={entry.oid}
              class={() => `px-2.5 py-2 border-b ${palette().border} flex-col gap-1`}
            >
              <View class="flex-row items-center justify-between gap-1">
                <Text class={() => `text-[11px] font-mono ${palette().accentText}`}>
                  stash@{"{"}
                  {entry.index}
                  {"}"}
                </Text>
                {entry.branch ? <Badge label={entry.branch} tone="neutral" /> : null}
              </View>
              <Text class={() => `text-xs ${palette().text}`}>{entry.message}</Text>
              <View class="flex-row items-center gap-1 pt-0.5">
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
                  label="→ Shelf"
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
          ));
        }}
      </Scroll>
    </View>
  );
}
