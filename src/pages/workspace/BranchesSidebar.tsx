import { compareBranchActivity } from "../../shared/lib/branch-order";
import { Icon as UiIcon } from "../../shared/ui/Icon";
import { ErrorMessage } from "../../shared/ui/ErrorMessage";
import { type DisplayError } from "../../shared/i18n/api-errors";
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { BranchSnapshotResponse, GitCrestApiClient, RemoteSnapshotResponse, RepositoryResponse, TaskSnapshotResponse } from "../../api/client";
import { loadRemoteManager } from "../../features/remotes";
import { BranchRowMenu, BranchSyncBadge, WorktreeList, useBranchMenuItems } from "../../features/branches";
import { TagList } from "../../features/history";
import { displayShortcut, type ShortcutPreferences } from "../../features/settings";
import { useI18n } from "../../shared/i18n";
import { computeVirtualWindow } from "../../shared/lib/virtual-window";
import { ContextMenu } from "../../shared/ui/ContextMenu";

const RemoteManager = lazy(() => loadRemoteManager().then(({ RemoteManager }) => ({ default: RemoteManager })));
const VIRTUALIZE_BRANCH_THRESHOLD = 120;
const BRANCH_ROW_HEIGHT = 28;
const BRANCH_OVERSCAN = 12;

type Branch = BranchSnapshotResponse["branches"][number];

function Glyph({ name }: { name: "local" | "remote" | "chevron" }) {
  const paths = {
    local: <><circle cx="5" cy="4" r="1.5" /><circle cx="5" cy="12" r="1.5" /><circle cx="11" cy="5.5" r="1.5" /><path d="M5 5.5v5M11 7c0 2.5-6 1.5-6 3.5" /></>,
    remote: <path d="M4.5 12.5h7a3 3 0 0 0 .4-5.97A4 4 0 0 0 4.2 7.6 2.5 2.5 0 0 0 4.5 12.5Z" />,
    chevron: <path d="m6 4 4 4-4 4" />,
  };
  return <svg className={`branchGlyph-${name}`} viewBox="0 0 16 16" aria-hidden="true">{paths[name]}</svg>;
}

type BranchMenu = { branch: Branch; x: number; y: number; anchor: HTMLElement };

interface BranchesSidebarProps {
  repository: RepositoryResponse;
  api?: GitCrestApiClient;
  branches?: BranchSnapshotResponse;
  orderedBranches: Branch[];
  branchError?: DisplayError;
  branchesLoading: boolean;
  remotes?: RemoteSnapshotResponse;
  remoteError?: DisplayError;
  remotesLoading: boolean;
  remoteActionBusy: boolean;
  remoteDisabledReason: string;
  connected: boolean;
  hasActiveRepositoryTask: boolean;
  historyRefreshKey: number;
  shortcuts: ShortcutPreferences;
  isMacPlatform: boolean;
  /** Full ref name of the branch whose history the commit graph shows. */
  selectedBranch?: string;
  /** The commit selected in History, marked in the tag list when a tag points at it. */
  selectedCommit?: string;
  onSelectCommit?: (oid: string) => void;
  /** Starts a tag on the selected commit, or on HEAD; offered from the empty tag list. */
  onCreateTag?: () => void;
  /** A tag push or remote tag delete started as a background task. */
  onTagTaskStarted?: (task: TaskSnapshotResponse) => void;
  onSelectBranch: (branch: Branch) => void;
  onManageAccounts: (hosts: string[]) => void;
  onRefreshBranches: (repoId: string) => void;
  onOpenBranchSwitcher: () => void;
  onDeleteRemoteBranch: (branchRef: string) => void;
  onSwitchBranch: (name: string) => void;
  /** Checks a remote branch out as a local branch that tracks it. */
  onCheckoutRemoteBranch: (name: string) => void;
  onMergeBranch: (oid: string, name: string, review?: boolean) => void;
  onRebaseOnto: (oid: string) => void;
  onCreateBranchFrom: (oid: string) => void;
  onCopyBranchName: (name: string) => void;
  /** Opens the comparison with this branch or tag as its base. Comparing only reads, so it stays available while a task runs. */
  onCompareRef?: (name: string) => void;
  /** Runs a pipeline rule for the branch's pushed commit; offered for local branches. */
  onRunPipeline?: (branch: { name: string; oid: string }) => void;
  /** Open the Push and Pull dialogs for the current branch; the arrows on its row call them. */
  onOpenPushDialog?: () => void;
  onOpenPullDialog?: () => void;
  pushDisabledReason?: string;
  pullDisabledReason?: string;
  onOpenWorktree: (path: string) => void;
  onNewWorktreeForBranch: (name: string, fromRemote: boolean) => void;
  /** Starts a new branch at `oid` checked out in a new worktree, for a branch that is already checked out somewhere. */
  onNewWorktreeFrom: (oid: string, label: string) => void;
  /** Asks to remove a linked worktree; the caller confirms first. */
  onRemoveWorktree: (path: string) => void;
  onRevealPath?: (path: string) => void;
  onWorktreePruneStarted: (task: TaskSnapshotResponse) => void;
  onManageBranch: (name: string, mode: "rename" | "delete") => void;
  onToggleBranchFavorite: (fullName: string, favorite: boolean) => void;
  onRefreshRemotes: (repoId: string) => void;
  onAddRemote: (name: string, url: string) => void;
  onSetRemoteUrl: (name: string, url: string) => void;
  onDeleteRemote: (name: string) => void;
  onSetDefaultRemote: (name: string | null) => void;
  onSetBranchUpstream: (localBranch: string, remoteName: string, remoteBranch: string) => void;
  onOpenWebUrl?: (url: string) => void;
}

