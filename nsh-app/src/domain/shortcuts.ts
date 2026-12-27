// Pure TS shortcut definitions, validation, display formatting, and command palette matching.

import { host } from "nsh";
import { t, type MessageKey } from "./i18n";

export const shortcutActions = [
  { id: "commandPalette", labelKey: "sc.commandPalette" as MessageKey, defaultBinding: "Mod+K" },
  { id: "openRepository", labelKey: "sc.openRepository" as MessageKey, defaultBinding: "Mod+O" },
  { id: "cloneRepository", labelKey: "sc.cloneRepository" as MessageKey, defaultBinding: "Mod+Shift+O" },
  { id: "initializeRepository", labelKey: "sc.initializeRepository" as MessageKey, defaultBinding: "Mod+N" },
  { id: "commit", labelKey: "sc.commit" as MessageKey, defaultBinding: "Mod+Enter" },
  { id: "commitAndPush", labelKey: "sc.commitAndPush" as MessageKey, defaultBinding: "Mod+Shift+Enter" },
  { id: "stageAll", labelKey: "sc.stageAll" as MessageKey, defaultBinding: "Mod+Shift+A" },
  { id: "undoRecentOperation", labelKey: "sc.undoRecentOperation" as MessageKey, defaultBinding: "Mod+Z" },
  { id: "fetch", labelKey: "sc.fetch" as MessageKey, defaultBinding: "Mod+Shift+F" },
  { id: "push", labelKey: "sc.push" as MessageKey, defaultBinding: "Mod+Shift+P" },
  { id: "pull", labelKey: "sc.pull" as MessageKey, defaultBinding: "Mod+Shift+L" },
  { id: "refreshStatus", labelKey: "sc.refreshStatus" as MessageKey, defaultBinding: "Mod+R" },
  { id: "openDiff", labelKey: "sc.openDiff" as MessageKey, defaultBinding: "Mod+D" },
  { id: "toggleDiffView", labelKey: "sc.toggleDiffView" as MessageKey, defaultBinding: "Mod+\\" },
  { id: "searchCommits", labelKey: "sc.searchCommits" as MessageKey, defaultBinding: "Mod+F" },
  { id: "shelve", labelKey: "sc.shelve" as MessageKey, defaultBinding: "Mod+Shift+S" },
  { id: "settings", labelKey: "sc.settings" as MessageKey, defaultBinding: "Mod+," },
  { id: "rebase", labelKey: "sc.rebase" as MessageKey, defaultBinding: "Mod+I" },
  { id: "branchSwitcher", labelKey: "sc.branchSwitcher" as MessageKey, defaultBinding: "Mod+B" },
  { id: "cherryPick", labelKey: "sc.cherryPick" as MessageKey, defaultBinding: "Mod+Shift+C" },
  { id: "createTag", labelKey: "sc.createTag" as MessageKey, defaultBinding: "Mod+T" },
  { id: "aiCommitMessage", labelKey: "sc.aiCommitMessage" as MessageKey, defaultBinding: "Mod+G" },
  { id: "viewChanges", labelKey: "sc.viewChanges" as MessageKey, defaultBinding: "Mod+1" },
  { id: "viewHistory", labelKey: "sc.viewHistory" as MessageKey, defaultBinding: "Mod+2" },
  { id: "toggleSidebar", labelKey: "sc.toggleSidebar" as MessageKey, defaultBinding: "Mod+Shift+B" },
  { id: "toggleInspector", labelKey: "sc.toggleInspector" as MessageKey, defaultBinding: "Mod+Shift+D" },
  { id: "focusMode", labelKey: "sc.focusMode" as MessageKey, defaultBinding: "Mod+Shift+M" },
  { id: "zoomIn", labelKey: "sc.zoomIn" as MessageKey, defaultBinding: "Mod+=" },
  { id: "zoomOut", labelKey: "sc.zoomOut" as MessageKey, defaultBinding: "Mod+-" },
  { id: "zoomReset", labelKey: "sc.zoomReset" as MessageKey, defaultBinding: "Mod+0" },
] as const;

