import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { appCacheRegistry, estimateDiffBytes } from "../../../shared/cache/cache-registry";
import { t } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import { type DiffContext, type DiffDocumentResponse, type GitCrestApiClient, type RepositoryResponse } from "../../../api/client";

export type RepositoryDiffQueryState = {
  key: string;
  loading: boolean;
  document?: DiffDocumentResponse;
  error?: DisplayError;
};

type Options = {
  api?: GitCrestApiClient;
  /** False while no view shows this diff, so nothing is requested. */
  enabled: boolean;
  /** Keep the last document for a local view the user can return to. */
  retainWhenHidden?: boolean;
  repository?: RepositoryResponse;
  path?: string;
  scope?: "workingTree" | "index" | "commit";
  commitOid?: string;
  shelfId?: string;
  context?: DiffContext;
  /** Reads again whenever this changes, e.g. the revision of a related document. */
  refreshKey?: string;
};

export function useRepositoryDiffQuery({ api, enabled, retainWhenHidden = false, repository, path, scope, commitOid, shelfId, context = "hunks", refreshKey = "" }: Options) {
  const [state, setState] = useState<RepositoryDiffQueryState & { viewKey?: string }>({ key: "", loading: false });
  const [retryVersion, setRetryVersion] = useState(0);
  const key = repository && path && scope
    ? JSON.stringify([repository.repoId, scope, commitOid, shelfId, context, refreshKey, path])
    : "";
  // Staging changes the local comparison scope and status, not the editor's file.
  // Keep that editor mounted while the replacement document is read. Commit,
  // shelf, context, repository and path changes still require a fresh view.
  const viewKey = repository && path && scope
    ? JSON.stringify([repository.repoId, scope === "commit" ? scope : "local", commitOid, shelfId, context, path])
    : "";
  const visibleState = enabled && state.key !== key && state.viewKey === viewKey && state.document
    ? { key, loading: true, document: state.document }
    : state;

  useEffect(() => {
    if (!enabled || !repository || !path || !scope) {
      if (!retainWhenHidden || !viewKey) setState({ key: "", loading: false });
      return;
    }
    if (!api) return;

    const controller = new AbortController();
    const client = api.withSignal(controller.signal);
    const requestKey = key;
    const cacheKey = `diff:${requestKey}`;
    appCacheRegistry.retain("diff", cacheKey, repository.repoId);
    appCacheRegistry.beginInFlight("diff", cacheKey, repository.repoId, 0);
    // Reading the same diff again keeps the current one on screen until the new one arrives.
    setState((current) => ({ key: requestKey, viewKey, loading: true, document: current.viewKey === viewKey ? current.document : undefined }));
    const request = shelfId
      ? client.getRepositoryShelfDiff(repository.repoId, shelfId, path)
      : scope === "commit" && commitOid
      ? client.getRepositoryCommitDiff(repository.repoId, commitOid, path, context)
      : scope === "workingTree" || scope === "index"
        ? client.getFileDiff(repository.repoId, path, scope, context)
        : Promise.reject(new Error(t("err.commitDiffUnavailable")));
    request
      .then((document) => {
        if (!controller.signal.aborted) {
          setState({ key: requestKey, viewKey, loading: false, document });
          appCacheRegistry.record({
            source: "diff",
            key: cacheKey,
            repoId: repository.repoId,
            revision: document.revision,
            epoch: 0,
            estimatedBytes: estimateDiffBytes(document.hunks),
          });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ key: requestKey, viewKey, loading: false, error: describeApiError(error, t("err.readDiff")) });
      })
      .finally(() => {
        appCacheRegistry.endInFlight(cacheKey);
      });
    return () => {
      controller.abort();
      appCacheRegistry.release(cacheKey);
    };
  }, [enabled, key, retryVersion, api, retainWhenHidden]);

  function retry() {
    setRetryVersion((current) => current + 1);
  }

  function setWindowError(error: unknown) {
    setState((current) => ({
      ...current,
      loading: false,
      error: describeApiError(error, t("err.openDiffWindow")),
    }));
  }

  return { state: visibleState, activeKey: key, retry, setWindowError };
}
