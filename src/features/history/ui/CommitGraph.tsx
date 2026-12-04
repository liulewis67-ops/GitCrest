import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { ContextMenu } from "../../../shared/ui/ContextMenu";
import { MetaList } from "../../../shared/ui/MetaList";
import { ErrorMessage } from "../../../shared/ui/ErrorMessage";
import { Icon } from "../../../shared/ui/Icon";
import { notify } from "../../../shared/notices/notice-store";
import type { DisplayError } from "../../../shared/i18n/api-errors";
import { useI18n } from "../../../shared/i18n";
import { GRAPH_ROW_HEIGHT, useAppearance } from "../../settings";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, FormEvent, KeyboardEvent, MouseEvent, ReactNode, UIEvent } from "react";
import type { GitCrestApiClient } from "../../../api/client";
import type { components } from "../../../api/schema";
import {
  buildCommitActionContext,
  type CommitActionContextBase,
  type CommitActionIntent,
} from "../model/commit-action-context";
import { useCommitMenuItems } from "../model/use-commit-menu-items";
import { useHistoryFilters } from "../model/use-history-filters";
import { useRepositoryHistory } from "../model/use-repository-history";
import { useCommitTags, type CommitTagLabel } from "../model/use-commit-tags";
import { occupiedLaneByRow, queryVisibleEdges, updateCommitGraphLayout, type IncrementalCommitGraphLayout } from "../model/commit-graph-layout";
import { formatCommitDate } from "./format-commit-date";

export { occupiedLaneByRow };

const OVERSCAN = 8;
const LANE_COLORS = 6;
const LANE_SPACING = 20;
const SUBJECT_INDENT = 42;

/** The class that gives a lane its color when Settings → Appearance colors graph lanes. */
function laneClass(lane: number) {
  return `graphLane${(lane % LANE_COLORS) + 1}`;
}
type CommitSummary = components["schemas"]["CommitSummary"];

type CommitGraphProps = {
  api: GitCrestApiClient;
  repoId: string;
  selectedOid?: string;
  initialScrollTop: number;
  refreshKey?: number;
  focusSearchRequest?: { repoId: string; sequence: number };
  searchShortcut?: string;
  onFocusSearchHandled?: (sequence: number) => void;
  /** Narrows the graph to one file's commits, as "Show History" on a changed file asks. */
  pathFilterRequest?: { repoId: string; path: string; sequence: number };
  onPathFilterHandled?: (sequence: number) => void;
  /** Shows only the commits reachable from this branch, as choosing a branch in the Branches view asks. */
  branchScope?: string;
  /** Returns from a branch's history to the default view of every branch. */
  onClearBranchScope?: () => void;
  onScrollPosition: (scrollTop: number) => void;
  onSelect: (oid: string) => void;
  commitActionContext?: CommitActionContextBase;
  onCommitAction?: (intent: CommitActionIntent) => void;
  onReadError?: (error: DisplayError | undefined) => void;
  renderError?: (error: DisplayError, retry: () => void) => ReactNode;
};

const NO_REFS: string[] = [];
const FILTER_LABELS = { sha: "hist.sha", author: "hist.author", branch: "hist.branch", path: "hist.path", since: "hist.since", until: "hist.until" } as const;
const NO_TAGS: CommitTagLabel[] = [];

