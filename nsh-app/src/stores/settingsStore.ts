// 6. Settings Store — theme, locale, diff viewer preferences, and customizable shortcuts.

import { signal } from "nsh";
import {
  defaultShortcutPreferences,
  shortcutConflict,
  type ShortcutAction,
  type ShortcutPreferences,
} from "../domain/shortcuts";

export type ThemeMode = "dark" | "light";
export type DiffLayoutMode = "split" | "unified";

export const themeMode = signal<ThemeMode>("dark");
export const diffLayout = signal<DiffLayoutMode>("split");
export const fullFileDiffMode = signal(false);
export const ignoreWhitespace = signal(false);
export const collapseUnchanged = signal(true);
export const shortcutPreferences = signal<ShortcutPreferences>({ ...defaultShortcutPreferences });

export function setThemeMode(mode: ThemeMode) {
  themeMode.set(mode);
}

export function cycleThemeMode() {
  themeMode.set(themeMode() === "dark" ? "light" : "dark");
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
