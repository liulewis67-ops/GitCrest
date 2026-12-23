// 1. Shell Store — global chrome, active page, panels, zoom, command palette, and native host metrics.

import { signal } from "nsh";
import { GitCrest, type DesktopState } from "../api/native";

export type ShellPage = "welcome" | "workspace" | "settings";

export const desktopState = signal<DesktopState>(GitCrest.snapshot());
GitCrest.on("change", (next) => desktopState.set(next));

export const activePage = signal<ShellPage>("workspace");
export const commandPaletteOpen = signal(false);
export const quickSettingsOpen = signal(false);
export const newRepoMenuOpen = signal(false);
export const popoverCloseTick = signal(0);
export const openPopoverCount = signal(0);
export const sidebarVisible = signal(true);
export const inspectorVisible = signal(true);
export const focusMode = signal(false);
export const SIDEBAR_WIDTH = { fallback: 300, min: 220, max: 640 } as const;
export const INSPECTOR_WIDTH = { fallback: 320, min: 240, max: 520 } as const;
export const COMMIT_COMPOSER_HEIGHT = {
  collapsed: 132,
  expanded: 220,
  aiMin: 360,
  min: 124,
  max: 520,
  autoExpandThreshold: 172,
  autoCollapseThreshold: 154,
} as const;
export const HISTORY_DIFF_HEIGHT = { fallback: 300, min: 160, max: 640 } as const;

function clampSize(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
}

export const zoomFactor = signal(1.0);
export const leftRailWidth = signal<number>(SIDEBAR_WIDTH.fallback);
export const inspectorWidth = signal<number>(INSPECTOR_WIDTH.fallback);
export const commitDescriptionOpen = signal<boolean>(false);
export const commitComposerCollapsedHeight = signal<number>(COMMIT_COMPOSER_HEIGHT.collapsed);
export const commitComposerExpandedHeight = signal<number>(COMMIT_COMPOSER_HEIGHT.expanded);
export const historyDiffHeight = signal<number>(HISTORY_DIFF_HEIGHT.fallback);

export function setLeftRailWidth(next: number) {
  leftRailWidth.set(clampSize(next, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max, SIDEBAR_WIDTH.fallback));
}

export function setInspectorWidth(next: number) {
  inspectorWidth.set(
    clampSize(next, INSPECTOR_WIDTH.min, INSPECTOR_WIDTH.max, INSPECTOR_WIDTH.fallback),
  );
}

export function setCommitComposerCollapsedHeight(next: number) {
  commitComposerCollapsedHeight.set(
    clampSize(
      next,
      COMMIT_COMPOSER_HEIGHT.min,
      COMMIT_COMPOSER_HEIGHT.max,
      COMMIT_COMPOSER_HEIGHT.collapsed,
    ),
  );
}

export function setCommitComposerExpandedHeight(next: number) {
  commitComposerExpandedHeight.set(
    clampSize(
      next,
      COMMIT_COMPOSER_HEIGHT.min,
      COMMIT_COMPOSER_HEIGHT.max,
      COMMIT_COMPOSER_HEIGHT.expanded,
    ),
  );
}

export function setHistoryDiffHeight(next: number) {
  historyDiffHeight.set(
    clampSize(next, HISTORY_DIFF_HEIGHT.min, HISTORY_DIFF_HEIGHT.max, HISTORY_DIFF_HEIGHT.fallback),
  );
}

export function setActivePage(page: ShellPage) {
  quickSettingsOpen.set(false);
  newRepoMenuOpen.set(false);
  activePage.set(page);
}

export function closeTitlebarMenus() {
  quickSettingsOpen.set(false);
  newRepoMenuOpen.set(false);
}

export function dismissPopovers() {
  popoverCloseTick.set(popoverCloseTick() + 1);
}

export function registerOpenPopover() {
  openPopoverCount.set(openPopoverCount() + 1);
}

export function unregisterOpenPopover() {
  openPopoverCount.set(Math.max(0, openPopoverCount() - 1));
}

export function toggleQuickSettings(force?: boolean) {
  const next = force ?? !quickSettingsOpen();
  newRepoMenuOpen.set(false);
  quickSettingsOpen.set(next);
}

export function toggleNewRepoMenu(force?: boolean) {
  const next = force ?? !newRepoMenuOpen();
  quickSettingsOpen.set(false);
  newRepoMenuOpen.set(next);
}

export function toggleCommandPalette(force?: boolean) {
  commandPaletteOpen.set(force ?? !commandPaletteOpen());
}

export function toggleSidebar() {
  sidebarVisible.set(!sidebarVisible());
}

export function toggleInspector() {
  inspectorVisible.set(!inspectorVisible());
}

export function toggleFocusMode() {
  const next = !focusMode();
  focusMode.set(next);
  sidebarVisible.set(!next);
  inspectorVisible.set(!next);
}

export function adjustZoom(delta: number) {
  const next = Math.min(1.5, Math.max(0.8, Number((zoomFactor() + delta).toFixed(2))));
  zoomFactor.set(next);
}

export function resetZoom() {
  zoomFactor.set(1.0);
}
