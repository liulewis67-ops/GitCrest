// Reactive Appearance Store aligned 1:1 with GitCrest Electron v0.1.13 `appearance-store.ts`.
// Persists to `%APPDATA%/GitCrest/appearance.json` via Rust bridge and live-syncs to all
// 120Hz GPUI native views and secondary windows (`DiffWindow`, `ConflictWindow`).

import { effect, host, signal } from "nsh";
import { GitCrest } from "../api/native";
import { getLocale, t } from "../domain/i18n";
import { mix } from "./color";
import {
  BUILT_IN_THEMES,
  DEFAULT_STYLE,
  DEFAULT_THEME_ID,
  DEFAULT_TYPOGRAPHY,
  GRAPH_ROW_HEIGHT,
  RADIUS_SCALE,
  parseCustomTheme,
  parseStyle,
  parseTypography,
  resolveCustomTheme,
  type CustomTheme,
  type ThemeBase,
  type ThemeDefinition,
  type ThemeStyle,
  type Typography,
} from "./themes";

export const APPEARANCE_MODES = ["system", "light", "dark"] as const;
export type AppearanceMode = (typeof APPEARANCE_MODES)[number];

export const MOTION_PREFERENCES = ["system", "reduced", "full"] as const;
export type MotionPreference = (typeof MOTION_PREFERENCES)[number];

export const APPEARANCE_SCHEMA_VERSION = 1;

export interface AppearancePreferences {
  schemaVersion: number;
  mode: AppearanceMode;
  lightThemeId: string;
  darkThemeId: string;
  customThemes: CustomTheme[];
  typography: Typography;
  style: ThemeStyle;
  motion: MotionPreference;
}

const DEFAULT_PREFERENCES: AppearancePreferences = {
  schemaVersion: APPEARANCE_SCHEMA_VERSION,
  mode: "system",
  lightThemeId: DEFAULT_THEME_ID.light,
  darkThemeId: DEFAULT_THEME_ID.dark,
  customThemes: [],
  typography: { ...DEFAULT_TYPOGRAPHY },
  style: { ...DEFAULT_STYLE },
  motion: "system",
};

const MAX_CUSTOM_THEMES = 40;
let preservedAppearanceExtras: Record<string, unknown> = {};
let appearanceSchemaTooNew = false;

const KNOWN_APPEARANCE_KEYS = new Set([
  "schemaVersion",
  "version",
  "mode",
  "lightThemeId",
  "darkThemeId",
  "customThemes",
  "typography",
  "style",
  "motion",
]);

function parsePreferences(raw: unknown): AppearancePreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PREFERENCES };
  const source = raw as Record<string, unknown>;
  const rawVersion =
    typeof source.schemaVersion === "number"
      ? source.schemaVersion
      : typeof source.version === "number"
        ? source.version
        : APPEARANCE_SCHEMA_VERSION;
  appearanceSchemaTooNew = rawVersion > APPEARANCE_SCHEMA_VERSION;

  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (!KNOWN_APPEARANCE_KEYS.has(k)) {
      extras[k] = v;
    }
  }
  preservedAppearanceExtras = extras;

  const mode: AppearanceMode =
    source.mode === "system" || source.mode === "light" || source.mode === "dark"
      ? source.mode
      : DEFAULT_PREFERENCES.mode;
  const customThemes = Array.isArray(source.customThemes)
    ? source.customThemes
        .map(parseCustomTheme)
        .filter((item): item is CustomTheme => item !== undefined)
        .slice(0, MAX_CUSTOM_THEMES)
    : [];
  const motion: MotionPreference =
    source.motion === "system" || source.motion === "reduced" || source.motion === "full"
      ? source.motion
      : "system";
  const all = [...BUILT_IN_THEMES, ...customThemes.map(resolveCustomTheme)];
  const findSlot = (id: unknown, base: ThemeBase): string => {
    if (typeof id === "string" && all.some((theme) => theme.id === id && theme.base === base)) {
      return id;
    }
    return DEFAULT_THEME_ID[base];
  };
  return {
    schemaVersion: rawVersion,
    mode,
    lightThemeId: findSlot(source.lightThemeId, "light"),
    darkThemeId: findSlot(source.darkThemeId, "dark"),
    customThemes,
    typography: parseTypography(source.typography),
    style: parseStyle(source.style),
    motion,
  };
}

export const appearancePreferences = signal<AppearancePreferences>({ ...DEFAULT_PREFERENCES });
export const previewedTheme = signal<ThemeDefinition | null>(null);
export const systemAppearanceBase = signal<ThemeBase>("dark");
export const zoomFactor = signal(1.0);

