import { useCallback, useRef } from "react";
import type { BranchSnapshotResponse, RemoteSnapshotResponse, RepositoryResponse, StatusSnapshotResponse, TaskSnapshotResponse } from "../../api/client";
import type { DisplayError } from "../../shared/i18n/api-errors";
import type { DiffViewPreferences } from "../../features/diff";
import type { ShortcutPreferences, Theme } from "../../features/settings";
import type { WorkspaceMode, WorkspaceSession } from "../../features/repositories";
import type { AppPage } from "../layouts/AppTitlebar";
import type { CommitPanelTab } from "../../pages/workspace/CommitPanel";

/**
 * Returns a referentially stable callback that always invokes the latest implementation.
 * Intended for infrequent UI action handlers passed across `React.memo` boundaries
 * without turning every handler into a wide-dependency `useCallback`.
 */
export function useStableCallback<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: Args) => ref.current(...args), []);
}

export interface ConnectionDomain {
  connected: boolean;
  connectionState: string;
  status: string;
  version: string;
}

export interface RepositoryDomain {
  repositories: RepositoryResponse[];
  selectedRepository?: RepositoryResponse;
  repositoryReadable: boolean;
  repositoryReadError?: DisplayError;
  repositoryReadErrors: Record<string, DisplayError>;
  activeStatus?: StatusSnapshotResponse;
  activeStatusError?: DisplayError;
  activeStatusLoading: boolean;
  activeBranches?: BranchSnapshotResponse;
  hasBranchSnapshot: boolean;
  activeBranchError?: DisplayError;
  activeBranchesLoading: boolean;
  orderedBranches: BranchSnapshotResponse["branches"];
  activeRemotes?: RemoteSnapshotResponse;
  activeRemoteError?: DisplayError;
  activeRemotesLoading: boolean;
}

export interface WorkspaceDomain {
  page: AppPage;
  mode: WorkspaceMode;
  workspaceSession: WorkspaceSession;
  sidebarVisible: boolean;
  inspectorVisible: boolean;
  inspectorOverlay: boolean;
  focusMode: boolean;
  commitPanelTab: CommitPanelTab;
  sidebarWidth: number;
  detailsWidth: number;
  historyGraphHeight: number;
  commitFilesWidth: number;
  selectedCommit?: string;
}

export interface TaskDomain {
  tasks: TaskSnapshotResponse[];
  activeTaskCount: number;
  hasActiveRepositoryTask: boolean;
  hasActiveStagingTask: boolean;
  tasksOpen: boolean;
  tasksError: DisplayError;
  taskActionId: string;
}

export interface AppearanceDomain {
  shortcuts: ShortcutPreferences;
  theme: Theme;
  isMacPlatform: boolean;
  diffViewPreferences: DiffViewPreferences;
}

export interface AppDomains {
  connection: ConnectionDomain;
  repository: RepositoryDomain;
  workspace: WorkspaceDomain;
  task: TaskDomain;
  appearance: AppearanceDomain;
}
