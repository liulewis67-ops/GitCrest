import { useSyncExternalStore } from "react";

export function isWindowVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function subscribeToVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => undefined;
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

/** Reactive window visibility for pausing non-critical UI work while hidden or minimized. */
export function useWindowVisible(): boolean {
  return useSyncExternalStore(subscribeToVisibility, isWindowVisible, () => true);
}

/** Mirrors document visibility onto the root element so CSS pauses non-critical animations while hidden. */
export function startWindowVisibilityTracking(): () => void {
  if (typeof document === "undefined") return () => undefined;
  const sync = (): void => {
    document.documentElement.dataset.windowHidden = isWindowVisible() ? "false" : "true";
  };
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => {
    document.removeEventListener("visibilitychange", sync);
  };
}
