// Chrome primitives: Document Tabs, ToastHost (NoticeRegion), ShortcutRecorder,
// WindowControls, WindowCaptionControls (frameless min/max/close), and root-level TitlebarOverlays.

import { signal, Text, View } from "nsh";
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
import { Button, IconButton, Kbd, makeTooltip } from "./Button";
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
      {() =>
        props.items().map((tab) => {
          const isActive = () => props.activeId() === tab.id;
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
            <View
              tooltip={makeTooltip(tab.tooltip)}
              class={(() => {
                const p = palette();
                const active = isActive();
                return `relative flex-row items-center gap-1 h-full min-w-[112px] max-w-[210px] pl-3 pr-1.5 rounded-t-[8px] border-t border-l border-r ${
                  active
                    ? `${p.surface} ${p.border} -mb-[1px] pb-[1px]`
                    : `border-transparent ${p.hoverSoft}`
                }`;
              })()}
            >
              {isActive() ? (
                <View
                  class={`absolute top-0 left-2.5 right-2.5 h-[2px] rounded-b-[2px] ${palette().accentBg}`}
                />
              ) : null}

              <View
                onPress={() => props.onSelect(tab.id)}
                class="flex-row items-center gap-1.5 flex-1 min-w-0 h-full cursor-pointer"
              >
                {tab.dotColor ? (
                  <View
                    style={{ backgroundColor: tab.dotColor }}
                    class="w-[7px] h-[7px] rounded-full"
                  />
                ) : tab.icon ? (
                  <Icon
                    name={tab.icon}
                    size={14}
                    tone={() => (isActive() ? "accentStrong" : "muted")}
                  />
                ) : null}

                <Text
                  class={`text-[13px] truncate flex-1 ${
                    isActive() ? `font-semibold ${palette().text}` : `font-medium ${palette().textMuted}`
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
                  tooltip={makeTooltip(() => uiText("关闭标签页", "Close tab"))}
                  onPress={() => props.onClose?.(tab.id)}
                  class={`w-[20px] h-[20px] items-center justify-center rounded-[5px] cursor-pointer ${palette().hoverSurface}`}
                >
                  <Icon name="close" size={11} tone="muted" />
                </View>
              ) : null}
            </View>
          );
        })
      }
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

/** Bottom-center floating toast notices matching v0.1.13 `.noticeRegion`.
 *  Auto-dismisses via timer in `dialogStore` AND dismisses immediately when clicking `×`.
 */
export function ToastHost() {
  return (
    <>
      {() => {
        const list = notices();
        if (list.length === 0) return null;
        return (
          <View class="absolute bottom-4 left-0 right-0 z-50 items-center pointer-events-none px-4">
            <View class="flex-col gap-2 w-[480px] max-w-full pointer-events-none">
              {list.map((notice) => {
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
                return (
                  <View
                    class={`pointer-events-auto flex-row items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-[6px] border ${palette().borderStrong} ${palette().surfaceRaised} shadow-xl`}
                  >
                    <Icon name={iconName} size={15} tone={iconTone} />
                    <View class="flex-col gap-0.5 flex-1 min-w-0">
                      <Text class={`text-[13px] font-medium ${palette().text}`}>
                        {notice.title}
                      </Text>
                      {notice.detail ? (
                        <Text class={`text-[12px] ${palette().textSecondary}`}>
                          {notice.detail}
                        </Text>
                      ) : null}
                    </View>
                    <View
                      onPress={() => dismissNotice(notice.id)}
                      class={`pointer-events-auto w-[26px] h-[26px] items-center justify-center rounded-[5px] cursor-pointer ${palette().hoverSoft}`}
                    >
                      <Icon name="close" size={13} tone="muted" />
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        );
      }}
    </>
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
        class={`flex-row items-center justify-between px-2.5 py-1.5 rounded-[5px] ${palette().hoverSoft}`}
      >
        <Text class={`text-[13px] ${palette().text}`}>{props.label}</Text>
        {() =>
          editing() ? (
            <View class="flex-row items-center gap-1.5">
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
              class={`px-2 py-1 rounded-[5px] border cursor-pointer ${palette().borderStrong} ${palette().canvas} ${palette().hoverSurface}`}
            >
              <Text class={`text-[12px] leading-none font-mono ${palette().textSecondary}`}>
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
    <View desktop={{ windowDrag: false }} class="flex-row items-center h-full gap-1">
      {/* Search commands pill — soft borderless trigger with quiet inline shortcut */}
      <View
        onPress={() => {
          closeTitlebarMenus();
          toggleCommandPalette();
        }}
        class={`flex-row items-center gap-2 h-[26px] px-3 rounded-full cursor-pointer ${palette().surfaceSoft} ${palette().hoverSurface}`}
      >
        <Icon name="search" size={13} tone="muted" />
        <Text class={`text-[12px] ${palette().textSecondary}`}>
          {() => t("titlebar.searchCommands")}
        </Text>
        <Text class={`text-[12px] font-mono opacity-75 ${palette().textMuted}`}>
          {() => displayShortcut(shortcutPreferences().commandPalette)}
        </Text>
      </View>

      {/* Tasks button */}
      <View
        onPress={() => {
          closeTitlebarMenus();
          toggleTaskDrawer();
        }}
        class={`flex-row items-center gap-1.5 h-[28px] px-2.5 rounded-[5px] cursor-pointer ${palette().hoverSurface}`}
      >
        <Icon
          name="tasks"
          size={15}
          tone={() => (activeTaskCount() > 0 ? "accentStrong" : "secondary")}
        />
        <Text class={`text-[13px] ${palette().textSecondary}`}>
          {() => t("titlebar.tasks")}
        </Text>
        {() =>
          activeTaskCount() > 0 ? (
            <View class={`px-1.5 py-0.5 rounded-full ${palette().accentSoftBg}`}>
              <Text class={`text-[12px] font-semibold leading-none ${palette().accentStrongText}`}>
                {() => String(activeTaskCount())}
              </Text>
            </View>
          ) : null
        }
        {() =>
          (props.operationsNeedingAttention?.() ?? 0) > 0 ? (
            <View
              style={{ backgroundColor: palette().hex.amber }}
              class="w-[7px] h-[7px] rounded-full"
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

      {/* Help button */}
      <View
        tooltip={makeTooltip(() => t("guide.title"))}
        onPress={() => {
          closeTitlebarMenus();
          props.onOpenHelp();
        }}
        class={`flex-row items-center h-[28px] px-2 rounded-[5px] cursor-pointer ${palette().hoverSurface}`}
      >
        <Text class={`text-[13px] ${palette().textSecondary}`}>
          {() => t("guide.help")}
        </Text>
      </View>

      {/* Quiet green connection dot */}
      <View
        tooltip={makeTooltip(() => uiText("本地 Git 引擎已就绪", "Local Git engine ready"))}
        class="px-1.5 items-center justify-center"
      >
        <View
          style={{ backgroundColor: palette().hex.green }}
          class="w-[7px] h-[7px] rounded-full"
        />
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
                  <View
                    class={`flex-row items-center gap-1 p-0.5 rounded-[7px] border ${palette().border} ${palette().canvas}`}
                  >
                    {(
                      [
                        { id: "system", labelKey: "theme.system", icon: null },
                        { id: "dark", labelKey: "theme.dark", icon: "moon" as const },
                        { id: "light", labelKey: "theme.light", icon: "sun" as const },
                      ] as const
                    ).map((opt) => {
                      const active = () => appearancePreferences().mode === opt.id;
                      return (
                        <View
                          onPress={() => setAppearanceMode(opt.id)}
                          class={`flex-1 flex-row items-center justify-center gap-1 h-[28px] rounded-[5px] cursor-pointer ${
                            active()
                              ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                              : palette().hoverSoft
                          }`}
                        >
                          {opt.icon ? (
                            <Icon
                              name={opt.icon}
                              size={12}
                              tone={() => (active() ? "accentStrong" : "muted")}
                            />
                          ) : null}
                          <Text
                            class={`text-[12px] ${
                              active()
                                ? `font-semibold ${palette().text}`
                                : palette().textMuted
                            }`}
                          >
                            {() => t(opt.labelKey)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>

                {/* Language Switcher */}
                <View class="flex-col gap-1.5">
                  <Text class={`text-[12px] font-semibold ${palette().textMuted}`}>
                    {() => t("language.label")}
                  </Text>
                  <View
                    class={`flex-row items-center gap-1 p-0.5 rounded-[7px] border ${palette().border} ${palette().canvas}`}
                  >
                    {LOCALES.map((code) => (
                      <View
                        onPress={() => setLocale(code)}
                        class={`flex-1 items-center justify-center h-[28px] rounded-[5px] cursor-pointer ${
                          localeSignal() === code
                            ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                            : palette().hoverSoft
                        }`}
                      >
                        <Text
                          class={`text-[13px] ${
                            localeSignal() === code
                              ? `font-semibold ${palette().text}`
                              : palette().textMuted
                          }`}
                        >
                          {() => t(code === "zh" ? "language.zh" : "language.en")}
                        </Text>
                      </View>
                    ))}
                  </View>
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