export function adjustZoom(delta: number) {
  const next = Math.min(1.5, Math.max(0.8, Number((zoomFactor() + delta).toFixed(2))));
  zoomFactor.set(next);
}

export function resetZoom() {
  zoomFactor.set(1.0);
}

let initialized = false;
let lastSyncedPayload = "";
let suppressNativeSync = false;

export function allThemes(): ThemeDefinition[] {
  return [...BUILT_IN_THEMES, ...appearancePreferences().customThemes.map(resolveCustomTheme)];
}

export function resolvedBase(): ThemeBase {
  const mode = appearancePreferences().mode;
  if (mode === "light" || mode === "dark") return mode;
  return systemAppearanceBase();
}

export function activeTheme(): ThemeDefinition {
  const preview = previewedTheme();
  if (preview) return preview;
  const prefs = appearancePreferences();
  const base = resolvedBase();
  const id = base === "light" ? prefs.lightThemeId : prefs.darkThemeId;
  const list = allThemes();
  return (
    list.find((theme) => theme.id === id) ??
    BUILT_IN_THEMES.find((theme) => theme.id === DEFAULT_THEME_ID[base]) ??
    BUILT_IN_THEMES[0]
  );
}

export function effectiveTypography(): Typography {
  const base = appearancePreferences().typography;
  const over = activeTheme().typography;
  if (!over) return base;
  return {
    ...base,
    uiFontSize: over.uiFontSize ?? base.uiFontSize,
    codeFontSize: over.codeFontSize ?? base.codeFontSize,
  };
}

export function effectiveStyle(): ThemeStyle {
  const base = appearancePreferences().style;
  const over = activeTheme().style;
  if (!over) return base;
  return { ...base, ...over };
}

export function themeLabel(theme: ThemeDefinition): string {
  return theme.nameKey ? t(theme.nameKey) : theme.name;
}

function persistPreferences(next: AppearancePreferences) {
  appearancePreferences.set(next);
  if (appearanceSchemaTooNew) {
    // Forward-compatibility guard: avoid clobbering an appearance.json written by a newer GitCrest version.
    return;
  }
  try {
    const payload = {
      ...preservedAppearanceExtras,
      ...next,
      schemaVersion: APPEARANCE_SCHEMA_VERSION,
    };
    GitCrest.writeAppearanceJson(JSON.stringify(payload, null, 2));
  } catch {
    // Ignore persistence errors before native runtime is initialized
  }
}

export function setAppearanceMode(mode: AppearanceMode) {
  persistPreferences({ ...appearancePreferences(), mode });
}

export function selectTheme(theme: Pick<ThemeDefinition, "id" | "base">) {
  const prefs = appearancePreferences();
  const slotKey = theme.base === "light" ? "lightThemeId" : "darkThemeId";
  // Match Electron: selecting a light theme while pinned to dark mode switches mode to light (and vice versa).
  const mode: AppearanceMode =
    prefs.mode === "system" ? "system" : theme.base;
  persistPreferences({
    ...prefs,
    mode,
    [slotKey]: theme.id,
  });
}

export function saveCustomTheme(theme: CustomTheme) {
  const prefs = appearancePreferences();
  const exists = prefs.customThemes.some((item) => item.id === theme.id);
  const customThemes = exists
    ? prefs.customThemes.map((item) => (item.id === theme.id ? theme : item))
    : [...prefs.customThemes, theme].slice(0, MAX_CUSTOM_THEMES);
  const slotKey = theme.base === "light" ? "lightThemeId" : "darkThemeId";
  const mode: AppearanceMode = prefs.mode === "system" ? "system" : theme.base;
  previewedTheme.set(null);
  persistPreferences({
    ...prefs,
    mode,
    customThemes,
    [slotKey]: theme.id,
  });
}

export function deleteCustomTheme(themeId: string) {
  const prefs = appearancePreferences();
  const customThemes = prefs.customThemes.filter((item) => item.id !== themeId);
  const lightThemeId =
    prefs.lightThemeId === themeId ? DEFAULT_THEME_ID.light : prefs.lightThemeId;
  const darkThemeId =
    prefs.darkThemeId === themeId ? DEFAULT_THEME_ID.dark : prefs.darkThemeId;
  persistPreferences({
    ...prefs,
    customThemes,
    lightThemeId,
    darkThemeId,
  });
}

export function previewTheme(theme?: CustomTheme) {
  previewedTheme.set(theme ? resolveCustomTheme(theme) : null);
}

