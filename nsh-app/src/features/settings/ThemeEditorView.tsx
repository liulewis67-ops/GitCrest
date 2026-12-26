// Full Theme Editor aligned with Electron v0.1.13 (`src/features/settings/ui/ThemeEditor.tsx`):
// Fine-grained NSH reactivity keeps all <Input> fields focused while live-previewing across
// the entire app & GPUI views. Includes 8 accent presets, 7 seeds, 27-token advanced overrides,
// per-theme typography/style overrides, mini workbench preview, and 7-check WCAG contrast fixer.

import { computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Button, Icon } from "../../components";
import { t, uiText, type MessageKey } from "../../domain/i18n";
import {
  appearancePreferences,
  previewTheme,
  saveCustomTheme,
} from "../../theme/appearanceStore";
import { normalizeHex, type Hex } from "../../theme/color";
import {
  ACCENT_PRESETS,
  BUILT_IN_THEMES,
  CODE_FONT_SIZES,
  DEFAULT_THEME_ID,
  STYLE_FIELDS,
  STYLE_OPTIONS,
  TOKEN_GROUPS,
  UI_FONT_SIZES,
  contrastChecks,
  derivePalette,
  fixContrast,
  sanitizeThemeName,
  type AdvancedThemeToken,
  type CustomTheme,
  type StyleField,
  type ThemeBase,
  type ThemeSeed,
  type ThemeStyle,
} from "../../theme/themes";
import { palette } from "../../theme/tokens";

export interface ThemeEditorViewProps {
  initial: CustomTheme;
  isNew: boolean;
  takenNames: readonly string[];
  onDone: (savedName?: string) => void;
}

const EDITABLE_SEEDS: readonly ThemeSeed[] = [
  "canvas",
  "surface",
  "text",
  "success",
  "warning",
  "danger",
];

