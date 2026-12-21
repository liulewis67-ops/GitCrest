// Application Titlebar: Brand mark, multi-repository tabs, "+" repo menu, quick sync actions,
// command palette button, task center indicator, theme/locale/settings controls.

import { Text, View } from "nsh";
import { Badge, Button, MenuButton, Tabs, WindowControls } from "../../components";
import { t } from "../../domain/i18n";
import { displayShortcut } from "../../domain/shortcuts";
import {
  activateRepoTab,
  activePage,
  activeRepoId,
  activeRepository,
  closeRepoTab,
  getOrCreateRepoScope,
  openDialog,
  openRepositories,
  setActivePage,
  shortcutPreferences,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface AppTitlebarProps {
  onOpenLocalFolder: () => void;
  onInitLocalFolder: () => void;
}

export function AppTitlebar(props: AppTitlebarProps) {
  return (
    <View
      class={() =>
        `flex-row items-center justify-between px-3 py-1.5 border-b ${palette().border} ${palette().surface} gap-2`
      }
    >
      {/* Left: Brand Mark + Open Repository Tabs + New Repo Tab Menu */}
      <View class="flex-row items-center gap-2 flex-1 min-w-0">
        <View
          onPress={() => setActivePage("welcome")}
          class={() =>
            `flex-row items-center gap-1.5 px-2.5 py-1 rounded-md border ${
              activePage() === "welcome"
                ? `${palette().accentSoftBg} border-[#6db6d8]`
                : `${palette().surfaceSoft} ${palette().border}`
            }`
          }
        >
          <View class={() => `w-2 h-2 rounded-full ${palette().accentBg}`} />
          <Text class={() => `text-xs font-semibold ${palette().text}`}>GitCrest</Text>
        </View>

        <Tabs
          items={() =>
            openRepositories().map((repo) => ({
              id: repo.repoId,
              label: repo.name,
              meta: repo.detached ? "detached" : repo.branch,
              closable: true,
            }))
          }
          activeId={() => (activePage() === "workspace" ? activeRepoId() : "")}
          onSelect={(id) => activateRepoTab(id)}
          onClose={(id) => closeRepoTab(id)}
        />

        <MenuButton
          label="+"
          variant="ghost"
          items={() => [
            {
              id: "open-local",
              label: t("welcome.openLocal"),
              shortcut: displayShortcut(shortcutPreferences().openRepository),
              onSelect: props.onOpenLocalFolder,
            },
            {
              id: "open-path",
              label: "Open Repository by Path...",
              onSelect: () => openDialog({ kind: "openRepo" }),
            },
            {
              id: "init-local",
              label: t("welcome.init"),
              shortcut: displayShortcut(shortcutPreferences().initializeRepository),
              separatorBefore: true,
              onSelect: props.onInitLocalFolder,
            },
            {
              id: "clone-remote",
              label: "Clone Remote Repository...",
              onSelect: () => openDialog({ kind: "clone" }),
            },
          ]}
        />
      </View>

      {/* Right: Active Repo Quick Remote Actions + Global Window Controls */}
      <View class="flex-row items-center gap-1.5">
        {() => {
          const repo = activeRepository();
          if (!repo || activePage() !== "workspace") return null;
          const scope = getOrCreateRepoScope(repo.repoId);
          return (
            <View class="flex-row items-center gap-1 mr-1">
              <Badge label={repo.detached ? "HEAD" : repo.branch} tone="accent" />
              <Button
                label="Fetch"
                variant="ghost"
                size="xs"
                onPress={() => void scope.fetchRepo(false)}
              />
              <Button
                label="Pull"
                variant="ghost"
                size="xs"
                onPress={() => openDialog({ kind: "pull", repoId: repo.repoId })}
              />
              <Button
                label="Push"
                variant="ghost"
                size="xs"
                onPress={() => openDialog({ kind: "push", repoId: repo.repoId })}
              />
              <Button
                label="Remotes"
                variant="ghost"
                size="xs"
                onPress={() => openDialog({ kind: "remotes", repoId: repo.repoId })}
              />
            </View>
          );
        }}

        <WindowControls
          onOpenSettings={() =>
            setActivePage(activePage() === "settings" ? "workspace" : "settings")
          }
        />
      </View>
    </View>
  );
}