export type ShortcutAction = (typeof shortcutActions)[number]["id"];
export type ShortcutPreferences = Record<ShortcutAction, string>;

export const shortcutGroups: ReadonlyArray<{
  id: "navigation" | "repositories" | "changes" | "commits" | "display";
  actions: readonly ShortcutAction[];
}> = [
  {
    id: "navigation",
    actions: [
      "commandPalette",
      "viewChanges",
      "viewHistory",
      "searchCommits",
      "toggleSidebar",
      "toggleInspector",
      "focusMode",
      "settings",
    ],
  },
  {
    id: "repositories",
    actions: [
      "openRepository",
      "cloneRepository",
      "initializeRepository",
      "branchSwitcher",
      "refreshStatus",
      "fetch",
      "pull",
      "push",
    ],
  },
  {
    id: "changes",
    actions: ["stageAll", "openDiff", "toggleDiffView", "shelve", "undoRecentOperation"],
  },
  {
    id: "commits",
    actions: ["commit", "commitAndPush", "rebase", "cherryPick", "createTag", "aiCommitMessage"],
  },
  { id: "display", actions: ["zoomIn", "zoomOut", "zoomReset"] },
];

export const defaultShortcutPreferences: ShortcutPreferences = Object.fromEntries(
  shortcutActions.map(({ id, defaultBinding }) => [id, defaultBinding]),
) as ShortcutPreferences;

const reservedBindings = new Set(["Mod+Q", "Mod+W", "Alt+F4", "Escape"]);

export function normalizeShortcutKey(key: string): string | undefined {
  if (key === "Enter") return "Enter";
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  if (["Escape", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown"].includes(key)) {
    return key;
  }
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) return key;
  return undefined;
}

export function isValidBinding(binding: string): boolean {
  const parts = binding.split("+");
  if (parts.length < 2 || parts[0] !== "Mod") return false;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(1, -1);
  const normalizedKey = key ? normalizeShortcutKey(key) : undefined;
  const validModifiers =
    modifiers.length === 0 ||
    (modifiers.length === 1 && (modifiers[0] === "Alt" || modifiers[0] === "Shift")) ||
    (modifiers.length === 2 && modifiers[0] === "Alt" && modifiers[1] === "Shift");
  return Boolean(normalizedKey === key && validModifiers);
}

export function shortcutConflict(
  action: ShortcutAction,
  binding: string,
  preferences: ShortcutPreferences,
): string | undefined {
  if (!isValidBinding(binding)) return t("sc.invalid");
  if (reservedBindings.has(binding)) return t("sc.reserved");
  const other = shortcutActions.find(({ id }) => id !== action && preferences[id] === binding);
  return other ? t("sc.assigned", { label: t(other.labelKey) }) : undefined;
}

function defaultIsMac(): boolean {
  return ((host.params ?? {}) as Record<string, unknown>).platform === "macos";
}

export function displayShortcut(binding: string, isMac = defaultIsMac()): string {
  const labels = binding.split("+").map((part) => {
    if (part === "Mod") return isMac ? "⌘" : "Ctrl";
    if (part === "Shift") return isMac ? "⇧" : "Shift";
    if (part === "Alt") return isMac ? "⌥" : "Alt";
    if (part === "Enter") return "↵";
    return part;
  });
  return isMac ? labels.join("") : labels.join("+");
}

export interface PaletteCommand {
  id: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  disabled?: boolean;
  keywords?: readonly string[];
  run: () => void;
}

export function filterPaletteCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [...commands];
  const terms = trimmed.split(/\s+/);
  return commands.filter((cmd) => {
    const haystack = [cmd.title, cmd.subtitle ?? "", ...(cmd.keywords ?? [])]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
