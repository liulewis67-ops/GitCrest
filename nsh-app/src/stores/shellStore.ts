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
export const zoomFactor = signal(1.0);
export const leftRailWidth = signal(280);
export const inspectorWidth = signal(340);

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
