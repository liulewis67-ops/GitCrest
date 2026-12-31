// Chrome primitives: Document Tabs, ToastHost (NoticeRegion), ShortcutRecorder,
// WindowControls, WindowCaptionControls (frameless min/max/close), and root-level TitlebarOverlays.

import { createMotion, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { LOCALES, localeSignal, setLocale, t, uiText } from "../domain/i18n";
import { displayShortcut, type ShortcutAction } from "../domain/shortcuts";
import {
  activeTaskCount,
  catalogLoading,
  closeTitlebarMenus,
  dismissNotice,
  isMacPlatform,
  newRepoMenuOpen,
  notices,
  openDialog,
  openRepositories,
  quickSettingsOpen,
  shortcutPreferences,
  toggleCommandPalette,
  toggleQuickSettings,
  toggleTaskDrawer,
  updateShortcutBinding,
  windowBounds,
} from "../stores";
import {
  activeTheme,
  appearancePreferences,
  setAppearanceMode,
  themeLabel,
} from "../theme/appearanceStore";
import { palette } from "../theme/tokens";
import { Button, IconButton, Kbd, makeTooltip, SegmentedControl } from "./Button";
import { Icon, type IconName } from "./Icon";

export interface TabItem {
  id: string;
  label: string;
  meta?: string;
  tooltip?: string;
  icon?: IconName;
  dotColor?: string;
  closable?: boolean;
}

export interface TabsProps {
  items: () => readonly TabItem[];
  activeId: () => string;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  variant?: "document" | "pill";
}

export function Tabs(props: TabsProps) {
  const isDoc = (props.variant ?? "document") === "document";

  return (
    <View
      desktop={{ windowDrag: false }}
      class={isDoc ? "flex-row items-end h-full pt-[6px] gap-0.5" : "flex-row items-center gap-1"}
    >
      {() => {
        const items = props.items();
        const activeTabId = props.activeId();
        return items.map((tab, idx) => {
          const isActive = () => props.activeId() === tab.id;
          const prevActive = idx > 0 && items[idx - 1]?.id === activeTabId;
          const showLeadingSep = isDoc && idx > 0 && tab.id !== activeTabId && !prevActive;
          if (!isDoc) {
            return (
              <View
                tooltip={makeTooltip(tab.tooltip)}
                class={(() => {
                  const p = palette();
                  return `flex-row items-center gap-1 h-[28px] pl-2.5 pr-1.5 rounded-[5px] border ${
                    isActive()
                      ? `${p.accentSoftBg} ${p.accentBorder}`
                      : `${p.surfaceSoft} ${p.border} ${p.hoverSurface}`
                  }`;
                })()}
              >
                <View
                  onPress={() => props.onSelect(tab.id)}
                  class="flex-row items-center gap-1.5 h-full cursor-pointer"
                >
                  <Text
                    class={`text-[12px] font-medium ${
                      isActive() ? palette().accentStrongText : palette().textSecondary
                    }`}
                  >
                    {tab.label}
                  </Text>
                  {tab.meta ? (
                    <Text class={`text-[12px] ${palette().textMuted}`}>{tab.meta}</Text>
                  ) : null}
                </View>
                {tab.closable && props.onClose ? (
                  <View
                    onPress={() => props.onClose?.(tab.id)}
                    class={`w-[18px] h-[18px] items-center justify-center rounded cursor-pointer ${palette().hoverSurface}`}
                  >
                    <Icon name="close" size={11} tone="muted" />
                  </View>
                ) : null}
              </View>
            );
          }

          return (
            <View class="flex-row items-end h-full">
              {showLeadingSep ? (
                <View class={`w-[1px] h-[14px] self-center mr-0.5 ${palette().border} border-l opacity-60`} />
              ) : null}
              <View
                tooltip={makeTooltip(tab.tooltip)}
                class={(() => {
                  const p = palette();
                  const active = isActive();
                  return `relative flex-row items-center gap-1.5 h-full min-w-[112px] max-w-[210px] pl-3 pr-1.5 rounded-t-[7px] border-t border-l border-r ${
                    active
                      ? `${p.surface} ${p.border} -mb-[1px] pb-[1px]`
                      : `border-transparent ${p.hoverSoft}`
                  }`;
                })()}
              >
                <View
                  onPress={() => props.onSelect(tab.id)}
                  class="flex-row items-center gap-1.5 flex-1 min-w-0 h-full cursor-pointer"
                >
                  {tab.dotColor ? (
                    <View
                      style={{ backgroundColor: tab.dotColor }}
                      class="w-[7px] h-[7px] rounded-full shrink-0"
                    />
                  ) : tab.icon ? (
                    <Icon
                      name={tab.icon}
                      size={14}
                      tone={() => (isActive() ? "accentStrong" : "muted")}
                    />
                  ) : null}

                  <Text
                    class={`text-[13px] truncate flex-1 min-w-0 ${
                      isActive() ? `font-semibold ${palette().text}` : `font-medium ${palette().textMuted}`
                    }`}
                  >
                    {tab.label}
                  </Text>

                  {tab.meta ? (
                    <Text class={`text-[12px] shrink-0 ${palette().textMuted}`}>{tab.meta}</Text>
                  ) : null}
                </View>

                {tab.closable && props.onClose ? (
                  <View
                    tooltip={makeTooltip(() => uiText("关闭标签页", "Close tab"))}
                    onPress={() => props.onClose?.(tab.id)}
                    class={`w-[20px] h-[20px] shrink-0 items-center justify-center rounded-[5px] cursor-pointer ${
                      isActive() ? "opacity-80 hover:opacity-100" : "opacity-40 hover:opacity-100"
                    } ${palette().hoverSurface}`}
                  >
                    <Icon name="close" size={11} tone="muted" />
                  </View>
                ) : null}
              </View>
            </View>
          );
        });
      }}
    </View>
  );
}

/** Windows-style self-drawn frameless caption buttons (Minimize / Maximize / Close) flush to the right edge.
 *  Uses NSH `desktop={{ windowControl }}` so GPUI marks `WindowControlArea::Min/Max/Close`
 *  (supporting Windows 11 Snap Layouts on Maximize hover and native window actions).
 */
export function WindowCaptionControls() {
  if (isMacPlatform()) return null;
  const closeHovered = signal(false);
  return (
    <View desktop={{ windowDrag: false }} class="flex-row items-stretch h-full ml-1">
      <View
        desktop={{ windowControl: "minimize" }}
        class={`w-[46px] h-full items-center justify-center cursor-default ${palette().captionHover}`}
      >
        <Icon name="winMin" size={11} tone="secondary" />
      </View>
      <View
        desktop={{ windowControl: "maximize" }}
        class={`w-[46px] h-full items-center justify-center cursor-default ${palette().captionHover}`}
      >
        <Icon name="winMax" size={11} tone="secondary" />
      </View>
      <View
        desktop={{ windowControl: "close" }}
        onMouseEnter={() => closeHovered.set(true)}
        onMouseLeave={() => closeHovered.set(false)}
        class="w-[46px] h-full items-center justify-center cursor-default hover:bg-[#c42b1c]"
      >
        <Icon
          name="winClose"
          size={11}
          color={() => (closeHovered() ? "#ffffff" : palette().hex.textSecondary)}
        />
      </View>
    </View>
  );
}

/** Keyed native rows keep unrelated notices mounted as a task changes state. */
export function ToastHost() {
  return (
    <View class="absolute bottom-4 left-0 right-0 z-50 items-center pointer-events-none px-4">
      <View class="flex-col gap-2 w-[480px] max-w-full pointer-events-none">
        <Each of={notices()} key={(item) => item.id}>
          {(item) => {
            const motion = createMotion({ enter: "fadeIn", duration: 90 });
            return (
              <View style={motion.style} class="pointer-events-none">
                {() => {
                  const notice = item();
                  const iconName: IconName =
                    notice.tone === "success"
                      ? "circleCheck"
                      : notice.tone === "error"
                        ? "error"
                        : notice.tone === "warning"
                          ? "warning"
                          : "circle";
                  const iconTone =
                    notice.tone === "success"
                      ? "success"
                      : notice.tone === "error"
                        ? "danger"
                        : notice.tone === "warning"
                          ? "warning"
                          : "accent";
                  const iconChipBg =
                    notice.tone === "success"
                      ? palette().successBg
                      : notice.tone === "error"
                        ? palette().dangerBg
                        : notice.tone === "warning"
                          ? palette().warningBg
                          : palette().accentSoftBg;
                  return (
                    <View
                      class={`pointer-events-auto flex-row items-center justify-between gap-2.5 px-3 py-2.5 ${palette().radiusDialog} border ${palette().border} ${palette().surfaceRaised} ${palette().shadowOverlay}`}
                    >
                      <View class={`w-[24px] h-[24px] rounded-full items-center justify-center shrink-0 ${iconChipBg}`}>
                        <Icon name={iconName} size={14} tone={iconTone} />
                      </View>
                      <View class="flex-col gap-0.5 flex-1 min-w-0">
                        <Text class={`text-[13px] font-medium ${palette().text}`}>
                          {notice.title}
                        </Text>
                        {notice.detail ? (
                          <Text numberOfLines={3} class={`text-[12px] ${palette().textSecondary}`}>
                            {notice.detail}
                          </Text>
                        ) : null}
                      </View>
                      <View
                        onPress={() => dismissNotice(notice.id)}
                        class={`pointer-events-auto shrink-0 w-[26px] h-[26px] items-center justify-center ${palette().radiusControl} cursor-pointer ${palette().hoverSoft}`}
                      >
                        <Icon name="close" size={13} tone="muted" />
                      </View>
                    </View>
                  );
                }}
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export interface ShortcutRecorderProps {
  action: ShortcutAction;
  label: string;
}

export function ShortcutRecorder(props: ShortcutRecorderProps) {
  const editing = signal(false);
  const draft = signal("");
  const error = signal("");

  function beginEdit() {
    draft.set(shortcutPreferences()[props.action]);
    error.set("");
    editing.set(true);
  }

  function saveEdit() {
    const conflict = updateShortcutBinding(props.action, draft().trim());
    if (conflict) {
      error.set(conflict);
      return;
    }
    error.set("");
    editing.set(false);
  }

  return (
    <View class="flex-col gap-1">
      <View
        class={`flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[5px] min-w-0 ${palette().hoverSoft}`}
      >
        <Text class={`text-[13px] flex-1 min-w-0 truncate ${palette().text}`}>{props.label}</Text>
        {() =>
          editing() ? (
            <View class="flex-row items-center gap-1.5 shrink-0">
              <Input
                autoFocus={true}
                class={`w-36 h-[26px] px-2 font-mono ${palette().inputClass}`}
                placeholder="Mod+Shift+K"
                value={draft()}
                onChange={({ value }: { value: string }) => draft.set(value)}
                onSubmit={saveEdit}
              />
              <Button
                label={() => uiText("保存", "Save")}
                variant="primary"
                size="xs"
                onPress={saveEdit}
              />
              <IconButton svgIcon="close" size="xs" onPress={() => editing.set(false)} />
            </View>
          ) : (
            <View
              onPress={beginEdit}
              tooltip={makeTooltip(() => uiText("点击修改快捷键", "Click to edit shortcut"))}
              class={`shrink-0 px-2 py-1 rounded-[5px] border cursor-pointer ${palette().borderStrong} ${palette().canvas} ${palette().hoverSurface}`}
            >
              <Text class={`text-[12px] leading-tight font-mono ${palette().textSecondary}`}>
                {() => displayShortcut(shortcutPreferences()[props.action])}
              </Text>
            </View>
          )
        }
      </View>
      {() =>
        error() ? (
          <Text class={`text-[12px] px-1 ${palette().dangerText}`}>{() => error()}</Text>
        ) : null
      }
    </View>
  );
}

export interface WindowControlsProps {
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  operationsNeedingAttention?: () => number;
}

/** Right-side titlebar action cluster: Search commands, Tasks, Settings gear, Help, Connection dot, and Caption buttons. */
export function WindowControls(props: WindowControlsProps) {
  return (
    <View desktop={{ windowDrag: false }} class="shrink-0 flex-row items-center h-full gap-1">
      {/* Search commands pill — soft borderless trigger with quiet inline shortcut */}
      <View
        onPress={() => {
          closeTitlebarMenus();
          toggleCommandPalette();
        }}
        class={`shrink-0 flex-row items-center gap-2 h-[26px] px-3 rounded-full cursor-pointer ${palette().surfaceSoft} ${palette().hoverSurface}`}
      >
        <Icon name="search" size={13} tone="muted" />
        <Text class={`text-[12px] whitespace-nowrap ${palette().textSecondary}`}>
          {() => t("titlebar.searchCommands")}
        </Text>
        <Text class={`text-[12px] font-mono whitespace-nowrap opacity-75 ${palette().textMuted}`}>
          {() => displayShortcut(shortcutPreferences().commandPalette)}
        </Text>
      </View>

      {/* Tasks button */}
      <View
        onPress={() => {
          closeTitlebarMenus();
          toggleTaskDrawer();
        }}
        class={`shrink-0 flex-row items-center gap-1.5 h-[28px] px-2.5 rounded-[5px] cursor-pointer ${palette().hoverSurface}`}
      >
        <Icon
          name="tasks"
          size={15}
          tone={() => (activeTaskCount() > 0 ? "accentStrong" : "secondary")}
        />
        <Text class={`text-[13px] whitespace-nowrap ${palette().textSecondary}`}>
          {() => t("titlebar.tasks")}
        </Text>
        {() =>
          activeTaskCount() > 0 ? (
            <View class={`shrink-0 px-1.5 py-0.5 rounded-full ${palette().accentSoftBg}`}>
              <Text class={`text-[12px] font-semibold leading-tight ${palette().accentStrongText}`}>
                {() => String(activeTaskCount())}
              </Text>
            </View>
          ) : null
        }
        {() =>
          (props.operationsNeedingAttention?.() ?? 0) > 0 ? (
            <View
              style={{ backgroundColor: palette().hex.amber }}
              class="w-[7px] h-[7px] rounded-full shrink-0"
            />
          ) : null
        }
      </View>

      {/* Settings Gear (opens root-level QuickSettings popover) */}
      <IconButton
        svgIcon="settings"
        iconSize={15}
        size="sm"
        tooltip={() => t("titlebar.settings")}
        active={() => quickSettingsOpen()}
        onPress={() => toggleQuickSettings()}
      />

      {/* Help button (harmonized icon + label cadence with Tasks) */}
      <View
        tooltip={makeTooltip(() => t("guide.title"))}
        onPress={() => {
          closeTitlebarMenus();
          props.onOpenHelp();
        }}
        class={`shrink-0 flex-row items-center gap-1.5 h-[28px] px-2 ${palette().radiusControl} cursor-pointer ${palette().hoverSurface}`}
      >
        <Icon name="help" size={14} tone="secondary" />
        <Text class={`text-[13px] whitespace-nowrap ${palette().textSecondary}`}>
          {() => t("guide.help")}
        </Text>
      </View>

      {/* Quiet local engine readiness dot */}
      <View
        tooltip={makeTooltip(() => uiText("本地 Git 引擎已就绪", "Local Git engine ready"))}
        class="px-1.5 items-center justify-center"
      >
        <View
          class={`w-[12px] h-[12px] rounded-full items-center justify-center ${palette().successBg}`}
        >
          <View
            style={{ backgroundColor: palette().hex.green }}
            class="w-[6px] h-[6px] rounded-full opacity-80"
          />
        </View>
      </View>

      {/* Frameless Window Caption Controls (Minimize / Maximize / Close) */}
      <WindowCaptionControls />
    </View>
  );
}

export interface TitlebarOverlaysProps {
  onOpenLocalFolder: () => void;
  onInitLocalFolder: () => void;
  onOpenSettings: () => void;
}

/** Root-level z-50 portal overlays for Titlebar menus (`QuickSettingsMenu` and `NewRepositoryTabMenu`).
 *  Rendered at the top of `MainWindowApp` so menus NEVER get clipped or buried behind sibling toolbars.
 */
export function TitlebarOverlays(props: TitlebarOverlaysProps) {
  return (
    <>
      {() => {
        const showQuick = quickSettingsOpen();
        const showNewRepo = newRepoMenuOpen();
        if (!showQuick && !showNewRepo) return null;

        return (
          <View class="absolute inset-0 z-50">
            {/* Click-outside backdrop sibling (never intercepts clicks inside the popover cards) */}
            <View onPress={closeTitlebarMenus} class="absolute inset-0" />

            {/* Quick Settings Popover (anchored under Settings gear, platform & viewport aware) */}
            {showQuick ? (
              <View
                style={{
                  right: Math.min(
                    isMacPlatform() ? 12 : 150,
                    Math.max(12, windowBounds().width - 308),
                  ),
                }}
                class={`absolute top-[44px] w-[296px] ${palette().radiusDialog} border ${palette().borderStrong} ${palette().surfaceRaised} ${palette().shadowOverlay} p-3 flex-col gap-3`}
              >
                {/* Theme Switcher (System / Dark / Light + active theme indicator) */}
                <View class="flex-col gap-1.5">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class={`text-[12px] font-semibold ${palette().textMuted}`}>
                      {() => t("titlebar.theme")}
                    </Text>
                    <Text class={`text-[12px] truncate ${palette().accentStrongText}`}>
                      {() => themeLabel(activeTheme())}
                    </Text>
                  </View>
                  <SegmentedControl
                    fullWidth={true}
                    surface="canvas"
                    options={[
                      { value: "system", label: () => t("theme.system") },
                      { value: "dark", label: () => t("theme.dark"), icon: "moon" },
                      { value: "light", label: () => t("theme.light"), icon: "sun" },
                    ]}
                    value={() => appearancePreferences().mode}
                    onChange={(mode) => setAppearanceMode(mode)}
                  />
                </View>

                {/* Language Switcher */}
                <View class="flex-col gap-1.5">
                  <Text class={`text-[12px] font-semibold ${palette().textMuted}`}>
                    {() => t("language.label")}
                  </Text>
                  <SegmentedControl
                    fullWidth={true}
                    surface="canvas"
                    options={LOCALES.map((code) => ({
                      value: code,
                      label: () => t(code === "zh" ? "language.zh" : "language.en"),
                    }))}
                    value={() => localeSignal()}
                    onChange={(code) => setLocale(code)}
                  />
                </View>

                {/* All Settings Link */}
                <View class={`border-t ${palette().border} pt-2`}>
                  <View
                    onPress={() => {
                      closeTitlebarMenus();
                      props.onOpenSettings();
                    }}
                    class={`flex-row items-center justify-between px-2 py-2 cursor-pointer rounded-[5px] ${palette().hoverAccentSoft}`}
                  >
                    <Text class={`text-[13px] font-medium ${palette().text}`}>
                      {() => t("titlebar.allSettings")}
                    </Text>
                    <Kbd label={() => displayShortcut(shortcutPreferences().settings)} />
                  </View>
                </View>
              </View>
            ) : null}

            {/* "+" New Repository Tab Popover */}
            {showNewRepo ? (
              <View
                style={{
                  left: Math.min(
                    Math.max(12, (isMacPlatform() ? 176 : 116) + openRepositories().length * 144),
                    Math.max(12, windowBounds().width - 312),
                  ),
                }}
                class={`absolute top-[44px] w-[296px] ${palette().radiusDialog} border ${palette().borderStrong} ${palette().surfaceRaised} ${palette().shadowOverlay} p-1 flex-col gap-0.5`}
              >
                <View
                  onPress={() => {
                    if (catalogLoading()) return;
                    closeTitlebarMenus();
                    props.onOpenLocalFolder();
                  }}
                  class={`flex-row items-center justify-between gap-3 px-2.5 py-2 rounded-[5px] cursor-pointer ${palette().hoverAccentSoft}`}
                >
                  <View class="flex-col gap-0.5 flex-1 min-w-0">
                    <Text class={`text-[13px] font-semibold ${palette().text}`}>
                      {() => t("welcome.openLocal")}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() => t("welcome.openLocalHint")}
                    </Text>
                  </View>
                  <Kbd label={() => displayShortcut(shortcutPreferences().openRepository)} />
                </View>

                <View
                  onPress={() => {
                    closeTitlebarMenus();
                    openDialog({ kind: "clone" });
                  }}
                  class={`flex-row items-center justify-between gap-3 px-2.5 py-2 rounded-[5px] cursor-pointer ${palette().hoverAccentSoft}`}
                >
                  <View class="flex-col gap-0.5 flex-1 min-w-0">
                    <Text class={`text-[13px] font-semibold ${palette().text}`}>
                      {() => t("welcome.cloneAction")}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() => t("welcome.cloneHint")}
                    </Text>
                  </View>
                  <Kbd label={() => displayShortcut(shortcutPreferences().cloneRepository)} />
                </View>

                <View
                  onPress={() => {
                    closeTitlebarMenus();
                    props.onInitLocalFolder();
                  }}
                  class={`flex-row items-center justify-between gap-3 px-2.5 py-2 rounded-[5px] cursor-pointer ${palette().hoverAccentSoft}`}
                >
                  <View class="flex-col gap-0.5 flex-1 min-w-0">
                    <Text class={`text-[13px] font-semibold ${palette().text}`}>
                      {() => t("welcome.init")}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() => t("welcome.initHint")}
                    </Text>
                  </View>
                  <Kbd label={() => displayShortcut(shortcutPreferences().initializeRepository)} />
                </View>

                <View class={`my-1 border-b ${palette().border}`} />

                <View
                  onPress={() => {
                    closeTitlebarMenus();
                    openDialog({ kind: "openRepo" });
                  }}
                  class={`flex-row items-center gap-2 px-2.5 py-1.5 rounded-[5px] cursor-pointer ${palette().hoverAccentSoft}`}
                >
                  <Icon name="folder" size={14} tone="muted" />
                  <Text class={`text-[12px] ${palette().textSecondary}`}>
                    {() => uiText("按路径打开仓库…", "Open repository by path…")}
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        );
      }}
    </>
  );
}
