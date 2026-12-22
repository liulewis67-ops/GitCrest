// Chrome primitives: Tabs, ToastHost, ShortcutRecorder, and WindowControls.

import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { localeSignal, t, toggleLocale } from "../domain/i18n";
import {
  displayShortcut,
  type ShortcutAction,
} from "../domain/shortcuts";
import {
  activeTaskCount,
  cycleThemeMode,
  dismissNotice,
  notices,
  shortcutPreferences,
  themeMode,
  toggleCommandPalette,
  toggleTaskDrawer,
  updateShortcutBinding,
} from "../stores";
import { palette } from "../theme/tokens";
import { Badge, Button, IconButton } from "./Button";

export interface TabItem {
  id: string;
  label: string;
  meta?: string;
  closable?: boolean;
}

export interface TabsProps {
  items: () => readonly TabItem[];
  activeId: () => string;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
}

export function Tabs(props: TabsProps) {
  return (
    <View class="flex-row items-center gap-1">
      {() =>
        props.items().map((tab) => {
          const isActive = () => props.activeId() === tab.id;
          return (
            <View
              onPress={() => props.onSelect(tab.id)}
              class={(() => {
                const p = palette();
                return `flex-row items-center gap-1.5 px-2.5 py-1 rounded-md border cursor-pointer ${
                  isActive()
                    ? `${p.accentSoftBg} border-[#6db6d8]`
                    : `${p.surfaceSoft} ${p.border}`
                }`;
              })()}
            >
              <Text
                class={`text-xs font-medium ${isActive() ? palette().accentText : palette().text}`
                }
              >
                {tab.label}
              </Text>
              {tab.meta ? (
                <Text class={`text-[11px] ${palette().textMuted}`}>{tab.meta}</Text>
              ) : null}
              {tab.closable && props.onClose ? (
                <View
                  onPress={() => props.onClose?.(tab.id)}
                  class={`px-1 rounded cursor-pointer ${
                    palette().mode === "light" ? "hover:bg-[#dfe6ef]" : "hover:bg-[#2d3643]"
                  }`}
                >
                  <Text class={`text-[11px] ${palette().textMuted}`}>✕</Text>
                </View>
              ) : null}
            </View>
          );
        })
      }
    </View>
  );
}

export function ToastHost() {
  return (
    <>
      {() => {
        const list = notices();
        if (list.length === 0) return null;
        return (
          <View class="absolute bottom-3 right-3 z-50 flex-col gap-2 w-80">
            {list.map((notice) => (
              <View
                class={(() => {
                  const p = palette();
                  const borderTone =
                    notice.tone === "error"
                      ? "border-[#d98787]"
                      : notice.tone === "success"
                        ? "border-[#8fcba0]"
                        : notice.tone === "warning"
                          ? "border-[#d4b477]"
                          : p.borderStrong;
                  return `flex-row items-start justify-between gap-2 px-3 py-2 rounded-md border ${borderTone} ${p.surfaceRaised}`;
                })()}
              >
                <View class="flex-col gap-0.5 flex-1">
                  <Text class={`text-xs font-medium ${palette().text}`}>{notice.title}</Text>
                  {notice.detail ? (
                    <Text class={`text-[11px] ${palette().textMuted}`}>{notice.detail}</Text>
                  ) : null}
                </View>
                <View onPress={() => dismissNotice(notice.id)} class="px-1 rounded cursor-pointer hover:opacity-80">
                  <Text class={`text-xs ${palette().textMuted}`}>✕</Text>
                </View>
              </View>
            ))}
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
        class={`flex-row items-center justify-between px-2.5 py-1.5 rounded border ${palette().border} ${palette().surfaceSoft}`
        }
      >
        <Text class={`text-xs ${palette().text}`}>{props.label}</Text>
        {() =>
          editing() ? (
            <View class="flex-row items-center gap-1.5">
              <Input
                class={`w-32 px-2 py-0.5 rounded border ${palette().borderStrong} ${palette().canvas} text-xs ${palette().text}`
                }
                placeholder="Mod+Shift+K"
                value={draft()}
                onChange={({ value }: { value: string }) => draft.set(value)}
              />
              <Button label="OK" variant="primary" size="xs" onPress={saveEdit} />
              <Button label="✕" variant="ghost" size="xs" onPress={() => editing.set(false)} />
            </View>
          ) : (
            <Button
              label={() => displayShortcut(shortcutPreferences()[props.action])}
              variant="secondary"
              size="xs"
              onPress={beginEdit}
            />
          )
        }
      </View>
      {() =>
        error() ? (
          <Text class={`text-[11px] px-1 ${palette().dangerText}`}>{() => error()}</Text>
        ) : null
      }
    </View>
  );
}

export interface WindowControlsProps {
  onOpenSettings: () => void;
}

export function WindowControls(props: WindowControlsProps) {
  return (
    <View class="flex-row items-center gap-1.5">
      <Button
        label={() => t("palette.title")}
        shortcut={displayShortcut(shortcutPreferences().commandPalette)}
        variant="secondary"
        size="xs"
        onPress={() => toggleCommandPalette()}
      />
      <IconButton
        icon={() => (themeMode() === "dark" ? "◐" : "☀")}
        onPress={cycleThemeMode}
      />
      <IconButton
        icon={() => (localeSignal() === "zh" ? "中" : "EN")}
        onPress={toggleLocale}
      />
      <View class="flex-row items-center gap-1">
        <Button
          label={() => `${t("titlebar.tasks")} (${activeTaskCount()})`}
          variant="secondary"
          size="xs"
          onPress={() => toggleTaskDrawer()}
        />
        {() =>
          activeTaskCount() > 0 ? <Badge label={() => String(activeTaskCount())} tone="accent" /> : null
        }
      </View>
      <Button
        label={() => t("titlebar.settings")}
        variant="ghost"
        size="xs"
        onPress={props.onOpenSettings}
      />
    </View>
  );
}