function styleOptionKey(field: StyleField, value: string): MessageKey {
  return `appearance.style.${field}.${value}` as MessageKey;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

export function ThemeEditorView(props: ThemeEditorViewProps) {
  const draft = signal<CustomTheme>({
    ...props.initial,
    seeds: { ...props.initial.seeds },
    overrides: { ...props.initial.overrides },
    typography: props.initial.typography ? { ...props.initial.typography } : undefined,
    style: props.initial.style ? { ...props.initial.style } : undefined,
  });
  const advancedOpen = signal(false);
  const fixedContrast = signal(false);
  const hexDrafts = signal<Record<string, string>>({});

  const derived = computed(() => {
    const cur = draft();
    return derivePalette(cur.base, cur.seeds, cur.overrides);
  });
  const checks = computed(() => contrastChecks(derived()));
  const failingCount = computed(() => checks().filter((c) => !c.passes).length);
  const cleanName = computed(() => sanitizeThemeName(draft().name));
  const nameTaken = computed(() => {
    const n = cleanName().toLowerCase();
    return n.length > 0 && props.takenNames.some((taken) => taken.toLowerCase() === n);
  });
  const canSave = computed(() => cleanName().length > 0 && !nameTaken());
  const pinnedCount = computed(() => Object.keys(draft().overrides).length);

  // Live preview across the entire GitCrest app & native GPUI views while editing.
  effect(() => {
    previewTheme(draft());
  });

  function clearHexDraft(key: string) {
    const cur = hexDrafts();
    if (key in cur) {
      const next = { ...cur };
      delete next[key];
      hexDrafts.set(next);
    }
  }

  function setSeed(seed: ThemeSeed, raw: string) {
    hexDrafts.set({ ...hexDrafts(), [`seed:${seed}`]: raw });
    const hex = normalizeHex(raw);
    if (!hex) return;
    fixedContrast.set(false);
    const cur = draft();
    draft.set({ ...cur, seeds: { ...cur.seeds, [seed]: hex } });
    clearHexDraft(`seed:${seed}`);
  }

  function setSeedDirect(seed: ThemeSeed, hex: Hex) {
    fixedContrast.set(false);
    const cur = draft();
    draft.set({ ...cur, seeds: { ...cur.seeds, [seed]: hex } });
    clearHexDraft(`seed:${seed}`);
  }

  function setOverride(token: AdvancedThemeToken, raw: string) {
    hexDrafts.set({ ...hexDrafts(), [`tok:${token}`]: raw });
    const hex = normalizeHex(raw);
    if (!hex) return;
    fixedContrast.set(false);
    const cur = draft();
    draft.set({ ...cur, overrides: { ...cur.overrides, [token]: hex } });
    clearHexDraft(`tok:${token}`);
  }

  function resetOverride(token: AdvancedThemeToken) {
    fixedContrast.set(false);
    const cur = draft();
    if (!(token in cur.overrides)) return;
    const overrides = { ...cur.overrides };
    delete overrides[token];
    draft.set({ ...cur, overrides });
    clearHexDraft(`tok:${token}`);
  }

  function switchBase(nextBase: ThemeBase) {
    const cur = draft();
    if (cur.base === nextBase) return;
    const defaultForBase =
      BUILT_IN_THEMES.find((item) => item.id === DEFAULT_THEME_ID[nextBase]) ?? BUILT_IN_THEMES[0];
    const matchedPreset = ACCENT_PRESETS.find(
      (preset) => preset[cur.base].toLowerCase() === cur.seeds.accent.toLowerCase(),
    );
    const nextAccent = matchedPreset ? matchedPreset[nextBase] : defaultForBase.seeds.accent;
    fixedContrast.set(false);
    hexDrafts.set({});
    draft.set({
      ...cur,
      base: nextBase,
      seeds: { ...defaultForBase.seeds, accent: nextAccent },
      overrides: {},
    });
  }

  function setTypographyOverride(field: "uiFontSize" | "codeFontSize", value: number | undefined) {
    const cur = draft();
    const nextTypo = { ...(cur.typography ?? {}) };
    if (value === undefined) {
      delete nextTypo[field];
    } else {
      nextTypo[field] = value;
    }
    draft.set({
      ...cur,
      typography: Object.keys(nextTypo).length > 0 ? nextTypo : undefined,
    });
  }

  function setStyleOverride(field: StyleField, value: string | undefined) {
    const cur = draft();
    const nextStyle = { ...(cur.style ?? {}) } as Record<string, string>;
    if (!value) {
      delete nextStyle[field];
    } else {
      nextStyle[field] = value;
    }
    draft.set({
      ...cur,
      style: Object.keys(nextStyle).length > 0 ? (nextStyle as Partial<ThemeStyle>) : undefined,
    });
  }

  function handleFixContrast() {
    draft.set(fixContrast(draft()));
    hexDrafts.set({});
    fixedContrast.set(true);
  }

  function handleCancel() {
    previewTheme(undefined);
    props.onDone();
  }

  function handleSave() {
    if (!canSave()) return;
    const finalTheme: CustomTheme = { ...draft(), name: cleanName() };
    saveCustomTheme(finalTheme);
    props.onDone(cleanName());
  }

  return (
    <View class="flex-col gap-4">
      {/* Header Bar */}
      <View class="flex-row items-center justify-between gap-4">
        <View class="flex-col gap-0.5 flex-1">
          <Text class={`text-[16px] font-semibold ${palette().text}`}>
            {() =>
              props.isNew
                ? t("editor.newTitle")
                : t("editor.editTitle", { name: props.initial.name })
            }
          </Text>
          <Text class={`text-[12px] ${palette().textMuted}`}>{() => t("editor.livePreview")}</Text>
        </View>
        <View class="flex-row items-center gap-2">
          <Button
            label={() => t("editor.cancel")}
            size="sm"
            variant="secondary"
            onPress={handleCancel}
          />
          <Button
            label={() => (props.isNew ? t("editor.create") : t("editor.save"))}
            size="sm"
            variant="primary"
            disabled={() => !canSave()}
            onPress={handleSave}
          />
        </View>
      </View>

      {/* Name & Base Card */}
      <View
        class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-start gap-4`}
      >
        <View class="flex-1 flex-col gap-1.5">
          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
            {() => t("editor.name")}
          </Text>
          <Input
            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
            value={draft().name}
            placeholder={t("appearance.newThemeName")}
            onChange={({ value }: { value: string }) => {
              draft.set({ ...draft(), name: value });
            }}
          />
          {() =>
            nameTaken() ? (
              <Text class={`text-[12px] ${palette().dangerText}`}>{t("editor.nameTaken")}</Text>
            ) : null
          }
        </View>

        <View class="w-[240px] flex-col gap-1.5">
          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
            {() => t("editor.base")}
          </Text>
          <View
            class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
          >
            {(["dark", "light"] as const).map((baseOption) => (
              <View
                onPress={() => switchBase(baseOption)}
                class={`flex-1 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                  draft().base === baseOption
                    ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                    : palette().hoverSoft
                }`}
              >
                <Text
                  class={`text-[12px] ${
                    draft().base === baseOption
                      ? `font-semibold ${palette().text}`
                      : palette().textMuted
                  }`}
                >
                  {() =>
                    t(baseOption === "dark" ? "appearance.baseDark" : "appearance.baseLight")
                  }
                </Text>
              </View>
            ))}
          </View>
          <Text class={`text-[12px] ${palette().textMuted}`}>{() => t("editor.baseHelp")}</Text>
        </View>
      </View>

      {/* Accent Presets & Custom Accent Card */}
      <View
        class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
      >
        <Text class={`text-[13px] font-semibold ${palette().text}`}>
          {() => t("editor.accent")}
        </Text>
        <View class="flex-row items-center justify-between gap-4">
          <View class="flex-row items-center gap-2">
            {ACCENT_PRESETS.map((preset) => (
              <View
                onPress={() => setSeedDirect("accent", preset[draft().base])}
                class={`w-[28px] h-[28px] rounded-full items-center justify-center cursor-pointer border ${
                  draft().seeds.accent.toLowerCase() === preset[draft().base].toLowerCase()
                    ? palette().borderStrong
                    : "border-transparent"
                }`}
              >
                <View
                  style={{ backgroundColor: preset[draft().base] }}
                  class="w-[20px] h-[20px] rounded-full"
                />
              </View>
            ))}
          </View>

          <View class="flex-row items-center gap-2">
            <Text class={`text-[12px] ${palette().textMuted}`}>
              {() => t("editor.seed.accent")}
            </Text>
            <View
              style={{
                backgroundColor: draft().seeds.accent,
                borderColor: palette().hex.lineStrong,
              }}
              class="w-[22px] h-[22px] rounded-[4px] border shrink-0"
            />
            <Input
              class={`w-[104px] h-[30px] px-2 font-mono ${palette().inputClass}`}
              value={hexDrafts()["seed:accent"] ?? draft().seeds.accent}
              onChange={({ value }: { value: string }) => setSeed("accent", value)}
            />
          </View>
        </View>
      </View>

      {/* 6 Core Seed Colors Card */}
      <View
        class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
      >
        <Text class={`text-[13px] font-semibold ${palette().text}`}>
          {() => t("editor.colors")}
        </Text>
        <View class="flex-col gap-3">
          {chunk(EDITABLE_SEEDS, 3).map((row) => (
            <View class="flex-row gap-3">
              {row.map((seed) => (
                <View class="flex-1 flex-col gap-1.5">
                  <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                    {() => t(`editor.seed.${seed}` as MessageKey)}
                  </Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      style={{
                        backgroundColor: draft().seeds[seed],
                        borderColor: palette().hex.lineStrong,
                      }}
                      class="w-[24px] h-[24px] rounded-[4px] border shrink-0"
                    />
                    <Input
                      class={`flex-1 h-[30px] px-2 font-mono ${palette().inputClass}`}
                      value={hexDrafts()[`seed:${seed}`] ?? draft().seeds[seed]}
                      onChange={({ value }: { value: string }) => setSeed(seed, value)}
                    />
                  </View>
                </View>
              ))}
            </View>
          ))}
        </View>
      </View>

      {/* Collapsible Advanced Token Overrides */}
      <View class={`rounded-[8px] border ${palette().border} ${palette().surface} flex-col`}>
        <View
          onPress={() => advancedOpen.set(!advancedOpen())}
          class={`px-4 py-3 flex-row items-center justify-between cursor-pointer rounded-[8px] ${palette().hoverSoft}`}
        >
          <View class="flex-row items-center gap-2">
            <Icon
              name={() => (advancedOpen() ? "chevronDown" : "chevronRight")}
              size={13}
              tone="muted"
            />
            <Text class={`text-[13px] font-semibold ${palette().text}`}>
              {() => t("editor.advanced", { count: pinnedCount() })}
            </Text>
          </View>
          <Text class={`text-[12px] ${palette().textMuted}`}>{() => t("editor.advancedHelp")}</Text>
        </View>

        {() =>
          advancedOpen() ? (
            <View class={`px-4 pb-4 pt-2 border-t ${palette().border} flex-col gap-4`}>
              {TOKEN_GROUPS.map((group) => (
                <View class="flex-col gap-2">
                  <View class="flex-row items-center justify-between">
                    <Text class={`text-[12px] font-semibold ${palette().textSecondary}`}>
                      {() => t(`editor.group.${group.id}` as MessageKey)}
                    </Text>
                    {group.id === "graph" ? (
                      <Text class={`text-[12px] ${palette().textMuted}`}>
                        {() => t("editor.group.graphHelp")}
                      </Text>
                    ) : null}
                  </View>
                  <View class="flex-col gap-2">
                    {chunk(group.tokens, 2).map((row) => (
                      <View class="flex-row gap-3">
                        {row.map((token) => (
                          <View
                            class={`flex-1 flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[5px] border ${
                              token in draft().overrides
                                ? `${palette().accentBorder} ${palette().accentSoftBg}`
                                : `${palette().border} ${palette().surfaceSoft}`
                            }`}
                          >
                            <Text class={`text-[12px] flex-1 truncate ${palette().textSecondary}`}>
                              {() => t(`editor.token.${token}` as MessageKey)}
                            </Text>
                            <View class="flex-row items-center gap-1.5">
                              <View
                                style={{
                                  backgroundColor: derived()[token],
                                  borderColor: palette().hex.lineStrong,
                                }}
                                class="w-[18px] h-[18px] rounded-[3px] border shrink-0"
                              />
                              <Input
                                class={`w-[86px] h-[26px] px-1.5 font-mono text-[12px] ${palette().inputClass}`}
                                value={hexDrafts()[`tok:${token}`] ?? derived()[token]}
                                onChange={({ value }: { value: string }) =>
                                  setOverride(token, value)
                                }
                              />
                              {() =>
                                token in draft().overrides ? (
                                  <View
                                    onPress={() => resetOverride(token)}
                                    class={`w-[22px] h-[22px] items-center justify-center rounded-[4px] cursor-pointer ${palette().hoverSurface}`}
                                  >
                                    <Text class={`text-[12px] ${palette().accentStrongText}`}>
                                      ↺
                                    </Text>
                                  </View>
                                ) : (
                                  <View class="w-[22px]" />
                                )
                              }
                            </View>
                          </View>
                        ))}
                        {row.length === 1 ? <View class="flex-1" /> : null}
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </View>
          ) : null
        }
      </View>

      {/* Per-Theme Text Size & Style Overrides */}
      <View
        class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
      >
        <Text class={`text-[13px] font-semibold ${palette().text}`}>{() => t("editor.text")}</Text>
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
                  label={() => uiText("全局", "Global")}
                  size="xs"
                  variant="secondary"
                  active={() => draft().typography?.[field] === undefined}
                  onPress={() => setTypographyOverride(field, undefined)}
                />
                <Button
                  label="−"
                  size="xs"
                  variant="secondary"
                  onPress={() => {
                    const base =
                      draft().typography?.[field] ?? appearancePreferences().typography[field];
                    setTypographyOverride(field, Math.max(limits.min, base - 1));
                  }}
                />
                <Text class={`w-[52px] text-center text-[12px] font-mono ${palette().text}`}>
                  {() => {
                    const val = draft().typography?.[field];
                    return t("appearance.size", {
                      size: val !== undefined ? val : appearancePreferences().typography[field],
                    });
                  }}
                </Text>
                <Button
                  label="+"
                  size="xs"
                  variant="secondary"
                  onPress={() => {
                    const base =
                      draft().typography?.[field] ?? appearancePreferences().typography[field];
                    setTypographyOverride(field, Math.min(limits.max, base + 1));
                  }}
                />
              </View>
            </View>
          ))}
        </View>

        <View class={`border-t ${palette().border} pt-3 flex-col gap-2.5`}>
          <Text class={`text-[13px] font-semibold ${palette().text}`}>
            {() => t("editor.style")}
          </Text>
          <View class="flex-col gap-2">
            {STYLE_FIELDS.map((field) => (
              <View class="flex-row items-center justify-between gap-3">
                <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                  {() => t(`appearance.style.${field}` as MessageKey)}
                </Text>
                <View
                  class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                >
                  <View
                    onPress={() => setStyleOverride(field, undefined)}
                    class={`px-2 h-[24px] items-center justify-center rounded-[4px] cursor-pointer ${
                      draft().style?.[field] === undefined
                        ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                        : palette().hoverSoft
                    }`}
                  >
                    <Text
                      class={`text-[12px] ${
                        draft().style?.[field] === undefined
                          ? `font-semibold ${palette().text}`
                          : palette().textMuted
                      }`}
                    >
                      {() => uiText("全局", "Global")}
                    </Text>
                  </View>
                  {(STYLE_OPTIONS[field] as readonly string[]).map((opt) => (
                    <View
                      onPress={() => setStyleOverride(field, opt)}
                      class={`px-2 h-[24px] items-center justify-center rounded-[4px] cursor-pointer ${
                        draft().style?.[field] === opt
                          ? `${palette().surfaceRaised} border ${palette().borderStrong}`
                          : palette().hoverSoft
                      }`}
                    >
                      <Text
                        class={`text-[12px] ${
                          draft().style?.[field] === opt
                            ? `font-semibold ${palette().text}`
                            : palette().textMuted
                        }`}
                      >
                        {() => t(styleOptionKey(field, opt))}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ))}
          </View>
        </View>
      </View>

      {/* Side-by-Side Live Workbench Preview & WCAG Readability Report */}
      <View class="flex-row gap-4 items-stretch">
        {/* Left: Mini Preview */}
        <View
          style={{ backgroundColor: derived().canvas, borderColor: derived().line }}
          class="flex-1 p-3.5 rounded-[8px] border flex-col gap-2.5"
        >
          <View class="flex-col gap-1">
            {(
              [
                ["M", "gitModified", "src/app/App.tsx", false],
                ["A", "gitAdded", "src/theme/themes.ts", false],
                ["D", "gitDeleted", "src/legacy/theme.css", false],
                ["U", "gitConflicted", "README.md", true],
              ] as const
            ).map(([badge, tokenKey, file, muted]) => (
              <View class="flex-row items-center gap-2">
                <Text
                  style={{ color: derived()[tokenKey] }}
                  class="w-[14px] text-[12px] font-mono font-semibold"
                >
                  {badge}
                </Text>
                <Text
                  style={{ color: muted ? derived().textMuted : derived().text }}
                  class="text-[12px] font-mono"
                >
                  {file}
                </Text>
              </View>
            ))}
          </View>

          <View
            style={{ backgroundColor: derived().surface, borderColor: derived().line }}
            class="p-2.5 rounded-[5px] border flex-col gap-0.5"
          >
            <Text style={{ color: derived().syntaxComment }} class="text-[12px] font-mono">
              {() => `// ${t("editor.group.syntax")}`}
            </Text>
            <View class="flex-row items-center">
              <Text style={{ color: derived().syntaxKeyword }} class="text-[12px] font-mono">
                {"export function\u00A0"}
              </Text>
              <Text style={{ color: derived().text }} class="text-[12px] font-mono">
                {"load(u:\u00A0"}
              </Text>
              <Text style={{ color: derived().syntaxType }} class="text-[12px] font-mono">
                {"User"}
              </Text>
              <Text style={{ color: derived().text }} class="text-[12px] font-mono">
                {")\u00A0{"}
              </Text>
            </View>
            <View class="flex-row items-center">
              <Text style={{ color: derived().syntaxKeyword }} class="text-[12px] font-mono">
                {"\u00A0\u00A0return\u00A0"}
              </Text>
              <Text style={{ color: derived().text }} class="text-[12px] font-mono">
                {"{\u00A0"}
              </Text>
              <Text style={{ color: derived().syntaxTag }} class="text-[12px] font-mono">
                {"name"}
              </Text>
              <Text style={{ color: derived().text }} class="text-[12px] font-mono">
                {":\u00A0"}
              </Text>
              <Text style={{ color: derived().syntaxString }} class="text-[12px] font-mono">
                {'"dark"'}
              </Text>
              <Text style={{ color: derived().text }} class="text-[12px] font-mono">
                {",\u00A0"}
              </Text>
              <Text style={{ color: derived().syntaxTag }} class="text-[12px] font-mono">
                {"size"}
              </Text>
              <Text style={{ color: derived().text }} class="text-[12px] font-mono">
                {":\u00A0"}
              </Text>
              <Text style={{ color: derived().syntaxNumber }} class="text-[12px] font-mono">
                {"13"}
              </Text>
              <Text style={{ color: derived().text }} class="text-[12px] font-mono">
                {"\u00A0};"}
              </Text>
            </View>
          </View>

          <View class="flex-row items-center gap-1.5">
            {TOKEN_GROUPS[3].tokens.map((tok) => (
              <View
                style={{ backgroundColor: derived()[tok] }}
                class="flex-1 h-[6px] rounded-full"
              />
            ))}
          </View>

          <View class="flex-row items-center gap-2 pt-0.5">
            <View
              style={{ backgroundColor: derived().accent }}
              class="px-2.5 h-[26px] rounded-[5px] items-center justify-center"
            >
              <Text style={{ color: derived().onAccent }} class="text-[12px] font-semibold">
                {() => t("editor.previewPrimary")}
              </Text>
            </View>
            <View
              style={{
                backgroundColor: derived().surfaceRaised,
                borderColor: derived().lineStrong,
              }}
              class="px-2.5 h-[26px] rounded-[5px] border items-center justify-center"
            >
              <Text style={{ color: derived().text }} class="text-[12px]">
                {() => t("editor.previewSecondary")}
              </Text>
            </View>
            <Text style={{ color: derived().accentStrong }} class="text-[12px] font-mono">
              {() => t("editor.previewLink")}
            </Text>
          </View>
        </View>

        {/* Right: WCAG Contrast Checker */}
        <View
          class={`flex-1 p-3.5 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-2.5`}
        >
          <View class="flex-row items-center justify-between gap-2">
            <Text
              class={`text-[12px] font-medium flex-1 ${
                failingCount() > 0 ? palette().warningText : palette().successText
              }`}
            >
              {() =>
                failingCount() > 0
                  ? t("editor.contrastFailing", { count: failingCount() })
                  : fixedContrast()
                    ? t("editor.fixContrastDone")
                    : t("editor.contrastOk")
              }
            </Text>
            {() =>
              failingCount() > 0 ? (
                <Button
                  label={() => t("editor.fixContrast")}
                  size="xs"
                  variant="secondary"
                  onPress={handleFixContrast}
                />
              ) : null
            }
          </View>

          <View class="flex-col gap-1.5">
            {() =>
              checks().map((check) => (
                <View class="flex-row items-center justify-between gap-2">
                  <Text class={`text-[12px] ${palette().textSecondary}`}>
                    {t(`editor.check.${check.id}` as MessageKey)}
                  </Text>
                  <Text
                    class={`text-[12px] font-mono ${
                      check.passes ? palette().successText : palette().warningText
                    }`}
                  >
                    {t(check.passes ? "editor.checkPass" : "editor.checkFail", {
                      ratio: check.ratio.toFixed(2),
                      minimum: check.minimum,
                    })}
                  </Text>
                </View>
              ))
            }
          </View>
        </View>
      </View>

      {/* Bottom Action Row */}
      <View class="flex-row items-center justify-end gap-2 pt-1">
        <Button
          label={() => t("editor.cancel")}
          size="sm"
          variant="secondary"
          onPress={handleCancel}
        />
        <Button
          label={() => (props.isNew ? t("editor.create") : t("editor.save"))}
          size="sm"
          variant="primary"
          disabled={() => !canSave()}
          onPress={handleSave}
        />
      </View>
    </View>
  );
}