/** Branch browser for the Branches view: filterable local and remote branches, worktrees, and remotes. */
export const BranchesSidebar = memo(function BranchesSidebar(props: BranchesSidebarProps) {
  const { t } = useI18n();
  const {
    repository, api, branches, orderedBranches, branchError, branchesLoading, remotes, remoteError, remotesLoading,
    remoteActionBusy, remoteDisabledReason, connected, hasActiveRepositoryTask, historyRefreshKey, shortcuts, isMacPlatform,
    selectedBranch, selectedCommit, onSelectCommit, onCreateTag, onTagTaskStarted, onSelectBranch, onManageAccounts, onRefreshBranches, onOpenBranchSwitcher, onDeleteRemoteBranch, onSwitchBranch,
    onMergeBranch, onCompareRef, onOpenPushDialog, onOpenPullDialog, pushDisabledReason, pullDisabledReason, onOpenWorktree,
    onNewWorktreeForBranch, onNewWorktreeFrom, onRemoveWorktree, onRevealPath, onWorktreePruneStarted, onManageBranch, onToggleBranchFavorite, onRefreshRemotes, onAddRemote,
    onSetRemoteUrl, onDeleteRemote, onSetDefaultRemote, onSetBranchUpstream, onOpenWebUrl,
  } = props;
  const [query, setQuery] = useState("");
  const [branchMenu, setBranchMenu] = useState<BranchMenu>();
  const [localGroupOpen, setLocalGroupOpen] = useState(true);
  const [remoteGroupOpen, setRemoteGroupOpen] = useState(true);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [scrollViewport, setScrollViewport] = useState({ top: 0, height: 480 });
  const scrollWindowRef = useRef({ first: 0, height: 480 });
  const hasSnapshot = Boolean(branches && Array.isArray(branches.branches));
  const needle = query.trim().toLowerCase();
  // A remote's symbolic HEAD only points at one of its branches; it is not a branch of its own.
  const listedBranches = useMemo(
    () => orderedBranches.filter((branch) => !(branch.kind === "remote" && branch.fullName.endsWith("/HEAD"))).sort(compareBranchActivity),
    [orderedBranches],
  );
  const matching = useMemo(
    () => (needle ? listedBranches.filter((branch) => branch.fullName.toLowerCase().includes(needle)) : listedBranches),
    [listedBranches, needle],
  );
  const localBranches = useMemo(() => matching.filter((branch) => branch.kind === "local"), [matching]);
  const remoteBranches = useMemo(() => matching.filter((branch) => branch.kind === "remote"), [matching]);
  const blocked = !connected || repository.availability !== "available" || hasActiveRepositoryTask;
  const branchMenuItems = useBranchMenuItems({ ...props, blocked });
  // A filter shows every match, whatever the groups' fold state.
  const showLocal = localGroupOpen || Boolean(needle);
  const showRemote = remoteGroupOpen || Boolean(needle);
  const visibleRows = useMemo(
    () => [...(showLocal ? localBranches : []), ...(showRemote ? remoteBranches : [])],
    [localBranches, remoteBranches, showLocal, showRemote],
  );
  const virtualizeBranches = visibleRows.length > VIRTUALIZE_BRANCH_THRESHOLD;

  useEffect(() => {
    const node = scrollContainerRef.current;
    if (!node || !virtualizeBranches || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const nextHeight = entry.contentRect.height || 480;
      if (nextHeight !== scrollWindowRef.current.height) {
        scrollWindowRef.current = { ...scrollWindowRef.current, height: nextHeight };
        setScrollViewport((current) => ({ ...current, height: nextHeight }));
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [virtualizeBranches]);

  const virtualBranchItems = useMemo(() => {
    if (!virtualizeBranches) return [];
    const items: Array<
      | { kind: "group"; id: "local" | "remote"; count: number; open: boolean }
      | { kind: "branch"; branch: Branch }
    > = [];
    if (localBranches.length > 0) {
      items.push({ kind: "group", id: "local", count: localBranches.length, open: showLocal });
      if (showLocal) {
        for (const branch of localBranches) items.push({ kind: "branch", branch });
      }
    }
    if (remoteBranches.length > 0) {
      items.push({ kind: "group", id: "remote", count: remoteBranches.length, open: showRemote });
      if (showRemote) {
        for (const branch of remoteBranches) items.push({ kind: "branch", branch });
      }
    }
    return items;
  }, [localBranches, remoteBranches, showLocal, showRemote, virtualizeBranches]);

  const virtualBranchWindow = useMemo(
    () => (virtualizeBranches
      ? computeVirtualWindow({
        totalCount: virtualBranchItems.length,
        rowHeight: BRANCH_ROW_HEIGHT,
        scrollTop: scrollViewport.top,
        viewportHeight: scrollViewport.height,
        overscan: BRANCH_OVERSCAN,
      })
      : undefined),
    [scrollViewport.height, scrollViewport.top, virtualBranchItems.length, virtualizeBranches],
  );
  // One branch takes Tab focus; the arrow keys move between the others.
  const tabStop = visibleRows.find((branch) => branch.fullName === selectedBranch)
    ?? visibleRows.find((branch) => branch.isCurrent) ?? visibleRows[0];

  function groupLabel(label: string, count: number, open: boolean, toggleLabel: string, onToggle: () => void) {
    return (
      <li className="branchGroupLabel" role="presentation">
        <button type="button" aria-expanded={open} disabled={Boolean(needle)} aria-label={toggleLabel} onClick={onToggle}><Glyph name="chevron" />{label}</button>
        <span className="branchGroupCount">{count}</span>
      </li>
    );
  }

  /** Where the remote name ends in a remote branch such as origin/feature; the prefix is drawn quieter. */
  function remoteSlash(branch: Branch) {
    return branch.kind === "remote" ? branch.name.indexOf("/") : -1;
  }

  function openBranchMenu(event: MouseEvent<HTMLElement>, branch: Branch) {
    event.preventDefault();
    const anchor = event.currentTarget.querySelector<HTMLElement>(".branchItemSelect") ?? event.currentTarget;
    // The context-menu key reports no pointer position, so the menu then opens under the row.
    const fromKeyboard = event.clientX === 0 && event.clientY === 0;
    const rect = anchor.getBoundingClientRect();
    setBranchMenu({ branch, anchor, x: fromKeyboard ? rect.left + 24 : event.clientX, y: fromKeyboard ? rect.bottom : event.clientY });
  }

  /** Arrow keys walk the visible branches and show each one's history, as the commit list does for commits. */
  function moveBranchFocus(event: KeyboardEvent<HTMLButtonElement>, branch: Branch) {
    const index = visibleRows.indexOf(branch);
    const target = event.key === "ArrowDown" ? visibleRows[index + 1]
      : event.key === "ArrowUp" ? visibleRows[index - 1]
        : event.key === "Home" ? visibleRows[0]
          : event.key === "End" ? visibleRows[visibleRows.length - 1] : undefined;
    if (!target) return;
    event.preventDefault();
    onSelectBranch(target);
    const listRoot = event.currentTarget.closest(".branchList");
    const focusTarget = () => {
      const buttons = listRoot?.querySelectorAll<HTMLButtonElement>("[data-branch-ref]") ?? [];
      [...buttons].find((button) => button.dataset.branchRef === target.fullName)?.focus();
    };
    if (virtualizeBranches && scrollContainerRef.current) {
      const itemIndex = virtualBranchItems.findIndex((item) => item.kind === "branch" && item.branch.fullName === target.fullName);
      if (itemIndex >= 0) {
        const node = scrollContainerRef.current;
        const targetTop = itemIndex * BRANCH_ROW_HEIGHT;
        if (targetTop < node.scrollTop || targetTop + BRANCH_ROW_HEIGHT > node.scrollTop + node.clientHeight) {
          node.scrollTop = Math.max(0, targetTop - node.clientHeight / 2);
          const height = node.clientHeight || scrollWindowRef.current.height || 480;
          const first = Math.max(0, Math.floor(node.scrollTop / BRANCH_ROW_HEIGHT) - BRANCH_OVERSCAN);
          scrollWindowRef.current = { first, height };
          setScrollViewport({ top: node.scrollTop, height });
        }
      }
      requestAnimationFrame(focusTarget);
    } else {
      focusTarget();
    }
  }

  // The actions that fit the branch: switching, starting work from it, combining it with the current branch, and
  // managing the branch itself. Normal actions run directly; exceptional state opens review.

  function branchRow(branch: Branch) {
    const selected = selectedBranch === branch.fullName;
    return (
      <li className={`branchItem${branch.isCurrent ? " current" : ""}${selected ? " selected" : ""}${branchMenu?.branch.fullName === branch.fullName ? " menuOpen" : ""}`} key={branch.fullName} onClick={(event) => { if (!(event.target as Element).closest("button:not(.branchItemSelect)")) onSelectBranch(branch); }} onContextMenu={(event) => openBranchMenu(event, branch)}>
        <span className="branchItemGlyph" aria-hidden="true"><Glyph name={branch.kind} /></span>
        <button className="branchItemSelect" type="button" data-branch-ref={branch.fullName} aria-pressed={selected} aria-label={t("bs.showHistory", { name: branch.name })} tabIndex={branch === tabStop ? 0 : -1} onKeyDown={(event) => moveBranchFocus(event, branch)}>
          <span className="branchItemName" title={branch.fullName} aria-current={branch.isCurrent ? "page" : undefined}>{remoteSlash(branch) > 0
            ? <><span className="branchRemotePrefix">{branch.name.slice(0, remoteSlash(branch) + 1)}</span>{branch.name.slice(remoteSlash(branch) + 1)}</>
            : branch.name}</span>
        </button>
        {branch.isCurrent && <span className="branchCurrentLabel">HEAD</span>}
        {branch.worktreePath && <span className="branchWorktreeMark" title={t("nav.checkedOutIn", { path: branch.worktreePath })} aria-label={t("nav.checkedOutElsewhere", { path: branch.worktreePath })}><UiIcon name="copy" /></span>}
        <BranchSyncBadge
          branch={branch}
          showUnpublished
          {...(branch.isCurrent
            ? { onPush: onOpenPushDialog, onPull: onOpenPullDialog, pushDisabledReason, pullDisabledReason }
            : { staticHint: t("br.checkoutToSync") })}
        />
        {!branch.isCurrent && !branch.fullName.endsWith("/HEAD") && <span className="branchActions">
          {branch.kind === "local" && !branch.worktreePath && <button className="branchAction" type="button" aria-label={t("nav.switchTo", { name: branch.name })} title={t("nav.switchTo", { name: branch.name })} disabled={blocked} onClick={() => onSwitchBranch(branch.name)}><UiIcon name="cornerDownRight" /></button>}
          {branch.kind === "local" && branch.worktreePath && <button className="branchAction" type="button" aria-label={t("nav.openWorktreeOf", { name: branch.name })} title={t("nav.openWorktreeTitle", { name: branch.name, path: branch.worktreePath })} disabled={!connected || hasActiveRepositoryTask} onClick={() => onOpenWorktree(branch.worktreePath!)}><UiIcon name="copy" /></button>}
          <button className="branchAction" type="button" aria-label={t("nav.mergeAria", { name: branch.fullName })} title={t("nav.mergeTitle", { name: branch.name })} disabled={blocked} onClick={() => onMergeBranch(branch.oid, branch.name)}><UiIcon name="merge" /></button>
          {branch.kind === "remote" && <button className="branchAction" type="button" aria-label={t("nav.newWorktreeFor", { name: branch.name })} title={t("nav.newWorktreeFor", { name: branch.name })} disabled={blocked} onClick={() => onNewWorktreeForBranch(branch.name, true)}><UiIcon name="copy" /></button>}
          {branch.kind === "local" && <BranchRowMenu branch={branch.name} checkedOutAt={branch.worktreePath} disabled={blocked} onNewWorktree={() => onNewWorktreeForBranch(branch.name, false)} onRename={() => onManageBranch(branch.name, "rename")} onDelete={() => onManageBranch(branch.name, "delete")} />}
        </span>}
        {branch.kind === "remote" && !branch.fullName.endsWith("/HEAD") && <button className="branchRemoteDelete" type="button" aria-label={t("nav.deleteRemoteBranch", { name: branch.fullName })} title={t("nav.deleteRemoteBranch", { name: branch.fullName })} disabled={blocked} onClick={() => onDeleteRemoteBranch(branch.fullName)}><UiIcon name="close" /></button>}
        <button className={`branchFavorite${branch.isFavorite ? " active" : ""}`} type="button" aria-label={branch.isFavorite ? t("nav.favoriteRemove", { name: branch.fullName }) : t("nav.favoriteAdd", { name: branch.fullName })} aria-pressed={branch.isFavorite} onClick={() => onToggleBranchFavorite(branch.fullName, branch.isFavorite)}>{branch.isFavorite ? <UiIcon name="star" style={{ fill: "currentColor" }} /> : <UiIcon name="star" />}</button>
      </li>
    );
  }

  return (
    <aside className="sidePanel branchesSidebar" aria-label={t("bs.aria")}>
      <div className="sidePanelHeader">
        <span className="sidePanelTitle">{t("nav.branches")}</span>
        {hasSnapshot && <span className="countBadge">{listedBranches.length}</span>}
        <span className="sidePanelSpacer" />
        <button className="quietButton compact branchSwitcherButton" type="button" disabled={!connected || repository.availability !== "available"} title={t("page.switchBranches", { shortcut: displayShortcut(shortcuts.branchSwitcher, isMacPlatform) })} onClick={onOpenBranchSwitcher}>{t("bs.switcher")}</button>
      </div>
      {hasSnapshot && listedBranches.length > 0 && <div className="sidePanelFilter">
        <input type="search" aria-label={t("bs.filter")} placeholder={t("bs.filterPlaceholder")} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && query) { event.stopPropagation(); setQuery(""); } }} />
      </div>}
      <div
        ref={scrollContainerRef}
        className="sidePanelScroll"
        onScroll={(event) => {
          if (!virtualizeBranches) return;
          const node = event.currentTarget;
          const height = node.clientHeight || scrollWindowRef.current.height || 480;
          const first = Math.max(0, Math.floor(node.scrollTop / BRANCH_ROW_HEIGHT) - BRANCH_OVERSCAN);
          if (first !== scrollWindowRef.current.first || height !== scrollWindowRef.current.height) {
            scrollWindowRef.current = { first, height };
            setScrollViewport({ top: node.scrollTop, height });
          }
        }}
      >
        {branchesLoading && !branches && <p className="sidebarNotice" role="status">{t("nav.loadingBranches")}</p>}
        {branchError && <div className="statusLoadError" role="alert"><span><ErrorMessage error={branchError} /></span><button type="button" onClick={() => onRefreshBranches(repository.repoId)}>{t("nav.retry")}</button></div>}
        {hasSnapshot && listedBranches.length === 0 && <p className="sidebarNotice">{t("nav.noBranches")}</p>}
        {hasSnapshot && needle && matching.length === 0 && <p className="sidebarNotice" role="status">{t("bs.noMatch", { query: query.trim() })}</p>}
        {hasSnapshot && matching.length > 0 && (
          virtualizeBranches && virtualBranchWindow ? (
            <ul className="branchList" aria-label={t("nav.branchListAria")} data-virtualized="true">
              {virtualBranchWindow.topSpacer > 0 && <li aria-hidden="true" role="presentation" style={{ height: virtualBranchWindow.topSpacer }} />}
              {virtualBranchItems.slice(virtualBranchWindow.first, virtualBranchWindow.last).map((item) => item.kind === "group"
                ? (item.id === "local"
                  ? <span key="group:local" style={{ display: "contents" }}>{groupLabel(t("bs.local"), item.count, item.open, item.open ? t("bs.hideLocal") : t("bs.showLocal"), () => setLocalGroupOpen((open) => !open))}</span>
                  : <span key="group:remote" style={{ display: "contents" }}>{groupLabel(t("bs.remote"), item.count, item.open, item.open ? t("bs.hideRemote") : t("bs.showRemote"), () => setRemoteGroupOpen((open) => !open))}</span>)
                : branchRow(item.branch))}
              {virtualBranchWindow.bottomSpacer > 0 && <li aria-hidden="true" role="presentation" style={{ height: virtualBranchWindow.bottomSpacer }} />}
            </ul>
          ) : (
            <ul className="branchList" aria-label={t("nav.branchListAria")}>
              {localBranches.length > 0 && groupLabel(t("bs.local"), localBranches.length, showLocal, showLocal ? t("bs.hideLocal") : t("bs.showLocal"), () => setLocalGroupOpen((open) => !open))}
              {showLocal && localBranches.map(branchRow)}
              {remoteBranches.length > 0 && groupLabel(t("bs.remote"), remoteBranches.length, showRemote, showRemote ? t("bs.hideRemote") : t("bs.showRemote"), () => setRemoteGroupOpen((open) => !open))}
              {showRemote && remoteBranches.map(branchRow)}
            </ul>
          )
        )}
        {api && onSelectCommit && <TagList api={api} repoId={repository.repoId} refreshKey={historyRefreshKey} selectedOid={selectedCommit} remoteNames={remotes?.remotes.map((remote) => remote.name)} disabled={blocked} onSelectCommit={onSelectCommit} onCreateTag={onCreateTag} onCompare={onCompareRef} onTaskStarted={onTagTaskStarted} />}
        {api && <WorktreeList api={api} repoId={repository.repoId} refreshKey={historyRefreshKey} disabled={!connected || hasActiveRepositoryTask} onOpen={onOpenWorktree} onNewWorktreeFrom={onNewWorktreeFrom} onRemove={onRemoveWorktree} onReveal={onRevealPath} onPruneStarted={onWorktreePruneStarted} />}
        <Suspense fallback={<div className="navEmpty" role="status" aria-live="polite">{t("nav.loadingRemotes")}</div>}><RemoteManager
          snapshot={remotes}
          branches={branches}
          onManageAccounts={onManageAccounts}
          loading={remotesLoading}
          busy={remoteActionBusy}
          disabled={blocked}
          disabledReason={remoteDisabledReason}
          error={remoteError || ""}
          onRefresh={() => onRefreshRemotes(repository.repoId)}
          onAdd={onAddRemote}
          onSetUrl={onSetRemoteUrl}
          onDelete={onDeleteRemote}
          onSetDefault={onSetDefaultRemote}
          onSetUpstream={onSetBranchUpstream}
          onOpenWebUrl={onOpenWebUrl}
        /></Suspense>
      </div>
      {branchMenu && <ContextMenu
        key={`${branchMenu.branch.fullName}:${branchMenu.x}:${branchMenu.y}`}
        x={branchMenu.x}
        y={branchMenu.y}
        label={t("br.actionsFor", { branch: branchMenu.branch.name })}
        items={branchMenuItems(listedBranches.find(branch => branch.fullName === branchMenu.branch.fullName) ?? branchMenu.branch)}
        returnFocusTo={branchMenu.anchor}
        onClose={() => setBranchMenu(undefined)}
      />}
    </aside>
  );
});
