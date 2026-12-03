import { lazy, Suspense } from "react";
import { loadConflictWindow } from "../../features/workflows";
import { loadDiffWindow } from "../../features/diff";
import { resolveRendererView } from "./renderer-view";

const App = lazy(() => import("../App"));
const DiffWindow = lazy(() => loadDiffWindow().then(({ DiffWindow }) => ({ default: DiffWindow })));
const ConflictWindow = lazy(() => loadConflictWindow().then(({ ConflictWindow }) => ({ default: ConflictWindow })));

export function RendererRoot() {
  const view = resolveRendererView(window.location.search);
  return (
    <Suspense fallback={null}>
      {view === "diff" ? <DiffWindow /> : view === "conflicts" ? <ConflictWindow /> : <App />}
    </Suspense>
  );
}
