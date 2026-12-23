// 6. Settings Store — theme, locale, diff viewer preferences, and customizable shortcuts.

import { signal } from "nsh";
import { GitCrest } from "../api/native";
import {
  defaultShortcutPreferences,
  shortcutConflict,
  type ShortcutAction,
  type ShortcutPreferences,
} from "../domain/shortcuts";
import { resolvedBase, setAppearanceMode } from "../theme/appearanceStore";

export type ThemeMode = "dark" | "light";
export type DiffLayoutMode = "split" | "unified";

/** Backward-compatible reactive getter returning the resolved theme base (`"dark"` | `"light"`). */
export function themeMode(): ThemeMode {
  return resolvedBase();
}
export const diffLayout = signal<DiffLayoutMode>("split");
export const fullFileDiffMode = signal(false);
export const ignoreWhitespace = signal(false);
export const collapseUnchanged = signal(true);
export const externalEditor = signal("code");
export const externalTerminal = signal("wt");
export const taskRetentionDays = signal(14);
export const shortcutPreferences = signal<ShortcutPreferences>({ ...defaultShortcutPreferences });
export const aiConfigured = signal(false);

export async function refreshAiConfigured(): Promise<boolean> {
  try {
    const cfg = await GitCrest.getAiSettings();
    const enabled = Boolean(
      cfg &&
        Array.isArray(cfg.providers) &&
        cfg.providers.length > 0 &&
        cfg.activeProviderId &&
        cfg.providers.some((p) => p.id === cfg.activeProviderId),
    );
    aiConfigured.set(enabled);
    return enabled;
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
