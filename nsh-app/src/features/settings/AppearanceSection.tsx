// Appearance Settings Section aligned 1:1 with GitCrest Electron v0.1.13
// (`AppearanceSettings.tsx` + `StyleSettings.tsx` + `ThemeEditor.tsx`):
// Fine-grained NSH reactivity keeps font <Input> fields focused while updating live previews.

import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GitCrest } from "../../api/native";
import { Button, Icon } from "../../components";
import { formatCoreError, t, uiText, type MessageKey } from "../../domain/i18n";
import { adjustZoom, pushNotice, resetZoom, zoomFactor } from "../../stores";
import {
  APPEARANCE_MODES,
  MOTION_PREFERENCES,
  activeTheme,
  allThemes,
  appearancePreferences,
  deleteCustomTheme,
  effectiveStyle,
  effectiveTypography,
  previewTheme,
  resetAppearance,
  selectTheme,
  setAppearanceMode,
  setMotionPreference,
  themeLabel,
  updateStyle,
  updateTypography,
  type AppearanceMode,
} from "../../theme/appearanceStore";
import {
  CODE_FONT_SIZES,
  RADIUS_SCALE,
  STYLE_FIELDS,
  STYLE_OPTIONS,
  TOKEN_GROUPS,
  UI_FONT_SIZES,
  newCustomThemeId,
  serializeThemeFile,
  themeFileName,
  uniqueThemeName,
  type CustomTheme,
  type StyleField,
  type ThemeDefinition,
} from "../../theme/themes";
import { palette } from "../../theme/tokens";
import { ThemeEditorView } from "./ThemeEditorView";

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

function modeLabelKey(mode: AppearanceMode): MessageKey {
  if (mode === "system") return "theme.system";
  if (mode === "light") return "theme.light";
  return "theme.dark";
}

function styleOptionKey(field: StyleField, value: string): MessageKey {
  return `appearance.style.${field}.${value}` as MessageKey;
}