export function updateTypography(patch: Partial<Typography>) {
  const prefs = appearancePreferences();
  persistPreferences({
    ...prefs,
    typography: parseTypography({ ...prefs.typography, ...patch }),
  });
}

export function updateStyle(patch: Partial<ThemeStyle>) {
  const prefs = appearancePreferences();
  persistPreferences({
    ...prefs,
    style: parseStyle({ ...prefs.style, ...patch }),
  });
}

export function setMotionPreference(motion: MotionPreference) {
  persistPreferences({ ...appearancePreferences(), motion });
}

export function resetAppearance() {
  previewedTheme.set(null);
  const existingCustom = appearancePreferences().customThemes;
  persistPreferences({
    ...DEFAULT_PREFERENCES,
    typography: { ...DEFAULT_TYPOGRAPHY },
    style: { ...DEFAULT_STYLE },
    customThemes: existingCustom,
  });
}

function buildNativeSyncPayload(): string {
  const theme = activeTheme();
  const style = effectiveStyle();
  const typo = effectiveTypography();
  const zoom = zoomFactor();
  const p = theme.palette;
  const dark = theme.base === "dark";
  return JSON.stringify({
    isDark: dark,
    locale: getLocale(),
    graphColorLanes: style.graphColors === "lanes",
    graphRowHeight: Math.round(GRAPH_ROW_HEIGHT[style.density] * zoom),
    uiFontSize: Math.max(12, Math.min(18, Math.round(typo.uiFontSize * zoom))),
    codeFontSize: Math.max(10, Math.min(22, Math.round(typo.codeFontSize * zoom))),
    codeFontFamily: typo.codeFontFamily ?? "",
    radiusScale: RADIUS_SCALE[style.radius],
    palette: {
      canvas: p.canvas,
      surface: p.surface,
      surfaceRaised: p.surfaceRaised,
      surfaceSoft: p.surfaceSoft,
      line: p.line,
      lineStrong: p.lineStrong,
      text: p.text,
      textSecondary: p.textSecondary,
      textMuted: p.textMuted,
      accent: p.accent,
      accentStrong: p.accentStrong,
      onAccent: p.onAccent,
      green: p.green,
      amber: p.amber,
      danger: p.danger,
      gitAdded: p.gitAdded,
      gitDeleted: p.gitDeleted,
      syntaxKeyword: p.syntaxKeyword,
      syntaxString: p.syntaxString,
      syntaxNumber: p.syntaxNumber,
      syntaxComment: p.syntaxComment,
      syntaxFunction: p.accentStrong,
      syntaxType: p.syntaxType,
      syntaxProperty: mix(p.syntaxKeyword, p.text, dark ? 0.28 : 0.15),
      syntaxConstant: mix(p.gitConflicted, p.amber, 0.35),
      syntaxTag: p.syntaxTag,
      graphLane1: p.graphLane1,
      graphLane2: p.graphLane2,
      graphLane3: p.graphLane3,
      graphLane4: p.graphLane4,
      graphLane5: p.graphLane5,
      graphLane6: p.graphLane6,
    },
  });
}

function hydrateFromDisk() {
  try {
    const raw = GitCrest.readAppearanceJson();
    if (raw && raw.trim()) {
      const parsed = JSON.parse(raw);
      appearancePreferences.set(parsePreferences(parsed));
    }
  } catch {
    // Keep defaults if appearance.json is missing or corrupted
  }
}

/** Initialize appearance hydration, cross-window sync, and native GPUI palette synchronization. */
export function initAppearance() {
  if (initialized) return;
  initialized = true;

  const params = (host.params ?? {}) as Record<string, unknown>;
  if (params.systemAppearance === "light" || params.systemAppearance === "dark") {
    systemAppearanceBase.set(params.systemAppearance);
  }

  hydrateFromDisk();

  // Secondary windows (DiffWindow, ConflictWindow) re-hydrate when main window changes appearance.
  host.on("appearanceChanged", () => {
    suppressNativeSync = true;
    try {
      hydrateFromDisk();
    } finally {
      suppressNativeSync = false;
    }
  });

  // Push resolved palette + density + code font size to Rust GPUI native views on every change.
  effect(() => {
    const payload = buildNativeSyncPayload();
    if (suppressNativeSync || payload === lastSyncedPayload) return;
    lastSyncedPayload = payload;
    try {
      GitCrest.syncNativeAppearance(payload);
    } catch {
      // Ignore if host command channel is not ready yet
    }
  });
}
