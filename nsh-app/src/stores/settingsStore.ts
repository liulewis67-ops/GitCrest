// 6. Settings Store — theme, locale, diff viewer preferences, customizable shortcuts,
// and versioned `preferences.json` persistence (with unknown-field forward compatibility).

import { effect, host, signal } from "nsh";
import { GitCrest } from "../api/native";
import { localeSignal, setLocale, type Locale } from "../domain/i18n";
import {
  defaultShortcutPreferences,
  shortcutConflict,
  type ShortcutAction,
  type ShortcutPreferences,
} from "../domain/shortcuts";
import { resolvedBase, setAppearanceMode } from "../theme/appearanceStore";
import {
  historyDiffHeight,
  inspectorVisible,
  inspectorWidth,
  leftRailWidth,
  setHistoryDiffHeight,
  setInspectorWidth,
  setLeftRailWidth,
  sidebarVisible,
} from "./shellStore";

export type ThemeMode = "dark" | "light";
export type DiffLayoutMode = "split" | "unified";
export type HostPlatform = "windows" | "macos" | "linux";
export type BranchChangePolicy = "ask" | "keep" | "carry";

export const BACKGROUND_FETCH_INTERVALS = [2, 5, 10, 15, 30] as const;

export const PREFERENCES_SCHEMA_VERSION = 1;

export function hostPlatform(): HostPlatform {
  const raw = ((host.params ?? {}) as Record<string, unknown>).platform;
  if (raw === "macos" || raw === "linux" || raw === "windows") return raw;
  return "windows";
}

export function isMacPlatform(): boolean {
  return hostPlatform() === "macos";
}

function defaultExternalTerminal(): string {
  const plat = hostPlatform();
  if (plat === "macos") return "Terminal";
  if (plat === "linux") return "x-terminal-emulator";
  return "wt";
}

/** Backward-compatible reactive getter returning the resolved theme base (`"dark"` | `"light"`). */
export function themeMode(): ThemeMode {
  return resolvedBase();
}
export const diffLayout = signal<DiffLayoutMode>("split");
export const fullFileDiffMode = signal(false);
export const ignoreWhitespace = signal(false);
export const collapseUnchanged = signal(true);
export const externalEditor = signal("code");
export const externalTerminal = signal(defaultExternalTerminal());
export const branchChangePolicy = signal<BranchChangePolicy>("carry");
export const backgroundFetchEnabled = signal(false);
export const automaticUpdates = signal(true);
export const backgroundFetchIntervalMinutes = signal(5);
export const backgroundFetchDisabledRepos = signal<string[]>([]);
export const notificationsEnabled = signal(true);
export const taskRetentionDays = signal(15);
export const shortcutPreferences = signal<ShortcutPreferences>({ ...defaultShortcutPreferences });
export const aiConfigured = signal(false);

let preferencesInitialized = false;
let suppressPreferencesSave = false;
let preferencesSchemaTooNew = false;
let preservedPreferenceExtras: Record<string, unknown> = {};
let savePrefsTimer: ReturnType<typeof setTimeout> | undefined;

const KNOWN_PREF_KEYS = new Set([
  "schemaVersion",
  "locale",
  "diffLayout",
  "fullFileDiffMode",
  "ignoreWhitespace",
  "collapseUnchanged",
  "externalEditor",
  "externalTerminal",
  "branchChangePolicy",
  "backgroundFetchEnabled",
  "automaticUpdates",
  "backgroundFetchIntervalMinutes",
  "backgroundFetchDisabledRepos",
  "notificationsEnabled",
  "shortcuts",
  "leftRailWidth",
  "inspectorWidth",
  "historyDiffHeight",
  "sidebarVisible",
  "inspectorVisible",
]);

