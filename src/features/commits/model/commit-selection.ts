import type { CommitFileIntent, CommitRequest, StatusSnapshotResponse } from "../../../api/client";

export type PartialCommitMode = "index" | "workingTree";
type StatusFile = StatusSnapshotResponse["files"][number];
type LegacyCommitSelections = NonNullable<CommitRequest["selections"]>;

export interface RepoCommitSelectionState {
  /**
   * Explicit user overrides per repo-relative path:
   * - `true`: included in commit
   * - `false`: excluded from commit (even when staged in Git)
   *
   * Absent entries default to selected when staged/partial in Git, and unselected when unstaged/untracked.
   */
  overrides: ReadonlyMap<string, boolean>;
  /**
   * For partially-staged files, defaults to `"index"` (preserves explicit staging).
   * Switching a file to `"workingTree"` explicitly includes all working-tree changes.
   */
  partialModes: ReadonlyMap<string, PartialCommitMode>;
}

export const EMPTY_SELECTION_STATE: RepoCommitSelectionState = {
  overrides: new Map(),
  partialModes: new Map(),
};

export function isEligibleForCommitSelection(file: StatusFile): boolean {
  if (file.categories.includes("conflicted")) return false;
  if (file.categories.includes("ignored") && !file.categories.includes("staged")) return false;
  return file.categories.includes("staged") || file.categories.includes("unstaged") || file.categories.includes("untracked");
}

export function isFileStaged(file: StatusFile): boolean {
  return file.categories.includes("staged");
}

export function isFilePartiallyStaged(file: StatusFile): boolean {
  return file.categories.includes("staged") && (file.categories.includes("unstaged") || file.categories.includes("untracked"));
}

export function isFileSelectedForCommit(
  file: StatusFile,
  state: RepoCommitSelectionState,
): boolean {
  if (!isEligibleForCommitSelection(file)) return false;
  const override = state.overrides.get(file.path);
  if (override !== undefined) return override;
  return isFileStaged(file);
}

export function getPartialCommitMode(
  path: string,
  state: RepoCommitSelectionState,
): PartialCommitMode {
  return state.partialModes.get(path) ?? "index";
}

export function toggleFileSelectionState(
  state: RepoCommitSelectionState,
  path: string,
  defaultSelected: boolean,
): RepoCommitSelectionState {
  const currentlySelected = state.overrides.get(path) ?? defaultSelected;
  const nextSelected = !currentlySelected;
  const nextOverrides = new Map(state.overrides);
  if (nextSelected === defaultSelected) {
    nextOverrides.delete(path);
  } else {
    nextOverrides.set(path, nextSelected);
  }
  return { ...state, overrides: nextOverrides };
}

export function toggleGroupSelectionState(
  state: RepoCommitSelectionState,
  entries: ReadonlyArray<{ path: string; defaultSelected: boolean }>,
): RepoCommitSelectionState {
  if (entries.length === 0) return state;
  const allSelected = entries.every(({ path, defaultSelected }) => (state.overrides.get(path) ?? defaultSelected));
  const targetSelected = !allSelected;
  const nextOverrides = new Map(state.overrides);
  for (const { path, defaultSelected } of entries) {
    if (targetSelected === defaultSelected) {
      nextOverrides.delete(path);
    } else {
      nextOverrides.set(path, targetSelected);
    }
  }
  return { ...state, overrides: nextOverrides };
}

export function setPartialCommitModeState(
  state: RepoCommitSelectionState,
  path: string,
  mode: PartialCommitMode,
): RepoCommitSelectionState {
  const nextModes = new Map(state.partialModes);
  if (mode === "index") {
    nextModes.delete(path);
  } else {
    nextModes.set(path, mode);
  }
  // Ensure the file is selected when the user explicitly picks its commit scope.
  const nextOverrides = new Map(state.overrides);
  nextOverrides.set(path, true);
  return { overrides: nextOverrides, partialModes: nextModes };
}

export function clearCommittedPathsFromSelection(
  state: RepoCommitSelectionState,
  committedPaths: readonly string[],
): RepoCommitSelectionState {
  if (committedPaths.length === 0 || (state.overrides.size === 0 && state.partialModes.size === 0)) {
    return state;
  }
  let overridesChanged = false;
  let modesChanged = false;
  const nextOverrides = new Map(state.overrides);
  const nextModes = new Map(state.partialModes);
  for (const path of committedPaths) {
    if (nextOverrides.delete(path)) overridesChanged = true;
    if (nextModes.delete(path)) modesChanged = true;
  }
  if (!overridesChanged && !modesChanged) return state;
  return {
    overrides: overridesChanged ? nextOverrides : state.overrides,
    partialModes: modesChanged ? nextModes : state.partialModes,
  };
}

/**
 * Resolves the authoritative frontend commit file intent list purely from local status + local selection state.
 * Never makes any network or IPC calls.
 */
export function resolveCommitFileIntents(
  snapshot: StatusSnapshotResponse | undefined,
  state: RepoCommitSelectionState,
  hunkSelections: LegacyCommitSelections = [],
): CommitFileIntent[] {
  if (!snapshot) return [];
  const hunkByPath = new Map(hunkSelections.map((item) => [item.path, item]));
  const intents: CommitFileIntent[] = [];

  for (const file of snapshot.files) {
    if (!isEligibleForCommitSelection(file)) continue;
    const hunk = hunkByPath.get(file.path);
    if (hunk) {
      if (isFileStaged(file)) {
        intents.push({
          path: file.path,
          source: "index",
          kind: "hunks",
          revision: hunk.revision,
          selections: hunk.selections,
        });
      }
      continue;
    }

    if (!isFileSelectedForCommit(file, state)) continue;

    const staged = isFileStaged(file);
    const partial = isFilePartiallyStaged(file);
    const source: "index" | "workingTree" = partial
      ? getPartialCommitMode(file.path, state)
      : staged
        ? "index"
        : "workingTree";

    intents.push({
      path: file.path,
      source,
      kind: "whole",
    });
  }

  return intents;
}
