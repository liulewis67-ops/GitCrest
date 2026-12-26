// Self-drawn frameless 40px Application Titlebar matching v0.1.13 (`src/app/layouts/AppTitlebar.tsx`):
// Top hairline border, native `windowDrag` drag region, frameless BrandMark + GitCrest,
// document-style repository tabs, "+" new repo trigger, Search commands, Tasks, Settings gear,
// Help guide, quiet connection dot, and flush-right Windows caption controls.

import { Text, View } from "nsh";
import { BrandMark, IconButton, makeTooltip, Tabs, WindowControls } from "../../components";
import { t, uiText } from "../../domain/i18n";
import {
  activateRepoTab,
  activePage,
  activeRepoId,
  activeRepository,
  closeRepoTab,
  closeTitlebarMenus,
  isMacPlatform,
  newRepoMenuOpen,
  openDialog,
  openRepositories,
  setActivePage,
  toggleNewRepoMenu,
  waitingConflictTasks,
} from "../../stores";
import { palette } from "../../theme/tokens";

export interface AppTitlebarProps {
  onOpenLocalFolder: () => void;
  onInitLocalFolder: () => void;
}

export function AppTitlebar(_props: AppTitlebarProps) {
  return (
    <View
      desktop={{ windowDrag: true }}
      class={`h-[40px] flex-row items-center justify-between ${isMacPlatform() ? "pl-[76px] pr-3" : "pl-4 pr-0"} border-t ${palette().border} border-b ${palette().border} ${palette().canvas} gap-2`}
    >
      {/* Left: Brand Mark + Document Repository Tabs + "+" Button + Flexible Drag Spacer */}
      <View class="flex-row items-center h-full gap-2 flex-1 min-w-0">
        <View
          desktop={{ windowDrag: false }}
          tooltip={makeTooltip(() => t("titlebar.goWelcome"))}
          onPress={() => {
            closeTitlebarMenus();
            setActivePage("welcome");
          }}
          class="flex-row items-center gap-2 pr-1 cursor-pointer hover:opacity-90"
        >
          <BrandMark size={20} />
          <Text class={`text-[13px] font-semibold tracking-tight ${palette().text}`}>
            GitCrest
          </Text>
        </View>

        <View class="flex-row items-end h-full ml-1 min-w-0 overflow-hidden">
          <View class="flex-row items-end h-full min-w-0 overflow-hidden">
            <Tabs
              variant="document"
              items={() =>
                openRepositories().map((repo) => ({
                  id: repo.repoId,
                  label: repo.name,
                  tooltip: repo.path,
                  icon: "repo",
                  closable: true,
                }))
              }
              activeId={() => (activePage() !== "welcome" ? activeRepoId() : "")}
              onSelect={(id) => {
                closeTitlebarMenus();
                activateRepoTab(id);
              }}
              onClose={(id) => closeRepoTab(id)}
            />
          </View>

          {/* "+" New Repository Tab Trigger (menu renders at root via TitlebarOverlays) */}
          <View desktop={{ windowDrag: false }} class="shrink-0 pb-[5px] ml-1">
            <IconButton
              svgIcon="plus"
              iconSize={14}
              size="xs"
              tooltip={() => uiText("打开或新建仓库", "Open or add repository")}
              active={() => newRepoMenuOpen()}
              onPress={() => toggleNewRepoMenu()}
            />
          </View>
        </View>

        {/* Flexible native window drag handle fills remaining titlebar space */}
        <View desktop={{ windowDrag: true }} class="flex-1 h-full" />
      </View>

      {/* Right: Search commands, Tasks, Settings gear, Help, Connection Dot, Caption Controls */}
      <WindowControls
        operationsNeedingAttention={() => waitingConflictTasks().length}
        onOpenHelp={() => openDialog({ kind: "quickGuide" })}
        onOpenSettings={() =>
          setActivePage(
            activePage() === "settings"
              ? activeRepository()
                ? "workspace"
                : "welcome"
              : "settings",
          )
        }
      />
    </View>
  );
}