function hydratePreferencesFromDisk() {
  suppressPreferencesSave = true;
  try {
    const raw = GitCrest.readPreferencesJson();
    if (!raw || !raw.trim()) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    const src = parsed as Record<string, unknown>;
    const ver = typeof src.schemaVersion === "number" ? src.schemaVersion : 1;
    preferencesSchemaTooNew = ver > PREFERENCES_SCHEMA_VERSION;

    const extras: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
      if (!KNOWN_PREF_KEYS.has(k)) extras[k] = v;
    }
    preservedPreferenceExtras = extras;

    if (src.locale === "en" || src.locale === "zh") {
      localeSignal.set(src.locale);
    }
    if (src.diffLayout === "split" || src.diffLayout === "unified") {
      diffLayout.set(src.diffLayout);
    }
    if (typeof src.fullFileDiffMode === "boolean") {
      fullFileDiffMode.set(src.fullFileDiffMode);
    }
    if (typeof src.ignoreWhitespace === "boolean") {
      ignoreWhitespace.set(src.ignoreWhitespace);
    }
    if (typeof src.collapseUnchanged === "boolean") {
      collapseUnchanged.set(src.collapseUnchanged);
    }
    if (typeof src.externalEditor === "string" && src.externalEditor.trim()) {
      externalEditor.set(src.externalEditor.trim());
    }
    if (typeof src.externalTerminal === "string" && src.externalTerminal.trim()) {
      externalTerminal.set(src.externalTerminal.trim());
    }
    if (
      src.branchChangePolicy === "ask" ||
      src.branchChangePolicy === "keep" ||
      src.branchChangePolicy === "carry"
    ) {
      branchChangePolicy.set(src.branchChangePolicy);
    }
    if (typeof src.backgroundFetchEnabled === "boolean") {
      backgroundFetchEnabled.set(src.backgroundFetchEnabled);
    }
    if (typeof src.automaticUpdates === "boolean") automaticUpdates.set(src.automaticUpdates);
    if (
      typeof src.backgroundFetchIntervalMinutes === "number" &&
      BACKGROUND_FETCH_INTERVALS.includes(
        src.backgroundFetchIntervalMinutes as (typeof BACKGROUND_FETCH_INTERVALS)[number],
      )
    ) {
      backgroundFetchIntervalMinutes.set(src.backgroundFetchIntervalMinutes);
    }
    if (Array.isArray(src.backgroundFetchDisabledRepos)) {
      backgroundFetchDisabledRepos.set(
        src.backgroundFetchDisabledRepos.filter((v): v is string => typeof v === "string" && v.length > 0),
      );
    }
    if (typeof src.notificationsEnabled === "boolean") {
      notificationsEnabled.set(src.notificationsEnabled);
    }
    if (src.shortcuts && typeof src.shortcuts === "object") {
      const merged = { ...defaultShortcutPreferences };
      for (const [k, v] of Object.entries(src.shortcuts as Record<string, unknown>)) {
        if (k in merged && typeof v === "string" && v.trim()) {
          merged[k as ShortcutAction] = v.trim();
        }
      }
      shortcutPreferences.set(merged);
    }
    if (typeof src.leftRailWidth === "number") setLeftRailWidth(src.leftRailWidth);
    if (typeof src.inspectorWidth === "number") setInspectorWidth(src.inspectorWidth);
    if (typeof src.historyDiffHeight === "number") setHistoryDiffHeight(src.historyDiffHeight);
    if (typeof src.sidebarVisible === "boolean") sidebarVisible.set(src.sidebarVisible);
    if (typeof src.inspectorVisible === "boolean") inspectorVisible.set(src.inspectorVisible);
  } catch {
    // Keep clean defaults if preferences.json is missing or corrupt.
  } finally {
    suppressPreferencesSave = false;
  }
}

function schedulePersistPreferences() {
  if (suppressPreferencesSave || preferencesSchemaTooNew) return;
  const params = (host.params ?? {}) as Record<string, unknown>;
  // Only the main window owns writes to preferences.json to avoid cross-window races.
  if (params.role && params.role !== "main") return;
  if (savePrefsTimer !== undefined) clearTimeout(savePrefsTimer);
  savePrefsTimer = setTimeout(() => {
    savePrefsTimer = undefined;
    try {
      const payload = {
        ...preservedPreferenceExtras,
        schemaVersion: PREFERENCES_SCHEMA_VERSION,
        locale: localeSignal(),
        diffLayout: diffLayout(),
        fullFileDiffMode: fullFileDiffMode(),
        ignoreWhitespace: ignoreWhitespace(),
        collapseUnchanged: collapseUnchanged(),
        externalEditor: externalEditor(),
        externalTerminal: externalTerminal(),
        branchChangePolicy: branchChangePolicy(),
        backgroundFetchEnabled: backgroundFetchEnabled(),
        automaticUpdates: automaticUpdates(),
        backgroundFetchIntervalMinutes: backgroundFetchIntervalMinutes(),
        backgroundFetchDisabledRepos: backgroundFetchDisabledRepos(),
        notificationsEnabled: notificationsEnabled(),
        shortcuts: shortcutPreferences(),
        leftRailWidth: leftRailWidth(),
        inspectorWidth: inspectorWidth(),
        historyDiffHeight: historyDiffHeight(),
        sidebarVisible: sidebarVisible(),
        inspectorVisible: inspectorVisible(),
      };
      GitCrest.writePreferencesJson(JSON.stringify(payload, null, 2));
    } catch {
      // Ignore write errors before native bridge initialization.
    }
  }, 150);
}

