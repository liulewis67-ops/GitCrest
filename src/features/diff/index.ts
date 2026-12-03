export const loadSplitDiff = () => import("./ui/SplitDiff");
export const loadDiscardChangesDialog = () => import("./ui/DiscardChangesDialog");
export const loadDiffWindow = () => import("./ui/DiffWindow");
export { LfsPointerNotice, type LfsAvailability } from "./ui/LfsPointerNotice";
export { lfsPointerChange } from "./model/lfs-pointer";
export { ImageDiff, isComparableImagePath, type ImageSource } from "./ui/ImageDiff";
export { useRepositoryDiffQuery } from "./model/use-repository-diff-query";
export { splitInlineDiff } from "./model/inline-diff";
export const loadFileDiffViewer = () => import("./ui/FileDiffViewer");
export { useDiffViewPreferences, type DiffViewPreferences } from "./model/use-diff-view-preferences";
export { hasCodeStructureSupport } from "./model/monaco-language";
export { monacoHighlightLanguageForPath } from "./model/monaco-language";
/** Keep monaco-editor out of the startup bundle until a Diff or Conflict editor actually mounts. */
export const loadMonacoSetup = () => import("./ui/monaco-setup");
export type { CodeReviewSource } from "./ui/SplitDiff";
export type { ReviewStructure } from "./model/code-review-analysis";