const CommitGraphEntry = memo(function CommitGraphEntry({
  commit,
  index,
  lane,
  textLane,
  refNames,
  tagLabels,
  selected,
  tabIndex,
  onSelect,
  onMoveFocus,
  onOpenContextMenu,
}: {
  commit: CommitSummary;
  index: number;
  lane: number;
  /** The rightmost lane drawn in this row; the subject starts after it. */
  textLane: number;
  refNames: string[];
  tagLabels: CommitTagLabel[];
  selected: boolean;
  tabIndex: 0 | -1;
  onSelect: (oid: string) => void;
  onMoveFocus: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void;
  onOpenContextMenu?: (commit: CommitSummary, x: number, y: number, element: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const allNames = tagLabels.length ? [...refNames, ...tagLabels.map((tag) => tag.name)] : refNames;
  function handleContextMenu(event: MouseEvent<HTMLButtonElement>) {
    if (!onOpenContextMenu) return;
    event.preventDefault();
    event.stopPropagation();
    if (!selected) onSelect(commit.oid);
    onOpenContextMenu(commit, event.clientX, event.clientY, event.currentTarget);
  }
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (onOpenContextMenu && ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu")) {
      event.preventDefault();
      event.stopPropagation();
      if (!selected) onSelect(commit.oid);
      const rect = event.currentTarget.getBoundingClientRect();
      onOpenContextMenu(commit, rect.left + Math.min(rect.width / 2, 120), rect.bottom, event.currentTarget);
      return;
    }
    onMoveFocus(event, index);
  }
  return <button className={`commitGraphEntry${selected ? " selected" : ""}`} type="button" data-commit-index={index} data-commit-oid={commit.oid} style={{ paddingLeft: textLane * LANE_SPACING + SUBJECT_INDENT }} aria-current={selected ? "true" : undefined} aria-label={`${commit.subject}, ${commit.authorName}, ${formatCommitDate(commit.committedAtMs)}, ${commit.oid.slice(0, 12)}${allNames.length ? `, ${allNames.join(", ")}` : ""}`} tabIndex={tabIndex} onClick={() => onSelect(commit.oid)} onContextMenu={handleContextMenu} onKeyDown={handleKeyDown}>
    <span className={`commitGraphNode ${laneClass(lane)}${commit.parents.length > 1 ? " merge" : ""}`} style={{ left: lane * LANE_SPACING + 16 }} aria-hidden="true" />
    <span className="commitGraphText"><span className="commitGraphSubject">{commit.subject || t("push.noSubject")}</span><MetaList className="commitGraphMeta" items={[commit.authorName, formatCommitDate(commit.committedAtMs)]} /></span>
    <span className="commitGraphOid">{commit.oid.slice(0, 8)}</span>
    {allNames.length > 0 && <span className="commitGraphRefs" title={allNames.join(", ")}>{refNames.map((name) => <span className="commitRefBadge" key={name}>{name}</span>)}{tagLabels.map((tag) => <span className={`commitRefBadge commitTagBadge${tag.annotated ? " annotated" : ""}`} key={`tag:${tag.name}`} title={t(tag.annotated ? "hist.tagAnnotated" : "hist.tagLightweight", { name: tag.name })}><span aria-hidden="true">{tag.annotated ? "◆" : "◇"} </span>{tag.name}</span>)}{allNames.length > 1 && <span className="commitRefMore" aria-hidden="true">+{allNames.length - 1}</span>}</span>}
  </button>;
});

export function CommitGraph({ api, repoId, selectedOid, initialScrollTop, refreshKey = 0, focusSearchRequest, searchShortcut, onFocusSearchHandled, pathFilterRequest, onPathFilterHandled, branchScope, onClearBranchScope, onScrollPosition, onSelect, commitActionContext, onCommitAction, onReadError, renderError }: CommitGraphProps) {
  const { t } = useI18n();
  const rowHeight = GRAPH_ROW_HEIGHT[useAppearance().style.density];
  const viewportRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{
    commit: CommitSummary;
    x: number;
    y: number;
    element: HTMLElement;
  }>();
  const messageSearchRef = useRef<HTMLInputElement>(null);
  const filterFormRef = useRef<HTMLFormElement>(null);
  const filterPopoverRef = useRef<HTMLDivElement>(null);
  const filterToggleRef = useRef<HTMLButtonElement>(null);
  const { draftFilters, filters: chosenFilters, hasFilters, setDraftFilter, applyFilters, removeFilter, showPath, resetFilters } = useHistoryFilters();
  // A branch chosen in the sidebar takes the place of the branch filter, which is kept for when the branch is cleared.
  const filters = useMemo(() => branchScope ? { ...chosenFilters, branch: branchScope } : chosenFilters, [branchScope, chosenFilters]);
  // Message search covers most lookups; the other filters stay folded until asked for or in use.
  const advancedFilterCount = ((["sha", "author", "path", "since", "until"] as const)).filter((key) => Boolean(chosenFilters[key])).length;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const showAdvancedFilters = filtersOpen;
  useEffect(() => {
    if (!filtersOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!filterFormRef.current?.contains(event.target as Node)) setFiltersOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        setFiltersOpen(false);
        filterToggleRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [filtersOpen]);
  const [viewport, setViewport] = useState({ top: 0, height: 520 });
  const renderedWindowRef = useRef({ first: 0, height: 520 });
  const restoredRepo = useRef<string>();
  const { commits, refs, loading, loadingMore, searchPending, error, refsError, loadMore, retry } = useRepositoryHistory(api, repoId, filters, refreshKey);
  const errorReporter = useRef(onReadError);
  errorReporter.current = onReadError;
  useEffect(() => { if (!loading && !loadingMore) errorReporter.current?.(error || undefined); }, [error, loading, loadingMore]);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node || loading || restoredRepo.current === repoId) return;
    node.scrollTop = initialScrollTop;
    restoredRepo.current = repoId;
    const height = node.clientHeight || 520;
    const first = Math.max(0, Math.floor(node.scrollTop / rowHeight) - OVERSCAN);
    renderedWindowRef.current = { first, height };
    setViewport({ top: node.scrollTop, height });
  }, [initialScrollTop, loading, repoId, rowHeight]);

  useEffect(() => {
    if (focusSearchRequest?.repoId !== repoId) return;
    messageSearchRef.current?.focus();
    onFocusSearchHandled?.(focusSearchRequest.sequence);
  }, [focusSearchRequest, onFocusSearchHandled, repoId]);

  // The path filter sits with the other folded filters, so they open to show why the list is shorter.
  useEffect(() => {
    if (pathFilterRequest?.repoId !== repoId) return;
    showPath(pathFilterRequest.path);
    setFiltersOpen(true);
    onPathFilterHandled?.(pathFilterRequest.sequence);
  }, [pathFilterRequest, onPathFilterHandled, repoId]);

  // Another branch's history starts at its tip.
  const shownScope = useRef(branchScope);
  useEffect(() => {
    if (shownScope.current === branchScope) return;
    shownScope.current = branchScope;
    const node = viewportRef.current;
    if (node) node.scrollTop = 0;
    setViewport((current) => ({ ...current, top: 0 }));
    onScrollPosition(0);
  }, [branchScope, onScrollPosition]);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const persistScrollPosition = () => onScrollPosition(node.scrollTop);
    node.addEventListener("scrollend", persistScrollPosition);
    return () => node.removeEventListener("scrollend", persistScrollPosition);
  }, [onScrollPosition]);

  const layoutRef = useRef<IncrementalCommitGraphLayout>();
  const laneLayout = useMemo(() => {
    const next = updateCommitGraphLayout(layoutRef.current, commits);
    layoutRef.current = next;
    return next;
  }, [commits]);
  const loadedOids = useMemo(() => commits.map((commit) => commit.oid), [commits]);
  const tagsByOid = useCommitTags(api, repoId, loadedOids, refreshKey);
  const refNamesByOid = useMemo(() => {
    const namesByOid = new Map<string, string[]>();
    for (const ref of refs) {
      const names = namesByOid.get(ref.oid) || [];
      names.push(ref.name);
      namesByOid.set(ref.oid, names);
    }
    return namesByOid;
  }, [refs]);

  const firstVisible = Math.max(0, Math.floor(viewport.top / rowHeight) - OVERSCAN);
  const visibleCount = Math.ceil(viewport.height / rowHeight) + OVERSCAN * 2;
  const lastVisible = Math.min(commits.length, firstVisible + visibleCount);
  const visibleCommits = commits.slice(firstVisible, lastVisible);
  const graphHeight = commits.length * rowHeight;
  const maxIndent = laneLayout.maxLane * LANE_SPACING + SUBJECT_INDENT;
  const graphWidth = Math.max(112, maxIndent + 2);
  const canvasStyle = { height: graphHeight, "--commit-graph-indent": `${maxIndent}px` } as CSSProperties;

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const node = event.currentTarget;
    const top = node.scrollTop;
    const height = node.clientHeight || 520;
    const first = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN);
    if (first !== renderedWindowRef.current.first || height !== renderedWindowRef.current.height) {
      renderedWindowRef.current = { first, height };
      setViewport({ top, height });
    }
    if (!loadingMore && node.scrollHeight - node.scrollTop - node.clientHeight < rowHeight * 10) {
      loadMore();
    }
  }

  // Close any open commit menu when the repository or history scope changes.
  useEffect(() => {
    setContextMenu(undefined);
  }, [repoId, branchScope]);

  const handleOpenContextMenu = useCallback(
    (commit: CommitSummary, x: number, y: number, element: HTMLElement) => {
      setContextMenu({ commit, x, y, element });
    },
    [],
  );

  const { childrenByOid, commitsByOid } = useMemo(() => {
    const children = new Map<string, string[]>();
    const byOid = new Map<string, CommitSummary>();
    for (const commit of commits) {
      byOid.set(commit.oid, commit);
      for (const parentOid of commit.parents) {
        const list = children.get(parentOid);
        if (list) list.push(commit.oid);
        else children.set(parentOid, [commit.oid]);
      }
    }
    return { childrenByOid: children, commitsByOid: byOid };
  }, [commits]);

  const openMenuContext = useMemo(() => {
    if (!contextMenu || !commitActionContext) return undefined;
    const firstParentOid = contextMenu.commit.parents.length === 1 ? contextMenu.commit.parents[0] : undefined;
    const firstParentCommit = firstParentOid ? commitsByOid.get(firstParentOid) : undefined;
    return buildCommitActionContext(commitActionContext, {
      oid: contextMenu.commit.oid,
      parentOids: contextMenu.commit.parents,
      ...(firstParentCommit ? { firstParentParentOids: firstParentCommit.parents } : {}),
      childOids: childrenByOid.get(contextMenu.commit.oid) ?? [],
      subject: contextMenu.commit.subject,
    });
  }, [childrenByOid, commitActionContext, commitsByOid, contextMenu]);

  const navigateToCommit = useCallback((targetOid: string | undefined) => {
    if (!targetOid) return;
    const targetIndex = commits.findIndex((item) => item.oid === targetOid);
    if (targetIndex < 0) {
      notify.warning(t("hv.commitNotInView", { oid: targetOid.slice(0, 8) }));
      return;
    }
    onSelect(targetOid);
    const node = viewportRef.current;
    if (node) {
      node.scrollTop = Math.max(0, targetIndex * rowHeight - node.clientHeight / 2);
      const height = node.clientHeight || 520;
      const first = Math.max(0, Math.floor(node.scrollTop / rowHeight) - OVERSCAN);
      renderedWindowRef.current = { first, height };
      setViewport({ top: node.scrollTop, height });
    }
    requestAnimationFrame(() => viewportRef.current?.querySelector<HTMLButtonElement>(`[data-commit-oid="${targetOid}"]`)?.focus());
  }, [commits, onSelect, rowHeight, t]);

  const dispatchMenuAction = useCallback(
    (intent: CommitActionIntent) => {
      if (intent.action === "goToParent") {
        navigateToCommit(contextMenu?.commit.parents[0]);
        return;
      }
      if (intent.action === "goToChild") {
        const children = contextMenu ? childrenByOid.get(contextMenu.commit.oid) : undefined;
        navigateToCommit(children?.[0]);
        return;
      }
      onCommitAction?.(intent);
    },
    [childrenByOid, contextMenu, navigateToCommit, onCommitAction],
  );

  const contextMenuItems = useCommitMenuItems(openMenuContext, dispatchMenuAction);

  const restoreContextMenuFocus = useCallback(() => {
    const targetOid = contextMenu?.commit.oid;
    if (targetOid) {
      const matchingRow = viewportRef.current?.querySelector<HTMLButtonElement>(
        `[data-commit-oid="${targetOid}"]`,
      );
      if (matchingRow) {
        matchingRow.focus({ preventScroll: true });
        return;
      }
    }
    viewportRef.current?.focus({ preventScroll: true });
  }, [contextMenu?.commit.oid]);

  const moveFocus = useCallback((event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const targetIndex = event.key === "ArrowDown" ? index + 1
      : event.key === "ArrowUp" ? index - 1
        : event.key === "Home" ? 0
          : event.key === "End" ? commits.length - 1 : -1;
    if (targetIndex < 0 || targetIndex >= commits.length) return;
    event.preventDefault();
    onSelect(commits[targetIndex].oid);
    const node = viewportRef.current;
    if (node && (targetIndex * rowHeight < node.scrollTop || (targetIndex + 1) * rowHeight > node.scrollTop + node.clientHeight)) {
      node.scrollTop = Math.max(0, targetIndex * rowHeight - node.clientHeight / 2);
      const height = node.clientHeight || 520;
      const first = Math.max(0, Math.floor(node.scrollTop / rowHeight) - OVERSCAN);
      renderedWindowRef.current = { first, height };
      setViewport({ top: node.scrollTop, height });
    }
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-commit-index="${targetIndex}"]`)?.focus());
  }, [commits, onSelect, rowHeight]);

  const visibleStart = firstVisible * rowHeight;
  const visibleEnd = lastVisible * rowHeight;
  const visibleEdges = useMemo(
    () => queryVisibleEdges(laneLayout, firstVisible, Math.max(firstVisible, lastVisible - 1)),
    [firstVisible, laneLayout, lastVisible],
  );
  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (filterPopoverRef.current?.contains(document.activeElement)) {
      filterToggleRef.current?.focus();
    }
    applyFilters();
    setFiltersOpen(false);
    const node = viewportRef.current;
    if (node) node.scrollTop = 0;
    setViewport((current) => ({ ...current, top: 0 }));
    onScrollPosition(0);
  }

  function clearFilters() {
    resetFilters();
    const node = viewportRef.current;
    if (node) node.scrollTop = 0;
    setViewport((current) => ({ ...current, top: 0 }));
    onScrollPosition(0);
  }

  return <div className="historyWorkspace">
    <form ref={filterFormRef} className={`historyFilters${showAdvancedFilters ? " expanded" : ""}`} aria-label={t("hist.filtersAria")} onSubmit={submitFilters}>
      <div className="historySearchRow">
        <label className="historyMessageSearch"><span className="srOnly">{t("hist.message")}</span><input ref={messageSearchRef} aria-label={t("hist.searchAria")} aria-keyshortcuts={searchShortcut} value={draftFilters.message || ""} onChange={(event) => setDraftFilter("message", event.target.value)} placeholder={t("hist.searchPlaceholder")} /></label>
      <label className="historyBranchFilter">{t("hist.branch")}<SearchableSelect aria-label={t("hist.branchAria")} value={branchScope || draftFilters.branch || ""} disabled={Boolean(branchScope)} title={branchScope ? t("bs.scopeFilterTitle") : undefined} onChange={(event) => { setDraftFilter("branch", event.target.value); applyFilters({ branch: event.target.value }); }}><option value="">{t("hist.allBranches")}</option>{refs.map((ref) => <option value={ref.name} key={ref.fullName}>{ref.name}</option>)}</SearchableSelect></label>
      {hasFilters && <div className="historyFilterChips">{Object.entries(chosenFilters).filter(([key, value]) => key !== "message" && value).map(([key, value]) => <button className="historyFilterChip" key={key} type="button" title={String(value)} aria-label={t("hist.removeFilter", { name: t(FILTER_LABELS[key as keyof typeof FILTER_LABELS]), value: String(value) })} onClick={() => removeFilter(key as keyof typeof chosenFilters)}>{t(FILTER_LABELS[key as keyof typeof FILTER_LABELS])}: {value}<Icon name="close" /></button>)}</div>}
        <button ref={filterToggleRef} className={`quietButton compact historyFilterToggle${advancedFilterCount ? " active" : ""}`} type="button" aria-expanded={showAdvancedFilters} aria-controls={`history-filters-${repoId}`} aria-label={showAdvancedFilters ? t("hv.hideFilters") : t("hv.showFilters")} title={showAdvancedFilters ? t("hv.hideFilters") : t("hv.showFilters")} onClick={() => setFiltersOpen((open) => !open)}>{advancedFilterCount ? t("hv.filtersActive", { count: advancedFilterCount }) : t("hv.filters")}</button>
        {hasFilters && <button className="textButton historyClearInline" type="button" onClick={clearFilters}>{t("hist.clear")}</button>}
      </div>

      {showAdvancedFilters && <div ref={filterPopoverRef} className="historyAdvancedFilters" id={`history-filters-${repoId}`}>
      <label>{t("hist.sha")}<input aria-label={t("hist.shaAria")} value={draftFilters.sha || ""} onChange={(event) => setDraftFilter("sha", event.target.value)} placeholder={t("hist.shaPlaceholder")} /></label>
      <label>{t("hist.author")}<input aria-label={t("hist.authorAria")} value={draftFilters.author || ""} onChange={(event) => setDraftFilter("author", event.target.value)} placeholder={t("hist.authorPlaceholder")} /></label>

      <label>{t("hist.path")}<input aria-label={t("hist.pathAria")} value={draftFilters.path || ""} onChange={(event) => setDraftFilter("path", event.target.value)} placeholder={t("hist.pathPlaceholder")} /></label>
      <label>{t("hist.since")}<input aria-label={t("hist.sinceAria")} type="date" value={draftFilters.since || ""} onChange={(event) => setDraftFilter("since", event.target.value)} /></label>
      <label>{t("hist.until")}<input aria-label={t("hist.untilAria")} type="date" value={draftFilters.until || ""} onChange={(event) => setDraftFilter("until", event.target.value)} /></label>
      <div className="historyFilterActions"><button className="secondaryButton" type="submit">{t("hist.search")}</button></div>
      </div>}
    </form>
    {branchScope && <div className="historyBranchScope">
      <span className="historyBranchScopeLabel">{t("bs.scopeLabel")}</span>
      <span className="commitRefBadge" title={branchScope}>{branchScope}</span>
      {onClearBranchScope && <button className="textButton" type="button" onClick={onClearBranchScope}>{t("bs.scopeClear")}</button>}
    </div>}
    <div className="graphViewport" ref={viewportRef} tabIndex={-1} onScroll={(event) => void onScroll(event)} role="region" aria-label={t("main.graphView")}>
    {loading ? <div className="graphState" role="status"><span className="loadingSpinner" aria-hidden="true" />{searchPending ? t("hist.preparing") : t("hist.loading")}</div>
      : error ? renderError?.(error, retry) ?? <div className="graphState" role="alert"><p><ErrorMessage error={error} /></p><button className="secondaryButton" type="button" onClick={retry}>{t("hist.retry")}</button></div>
        : commits.length === 0 ? <div className="graphEmpty"><div className="graphIllustration" aria-hidden="true"><div className="graphLine" /><span className="graphNode nodeOne" /><span className="graphNode nodeTwo" /><span className="graphNode nodeThree" /><span className="graphNode nodeFour" /></div><h2>{hasFilters ? t("hist.noMatching") : t("hist.noCommits")}</h2><p>{hasFilters ? t("hist.adjust") : t("hist.emptyRepo")}</p>{hasFilters && <button className="secondaryButton" type="button" onClick={clearFilters}>{t("hist.clear")}</button>}</div>
          : <div className="commitGraphCanvas" style={canvasStyle}>
            <svg className="commitGraphEdges" aria-hidden="true" width={graphWidth} height={visibleEnd - visibleStart} viewBox={`0 ${visibleStart} ${graphWidth} ${visibleEnd - visibleStart}`} style={{ top: visibleStart }}>
              {visibleEdges.map((edge) => {
                const x1 = edge.fromLane * LANE_SPACING + 22;
                const x2 = edge.toLane * LANE_SPACING + 22;
                const y1 = edge.from * rowHeight + rowHeight / 2;
                const y2 = edge.to * rowHeight + rowHeight / 2;
                const direction = edge.to >= edge.from ? 1 : -1;
                // A merged-in branch keeps its own color; otherwise the line takes the color of the lane it leaves.
                return <path key={`${edge.from}-${edge.to}-${edge.fromLane}-${edge.toLane}`} className={laneClass(edge.merge ? edge.toLane : edge.fromLane)} d={`M ${x1} ${y1} C ${x1} ${y1 + direction * rowHeight / 2}, ${x2} ${y2 - direction * rowHeight / 2}, ${x2} ${y2}`} />;
              })}
            </svg>
            <div className="commitGraphList" role="list" aria-label={t("hist.listAria")}>
              <div className="commitGraphSpacer" aria-hidden="true" style={{ height: visibleStart }} />
              {visibleCommits.map((commit, visibleIndex) => {
                const index = firstVisible + visibleIndex;
                const lane = laneLayout.laneByOid.get(commit.oid) || 0;
                const refNames = refNamesByOid.get(commit.oid) || NO_REFS;
                const selected = selectedOid === commit.oid;
                return <div className="commitGraphRow" role="listitem" key={commit.oid} style={{ height: rowHeight }}>
                  <CommitGraphEntry
                    commit={commit}
                    index={index}
                    lane={lane}
                    textLane={laneLayout.textLaneByRow[index] ?? lane}
                    refNames={refNames}
                    tagLabels={tagsByOid.get(commit.oid) || NO_TAGS}
                    selected={selected}
                    tabIndex={selected || (!selectedOid && index === 0) ? 0 : -1}
                    onSelect={onSelect}
                    onMoveFocus={moveFocus}
                    onOpenContextMenu={commitActionContext && onCommitAction ? handleOpenContextMenu : undefined}
                  />
                </div>;
              })}
              <div className="commitGraphSpacer" aria-hidden="true" style={{ height: Math.max(0, graphHeight - visibleEnd) }} />
            </div>
      </div>}
    {loadingMore && <div className="historyLoadingMore" role="status">{t("hist.loadingOlder")}</div>}
    {refsError && !error && !loading && commits.length > 0 && <div className="historyLoadingMore" role="status"><ErrorMessage error={refsError} /></div>}
    </div>
    {contextMenu && openMenuContext && contextMenuItems.length > 0 && <ContextMenu
      x={contextMenu.x}
      y={contextMenu.y}
      label={t("hv.actionsFor", { oid: contextMenu.commit.oid.slice(0, 7) })}
      items={contextMenuItems}
      returnFocusTo={contextMenu.element}
      onRestoreFocus={restoreContextMenuFocus}
      explainUnavailable
      onClose={() => setContextMenu(undefined)}
    />}
  </div>;
}