export function AppearanceSection() {
  const editing = signal<{ theme: CustomTheme; isNew: boolean } | null>(null);
  const confirmDeleteId = signal<string | null>(null);

  function startNewTheme() {
    const source = activeTheme();
    const taken = allThemes().map((item) => themeLabel(item));
    const draft: CustomTheme = {
      id: newCustomThemeId(),
      name: uniqueThemeName(t("appearance.newThemeName"), taken),
      base: source.base,
      seeds: { ...source.seeds },
      overrides: { ...source.overrides },
      ...(source.typography ? { typography: { ...source.typography } } : {}),
      ...(source.style ? { style: { ...source.style } } : {}),
    };
    confirmDeleteId.set(null);
    editing.set({ theme: draft, isNew: true });
  }

  function startDuplicateTheme(source: ThemeDefinition) {
    const taken = allThemes().map((item) => themeLabel(item));
    const baseName = t("appearance.copyName", { name: themeLabel(source) });
    const draft: CustomTheme = {
      id: newCustomThemeId(),
      name: uniqueThemeName(baseName, taken),
      base: source.base,
      seeds: { ...source.seeds },
      overrides: { ...source.overrides },
      ...(source.typography ? { typography: { ...source.typography } } : {}),
      ...(source.style ? { style: { ...source.style } } : {}),
    };
    confirmDeleteId.set(null);
    editing.set({ theme: draft, isNew: true });
  }

  function startEditTheme(source: ThemeDefinition) {
    if (source.builtIn) {
      startDuplicateTheme(source);
      return;
    }
    confirmDeleteId.set(null);
    editing.set({
      theme: {
        id: source.id,
        name: source.name,
        base: source.base,
        seeds: { ...source.seeds },
        overrides: { ...source.overrides },
        ...(source.typography ? { typography: { ...source.typography } } : {}),
        ...(source.style ? { style: { ...source.style } } : {}),
      },
      isNew: false,
    });
  }

  async function handleExportTheme(source: ThemeDefinition) {
    try {
      const savedPath = await GitCrest.saveTextFile(
        themeFileName(source),
        serializeThemeFile(source),
      );
      if (savedPath) {
        pushNotice(
          "success",
          uiText(`已导出主题“${themeLabel(source)}”`, `Exported “${themeLabel(source)}”`),
          savedPath,
        );
      }
    } catch (err) {
      pushNotice(
        "error",
        uiText("导出主题失败", "Failed to export theme"),
        formatCoreError(err),
      );
    }
  }

  const previewRadius = () => Math.round(6 * RADIUS_SCALE[effectiveStyle().radius]);
  const previewRowH = () => {
    const d = effectiveStyle().density;
    return d === "compact" ? 24 : d === "comfortable" ? 34 : 28;
  };

  return (
    <View class="flex-col gap-4">
      {() => {
        const editState = editing();
        if (editState) {
          const taken = allThemes()
            .filter((item) => item.id !== editState.theme.id)
            .map((item) => themeLabel(item));
          return (
            <ThemeEditorView
              initial={editState.theme}
              isNew={editState.isNew}
              takenNames={taken}
              onDone={(savedName) => {
                previewTheme(undefined);
                editing.set(null);
                if (savedName) {
                  pushNotice("success", t("appearance.saved", { name: savedName }));
                }
              }}
            />
          );
        }

        return (
          <View class="flex-col gap-4">
            <Text class={`text-[16px] font-semibold ${palette().text}`}>
              {() => t("settings.section.appearance")}
            </Text>

            {/* 1. Color Mode Card */}
            <View
              class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}
            >
              <View class="flex-col gap-0.5 flex-1">
                <Text class={`text-[13px] font-semibold ${palette().text}`}>
                  {() => t("appearance.mode")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => t("appearance.modeHelp")}
                </Text>
              </View>
              <View
                class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
              >
                {APPEARANCE_MODES.map((mode) => (
                  <View
                    onPress={() => setAppearanceMode(mode)}
                    class={`px-3 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                      appearancePreferences().mode === mode
                        ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                        : palette().hoverSoft
                    }`}
                  >
                    <Text
                      class={`text-[12px] ${
                        appearancePreferences().mode === mode
                          ? `font-semibold ${palette().text}`
                          : palette().textMuted
                      }`}
                    >
                      {() => t(modeLabelKey(mode))}
                    </Text>
                  </View>
                ))}
              </View>
            </View>

            {/* 2. Themes Gallery Card (10 built-in + custom themes) */}
            <View
              class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
            >
              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-col gap-0.5 flex-1">
                  <Text class={`text-[13px] font-semibold ${palette().text}`}>
                    {() => t("appearance.themes")}
                  </Text>
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() => t("appearance.themesHelp")}
                  </Text>
                </View>
                <Button
                  label={() => `+ ${t("appearance.newTheme")}`}
                  size="sm"
                  variant="secondary"
                  onPress={startNewTheme}
                />
              </View>

              <View class="flex-col gap-3">
                {() => {
                  const p = palette();
                  const prefs = appearancePreferences();
                  const current = activeTheme();
                  const themes = allThemes();
                  return chunk(themes, 3).map((row) => (
                    <View class="flex-row gap-3">
                      {row.map((theme) => {
                        const c = theme.palette;
                        const isShowing = current.id === theme.id;
                        const isLightSlot = prefs.lightThemeId === theme.id;
                        const isDarkSlot = prefs.darkThemeId === theme.id;
                        const isAssigned = isLightSlot || isDarkSlot;
                        const isDeleting = confirmDeleteId() === theme.id;
                        const name = themeLabel(theme);

                        const slotLabel = isLightSlot
                          ? isShowing
                            ? `${t("appearance.usedLight")} · ${t("appearance.showingNow")}`
                            : t("appearance.usedLight")
                          : isDarkSlot
                            ? isShowing
                              ? `${t("appearance.usedDark")} · ${t("appearance.showingNow")}`
                              : t("appearance.usedDark")
                            : t(
                                theme.base === "light"
                                  ? "appearance.baseLight"
                                  : "appearance.baseDark",
                              );

                        return (
                          <View
                            class={`flex-1 p-2.5 rounded-[8px] border flex-col gap-2 ${
                              isShowing
                                ? `${p.accentBorder} ${p.accentSoftBg}`
                                : isAssigned
                                  ? `${p.borderStrong} ${p.surfaceSoft}`
                                  : `${p.border} ${p.surfaceSoft}`
                            }`}
                          >
                            {/* Clickable Preview + Title Area */}
                            <View
                              onPress={() => {
                                confirmDeleteId.set(null);
                                selectTheme(theme);
                              }}
                              class="flex-col gap-2 cursor-pointer"
                            >
                              {/* Miniature Workbench Swatch */}
                              <View
                                style={{ backgroundColor: c.canvas, borderColor: c.line }}
                                class="h-[78px] p-2 rounded-[5px] border flex-row gap-1.5"
                              >
                                <View
                                  style={{ backgroundColor: c.surface, borderColor: c.line }}
                                  class="w-[32%] h-full rounded-[3px] border p-1.5 flex-col gap-1"
                                >
                                  <View
                                    style={{ backgroundColor: c.textMuted }}
                                    class="h-[3px] w-[78%] rounded-[2px]"
                                  />
                                  <View
                                    style={{ backgroundColor: c.accent }}
                                    class="h-[3px] w-[60%] rounded-[2px]"
                                  />
                                  <View
                                    style={{ backgroundColor: c.textMuted }}
                                    class="h-[3px] w-[66%] rounded-[2px] opacity-50"
                                  />
                                </View>
                                <View
                                  style={{ backgroundColor: c.surfaceRaised, borderColor: c.line }}
                                  class="relative flex-1 h-full rounded-[3px] border p-1.5 flex-col gap-1"
                                >
                                  <View
                                    style={{ backgroundColor: c.text }}
                                    class="h-[3px] w-[72%] rounded-[2px]"
                                  />
                                  <View
                                    style={{ backgroundColor: c.textSecondary }}
                                    class="h-[3px] w-[46%] rounded-[2px]"
                                  />
                                  <View class="flex-row items-center gap-1 pt-0.5">
                                    <View
                                      style={{ backgroundColor: c.gitAdded }}
                                      class="w-[5px] h-[5px] rounded-full"
                                    />
                                    <View
                                      style={{ backgroundColor: c.gitModified }}
                                      class="w-[5px] h-[5px] rounded-full"
                                    />
                                    <View
                                      style={{ backgroundColor: c.gitDeleted }}
                                      class="w-[5px] h-[5px] rounded-full"
                                    />
                                    <View
                                      style={{ backgroundColor: c.amber }}
                                      class="w-[5px] h-[5px] rounded-full"
                                    />
                                  </View>
                                  <View
                                    style={{ backgroundColor: c.accent }}
                                    class="absolute right-1.5 bottom-1.5 w-[22px] h-[8px] rounded-[2px]"
                                  />
                                </View>
                              </View>

                              {/* Name & Status */}
                              <View class="flex-col gap-0.5 px-0.5">
                                <View class="flex-row items-center justify-between gap-1.5">
                                  <Text
                                    class={`text-[13px] font-semibold truncate flex-1 ${p.text}`}
                                  >
                                    {name}
                                  </Text>
                                  {isShowing ? (
                                    <Icon name="check" size={13} tone="accentStrong" />
                                  ) : null}
                                </View>
                                <Text
                                  class={`text-[11px] truncate ${
                                    isShowing ? p.accentStrongText : p.textMuted
                                  }`}
                                >
                                  {slotLabel}
                                </Text>
                              </View>
                            </View>

                            {/* Card Footer Actions */}
                            {isDeleting ? (
                              <View
                                class={`flex-row items-center justify-between gap-1.5 pt-1.5 border-t ${p.border}`}
                              >
                                <Text class={`text-[11px] truncate flex-1 ${p.dangerText}`}>
                                  {t("appearance.confirmDelete", { name })}
                                </Text>
                                <View class="flex-row items-center gap-1">
                                  <View
                                    onPress={() => {
                                      deleteCustomTheme(theme.id);
                                      confirmDeleteId.set(null);
                                      pushNotice("info", t("appearance.deleted", { name }));
                                    }}
                                    class={`px-2 py-0.5 rounded-[4px] border cursor-pointer ${p.dangerBorder} ${p.dangerBg}`}
                                  >
                                    <Text class={`text-[11px] font-medium ${p.dangerText}`}>
                                      {t("appearance.delete")}
                                    </Text>
                                  </View>
                                  <View
                                    onPress={() => confirmDeleteId.set(null)}
                                    class={`px-1.5 py-0.5 rounded-[4px] cursor-pointer ${p.hoverSurface}`}
                                  >
                                    <Text class={`text-[11px] ${p.textMuted}`}>
                                      {t("appearance.keep")}
                                    </Text>
                                  </View>
                                </View>
                              </View>
                            ) : (
                              <View
                                class={`flex-row items-center gap-2 pt-1.5 border-t ${p.border}`}
                              >
                                {!theme.builtIn ? (
                                  <View
                                    onPress={() => startEditTheme(theme)}
                                    class={`px-1.5 py-0.5 rounded-[4px] cursor-pointer ${p.hoverSurface}`}
                                  >
                                    <Text class={`text-[11px] ${p.textSecondary}`}>
                                      {t("appearance.edit")}
                                    </Text>
                                  </View>
                                ) : null}
                                <View
                                  onPress={() => startDuplicateTheme(theme)}
                                  class={`px-1.5 py-0.5 rounded-[4px] cursor-pointer ${p.hoverSurface}`}
                                >
                                  <Text class={`text-[11px] ${p.textSecondary}`}>
                                    {t("appearance.duplicate")}
                                  </Text>
                                </View>
                                {!theme.builtIn ? (
                                  <View
                                    onPress={() => void handleExportTheme(theme)}
                                    class={`px-1.5 py-0.5 rounded-[4px] cursor-pointer ${p.hoverSurface}`}
                                  >
                                    <Text class={`text-[11px] ${p.textSecondary}`}>
                                      {t("appearance.export")}
                                    </Text>
                                  </View>
                                ) : null}
                                {!theme.builtIn ? (
                                  <View
                                    onPress={() => confirmDeleteId.set(theme.id)}
                                    class={`px-1.5 py-0.5 rounded-[4px] cursor-pointer ${p.hoverSurface}`}
                                  >
                                    <Text class={`text-[11px] ${p.dangerText}`}>
                                      {t("appearance.delete")}
                                    </Text>
                                  </View>
                                ) : null}
                              </View>
                            )}
                          </View>
                        );
                      })}
                      {row.length < 3
                        ? Array.from({ length: 3 - row.length }).map(() => (
                            <View class="flex-1" />
                          ))
                        : null}
                    </View>
                  ));
                }}
              </View>
            </View>

            {/* 3. Style Settings Card (Corners, Density, Shadows, Commit Graph, Zoom, Motion + Live Preview) */}
            <View
              class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
            >
              <View class="flex-col gap-0.5">
                <Text class={`text-[13px] font-semibold ${palette().text}`}>
                  {() => t("appearance.style")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => t("appearance.styleHelp")}
                </Text>
              </View>

              {() => {
                const cur = activeTheme();
                return cur.style && Object.keys(cur.style).length > 0 ? (
                  <View
                    class={`px-3 py-2 rounded-[5px] border ${palette().borderStrong} ${palette().canvas}`}
                  >
                    <Text class={`text-[12px] ${palette().textSecondary}`}>
                      {t("appearance.styleThemeOverride", { name: themeLabel(cur) })}
                    </Text>
                  </View>
                ) : null;
              }}

              <View class="flex-col gap-2.5">
                {STYLE_FIELDS.map((field) => (
                  <View class="flex-row items-center justify-between gap-4">
                    <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                      {() => t(`appearance.style.${field}` as MessageKey)}
                    </Text>
                    <View
                      class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                    >
                      {(STYLE_OPTIONS[field] as readonly string[]).map((option) => (
                        <View
                          onPress={() => updateStyle({ [field]: option })}
                          class={`px-2.5 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                            appearancePreferences().style[field] === option
                              ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                              : palette().hoverSoft
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              appearancePreferences().style[field] === option
                                ? `font-semibold ${palette().text}`
                                : palette().textMuted
                            }`}
                          >
                            {() => t(styleOptionKey(field, option))}
                          </Text>
                        </View>
                      ))}
                    </View>
                  </View>
                ))}

                {/* Interface Zoom Row */}
                <View
                  class={`border-t ${palette().border} pt-2.5 flex-row items-center justify-between gap-4`}
                >
                  <View class="flex-col gap-0.5 flex-1">
                    <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                      {() => `${t("appearance.zoom")} (${Math.round(zoomFactor() * 100)}%)`}
                    </Text>
                    <Text class={`text-[11px] ${palette().textMuted}`}>
                      {() => t("appearance.zoomHelp")}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    <Button
                      label="−"
                      size="xs"
                      tooltip={() => t("appearance.zoomOut")}
                      onPress={() => adjustZoom(-0.1)}
                    />
                    <Button
                      label={() => t("appearance.zoomReset")}
                      size="xs"
                      variant="ghost"
                      onPress={resetZoom}
                    />
                    <Button
                      label="+"
                      size="xs"
                      tooltip={() => t("appearance.zoomIn")}
                      onPress={() => adjustZoom(0.1)}
                    />
                  </View>
                </View>

                {/* Motion Row */}
                <View class="flex-row items-center justify-between gap-4">
                  <View class="flex-col gap-0.5 flex-1">
                    <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                      {() => t("appearance.motion")}
                    </Text>
                    <Text class={`text-[11px] ${palette().textMuted}`}>
                      {() => t("appearance.motionHelp")}
                    </Text>
                  </View>
                  <View
                    class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                  >
                    {MOTION_PREFERENCES.map((m) => (
                      <View
                        onPress={() => setMotionPreference(m)}
                        class={`px-2.5 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                          appearancePreferences().motion === m
                            ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                            : palette().hoverSoft
                        }`}
                      >
                        <Text
                          class={`text-[12px] ${
                            appearancePreferences().motion === m
                              ? `font-semibold ${palette().text}`
                              : palette().textMuted
                          }`}
                        >
                          {() => t(`appearance.motion.${m}` as MessageKey)}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              </View>

              {/* Compact Live Style Preview */}
              <View
                class={`p-3 rounded-[${previewRadius()}px] border border-dashed ${palette().borderStrong} ${palette().canvas} flex-col gap-2`}
              >
                <View class="flex-row items-center justify-between">
                  <Text class={`text-[11px] font-medium ${palette().textMuted}`}>
                    {() => t("appearance.stylePreview")}
                  </Text>
                  <View class="flex-row items-center gap-1.5">
                    {TOKEN_GROUPS[3].tokens.map((tok) => (
                      <View
                        style={{
                          backgroundColor:
                            effectiveStyle().graphColors === "lanes"
                              ? activeTheme().palette[tok]
                              : activeTheme().palette.accent,
                        }}
                        class="w-[8px] h-[8px] rounded-full"
                      />
                    ))}
                  </View>
                </View>
                <View
                  class={`rounded-[${previewRadius()}px] border ${palette().border} ${palette().surfaceRaised} overflow-hidden flex-col`}
                >
                  {(
                    [
                      ["feat: align NSH theme engine with Electron", "main", "graphLane1"],
                      ["fix: sync GPUI diff syntax tokens live", "origin/nsh", "graphLane2"],
                    ] as const
                  ).map(([msg, refLabel, laneKey], idx) => (
                    <View
                      style={{ height: previewRowH() }}
                      class={`px-2.5 flex-row items-center justify-between gap-2 ${
                        idx === 0 ? `border-b ${palette().border}` : ""
                      }`}
                    >
                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                        <View
                          style={{
                            backgroundColor:
                              effectiveStyle().graphColors === "lanes"
                                ? activeTheme().palette[laneKey]
                                : activeTheme().palette.accent,
                          }}
                          class="w-[7px] h-[7px] rounded-full shrink-0"
                        />
                        <Text class={`text-[12px] truncate ${palette().text}`}>{msg}</Text>
                      </View>
                      <View
                        class={`px-1.5 py-[1px] rounded-[${Math.max(0, previewRadius() - 2)}px] border ${palette().accentBorder} ${palette().accentSoftBg}`}
                      >
                        <Text class={`text-[11px] font-mono ${palette().accentStrongText}`}>
                          {refLabel}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              </View>
            </View>

            {/* 4. Text & Typography Card */}
            <View
              class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
            >
              <View class="flex-col gap-0.5">
                <Text class={`text-[13px] font-semibold ${palette().text}`}>
                  {() => t("appearance.text")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => t("appearance.textHelp")}
                </Text>
              </View>

              {() => {
                const cur = activeTheme();
                return cur.typography && Object.keys(cur.typography).length > 0 ? (
                  <View
                    class={`px-3 py-2 rounded-[5px] border ${palette().borderStrong} ${palette().canvas}`}
                  >
                    <Text class={`text-[12px] ${palette().textSecondary}`}>
                      {t("appearance.textThemeOverride", { name: themeLabel(cur) })}
                    </Text>
                  </View>
                ) : null;
              }}

              <View class="flex-row gap-4">
                {(
                  [
                    ["uiFontSize", UI_FONT_SIZES, "appearance.uiFontSize"],
                    ["codeFontSize", CODE_FONT_SIZES, "appearance.codeFontSize"],
                  ] as const
                ).map(([field, limits, labelKey]) => (
                  <View class="flex-1 flex-row items-center justify-between gap-2">
                    <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                      {() => t(labelKey)}
                    </Text>
                    <View class="flex-row items-center gap-1">
                      <Button
                        label="−"
                        size="xs"
                        variant="secondary"
                        disabled={() => appearancePreferences().typography[field] <= limits.min}
                        onPress={() =>
                          updateTypography({
                            [field]: appearancePreferences().typography[field] - 1,
                          })
                        }
                      />
                      <Text class={`w-[56px] text-center text-[12px] font-mono ${palette().text}`}>
                        {() =>
                          t("appearance.size", { size: appearancePreferences().typography[field] })
                        }
                      </Text>
                      <Button
                        label="+"
                        size="xs"
                        variant="secondary"
                        disabled={() => appearancePreferences().typography[field] >= limits.max}
                        onPress={() =>
                          updateTypography({
                            [field]: appearancePreferences().typography[field] + 1,
                          })
                        }
                      />
                    </View>
                  </View>
                ))}
              </View>

              <View class="flex-row gap-4">
                <View class="flex-1 flex-col gap-1.5">
                  <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                    {() => t("appearance.uiFont")}
                  </Text>
                  <Input
                    class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                    value={appearancePreferences().typography.uiFontFamily}
                    placeholder={t("appearance.fontDefault")}
                    onChange={({ value }: { value: string }) =>
                      updateTypography({ uiFontFamily: value })
                    }
                  />
                </View>
                <View class="flex-1 flex-col gap-1.5">
                  <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                    {() => t("appearance.codeFont")}
                  </Text>
                  <Input
                    class={`w-full h-[30px] px-2.5 font-mono ${palette().inputClass}`}
                    value={appearancePreferences().typography.codeFontFamily}
                    placeholder={t("appearance.fontDefault")}
                    onChange={({ value }: { value: string }) =>
                      updateTypography({ codeFontFamily: value })
                    }
                  />
                </View>
              </View>

              {/* Live Typography & Diff Preview */}
              <View
                class={`p-3 rounded-[6px] border border-dashed ${palette().borderStrong} ${palette().canvas} flex-col gap-2`}
              >
                <View class="flex-row items-center justify-between">
                  <Text
                    class={`text-[${effectiveTypography().uiFontSize}px] ${palette().text}`}
                  >
                    {() => t("appearance.previewUi")}
                  </Text>
                  <Text class={`text-[11px] font-mono ${palette().textMuted}`}>
                    {() =>
                      `UI ${effectiveTypography().uiFontSize}px · Code ${effectiveTypography().codeFontSize}px`
                    }
                  </Text>
                </View>
                <View class="flex-col gap-1">
                  <View class={`px-2 py-0.5 rounded-[3px] ${palette().dangerBg}`}>
                    <Text
                      class={`text-[${effectiveTypography().codeFontSize}px] font-mono ${palette().dangerText}`}
                    >
                      - const theme = "dark";
                    </Text>
                  </View>
                  <View class={`px-2 py-0.5 rounded-[3px] ${palette().successBg}`}>
                    <Text
                      class={`text-[${effectiveTypography().codeFontSize}px] font-mono ${palette().successText}`}
                    >
                      + const theme = loadTheme(user);
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            {/* 5. Reset Appearance Card */}
            <View
              class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}
            >
              <View class="flex-col gap-0.5 flex-1">
                <Text class={`text-[13px] font-semibold ${palette().text}`}>
                  {() => t("appearance.reset")}
                </Text>
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() =>
                    uiText(
                      "将颜色模式、选中主题、样式与字号恢复为默认值，已创建的自定义主题会被保留。",
                      "Restores default mode, theme slots, style, and text sizes while keeping your custom themes.",
                    )
                  }
                </Text>
              </View>
              <Button
                label={() => t("appearance.reset")}
                size="sm"
                variant="secondary"
                onPress={() => {
                  resetAppearance();
                  resetZoom();
                  pushNotice("info", t("appearance.resetDone"));
                }}
              />
            </View>
          </View>
        );
      }}
    </View>
  );
}