export async function refreshTaskRetentionDays(): Promise<number> {
  try {
    const days = await GitCrest.getTaskRetentionDays();
    if (Number.isFinite(days) && days >= 1) {
      taskRetentionDays.set(days);
    }
    return taskRetentionDays();
  } catch {
    return taskRetentionDays();
  }
}

export async function saveTaskRetentionDays(days: number): Promise<number> {
  const clamped = Math.max(1, Math.min(365, Math.round(days)));
  taskRetentionDays.set(clamped);
  try {
    const persisted = await GitCrest.setTaskRetentionDays(clamped);
    taskRetentionDays.set(persisted);
    return persisted;
  } catch {
    return clamped;
  }
}

/** Initialize versioned preferences hydration, SQLite task retention sync, and cross-window locale sync. */
export function initPreferences() {
  if (preferencesInitialized) return;
  preferencesInitialized = true;

  hydratePreferencesFromDisk();

  // Secondary windows listen for live locale broadcasts from the main window.
  host.on("localeChanged", (payload: unknown) => {
    const next = (payload as { locale?: unknown } | null)?.locale;
    if (next === "en" || next === "zh") {
      suppressPreferencesSave = true;
      try {
        setLocale(next as Locale);
      } finally {
        suppressPreferencesSave = false;
      }
    }
  });

  const params = (host.params ?? {}) as Record<string, unknown>;
  if (!params.role || params.role === "main") {
    void refreshTaskRetentionDays();
    effect(() => {
      // Track all persisted preference signals.
      localeSignal();
      diffLayout();
      fullFileDiffMode();
      ignoreWhitespace();
      collapseUnchanged();
      externalEditor();
      externalTerminal();
      branchChangePolicy();
      backgroundFetchEnabled();
      automaticUpdates();
      backgroundFetchIntervalMinutes();
      backgroundFetchDisabledRepos();
      notificationsEnabled();
      shortcutPreferences();
      leftRailWidth();
      inspectorWidth();
      historyDiffHeight();
      sidebarVisible();
      inspectorVisible();
      schedulePersistPreferences();
    });
  }
}

export function isBackgroundFetchEnabledForRepo(repoId: string): boolean {
  if (!backgroundFetchEnabled() || !repoId) return false;
  return !backgroundFetchDisabledRepos().includes(repoId);
}

export function setBackgroundFetchForRepo(repoId: string, enabled: boolean) {
  if (!repoId) return;
  const cur = backgroundFetchDisabledRepos();
  if (enabled) {
    backgroundFetchDisabledRepos.set(cur.filter((id) => id !== repoId));
  } else if (!cur.includes(repoId)) {
    backgroundFetchDisabledRepos.set([...cur, repoId]);
  }
}

export function openPathInExternalEditor(targetPath: string): boolean {
  const cmd = externalEditor().trim() || "code";
  if (!targetPath.trim()) return false;
  return GitCrest.openInExternalTool(cmd, targetPath);
}

export function openPathInExternalTerminal(targetPath: string): boolean {
  const cmd = externalTerminal().trim() || defaultExternalTerminal();
  if (!targetPath.trim()) return false;
  return GitCrest.openInExternalTool(cmd, targetPath);
}

export async function refreshAiConfigured(): Promise<boolean> {
  try {
    const enabled = await GitCrest.isAiConfigured();
    aiConfigured.set(Boolean(enabled));
    return Boolean(enabled);
  } catch {
    aiConfigured.set(false);
    return false;
  }
}

export function setThemeMode(mode: ThemeMode) {
  setAppearanceMode(mode);
}

export function cycleThemeMode() {
  setAppearanceMode(resolvedBase() === "dark" ? "light" : "dark");
}

export function toggleDiffLayout() {
  diffLayout.set(diffLayout() === "split" ? "unified" : "split");
}

export function setDiffLayout(layout: DiffLayoutMode) {
  diffLayout.set(layout);
}

export function toggleFullFileDiffMode() {
  fullFileDiffMode.set(!fullFileDiffMode());
}

export function toggleIgnoreWhitespace() {
  ignoreWhitespace.set(!ignoreWhitespace());
}

export function toggleCollapseUnchanged() {
  collapseUnchanged.set(!collapseUnchanged());
}

export function updateShortcutBinding(action: ShortcutAction, binding: string): string | undefined {
  const conflict = shortcutConflict(action, binding, shortcutPreferences());
  if (conflict) return conflict;
  shortcutPreferences.set({ ...shortcutPreferences(), [action]: binding });
  return undefined;
}

export function resetShortcutBindings() {
  shortcutPreferences.set({ ...defaultShortcutPreferences });
}
