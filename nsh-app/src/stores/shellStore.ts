// 1. Shell Store — global chrome, active page, panels, zoom, command palette, and native host metrics.

import { signal, untracked } from "nsh";
import { GitCrest, type DesktopState } from "../api/native";
import type { MenuActionItem } from "../components/Overlays";

export type ShellPage = "welcome" | "workspace" | "settings";

export type SettingsSectionId =
  | "general"
  | "accounts"
  | "appearance"
  | "languages"
  | "shortcuts"
  | "ai"
  | "automations"
  | "updates";

export const desktopState = signal<DesktopState>(GitCrest.snapshot());
GitCrest.on("change", (next) => desktopState.set(next));

export const activePage = signal<ShellPage>("workspace");
export const settingsSection = signal<SettingsSectionId>("general");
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

export interface FloatingCommitMenuState {
  repoId: string;
  oid: string;
  subject: string;
  x: number;
  y: number;
  windowWidth: number;
  windowHeight: number;
  parentOids?: readonly string[];
  childOids?: readonly string[];
  firstParentParentOids?: readonly string[];
}

export interface PointerPositionEvent {
  pagePosition?: { x: number; y: number };
}

export interface FloatingContextMenuState {
  x: number;
  y: number;
  width?: number;
  items: readonly MenuActionItem[];
}

export interface ToolbarPickerState {
  kind: "branch" | "worktree";
  repoId: string;
}

export const windowBounds = signal<{ width: number; height: number }>({ width: 1240, height: 760 });
export const floatingCommitMenu = signal<FloatingCommitMenuState | null>(null);
export const floatingContextMenu = signal<FloatingContextMenuState | null>(null);
export const toolbarPicker = signal<ToolbarPickerState | null>(null);

export function eventMenuPoint(
  event?: PointerPositionEvent,
  fallbackX = 240,
  fallbackY = 180,
): { x: number; y: number } {
  const pos = event?.pagePosition;
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) && (pos.x > 0 || pos.y > 0)) {
    return { x: pos.x, y: pos.y };
  }
  return { x: fallbackX, y: fallbackY };
}

export function openFloatingCommitMenu(state: FloatingCommitMenuState) {
  floatingContextMenu.set(null);
  toolbarPicker.set(null);
  floatingCommitMenu.set(state);
}

export function closeFloatingCommitMenu() {
  floatingCommitMenu.set(null);
}

export function openFloatingContextMenu(state: FloatingContextMenuState) {
  floatingCommitMenu.set(null);
  floatingContextMenu.set(state);
}

export function closeFloatingContextMenu() {
  floatingContextMenu.set(null);
}

export function openBranchPicker(repoId: string) {
  quickSettingsOpen.set(false);
  newRepoMenuOpen.set(false);
  floatingCommitMenu.set(null);
  floatingContextMenu.set(null);
  toolbarPicker.set({ kind: "branch", repoId });
}

export function openWorktreePicker(repoId: string) {
  quickSettingsOpen.set(false);
  newRepoMenuOpen.set(false);
  floatingCommitMenu.set(null);
  floatingContextMenu.set(null);
  toolbarPicker.set({ kind: "worktree", repoId });
}

export function toggleBranchPicker(repoId: string) {
  const cur = toolbarPicker();
  if (cur?.kind === "branch" && cur.repoId === repoId) {
    floatingContextMenu.set(null);
    toolbarPicker.set(null);
  } else {
    openBranchPicker(repoId);
  }
}

export function toggleWorktreePicker(repoId: string) {
  const cur = toolbarPicker();
  if (cur?.kind === "worktree" && cur.repoId === repoId) {
    floatingContextMenu.set(null);
    toolbarPicker.set(null);
  } else {
    openWorktreePicker(repoId);
  }
}

export function closeToolbarPicker() {
  floatingContextMenu.set(null);
  toolbarPicker.set(null);
}

export function setActivePage(page: ShellPage) {
  quickSettingsOpen.set(false);
  newRepoMenuOpen.set(false);
  floatingCommitMenu.set(null);
  floatingContextMenu.set(null);
  toolbarPicker.set(null);
  activePage.set(page);
}

export function openSettingsSection(section: SettingsSectionId) {
  settingsSection.set(section);
  setActivePage("settings");
}

export function closeTitlebarMenus() {
  quickSettingsOpen.set(false);
  newRepoMenuOpen.set(false);
}

export function dismissPopovers() {
  floatingCommitMenu.set(null);
  floatingContextMenu.set(null);
  toolbarPicker.set(null);
  popoverCloseTick.set(popoverCloseTick() + 1);
}

export function registerOpenPopover() {
  untracked(() => openPopoverCount.set(openPopoverCount() + 1));
}

export function unregisterOpenPopover() {
  untracked(() => openPopoverCount.set(Math.max(0, openPopoverCount() - 1)));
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
