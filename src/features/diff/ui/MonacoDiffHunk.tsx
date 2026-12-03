import { useI18n } from "../../../shared/i18n";
import { DiffEditor, useMonaco, type MonacoDiffEditor } from "@monaco-editor/react";
import { useEffect, useRef, useState } from "react";
import { codeFontStack, useAppearance } from "../../settings";
import {
  getReadOnlyMonacoViewState,
  registerReadOnlyMonacoEditor,
  saveReadOnlyMonacoViewState,
  unregisterReadOnlyMonacoEditor,
  type MonacoDisposeReason,
} from "../model/monaco-lifecycle";
import { parseDiffHunkSyntax } from "../model/tree-sitter";
import { ensureMonacoTheme, loadMonacoLanguage } from "./monaco-setup";

interface MonacoDiffHunkProps {
  original: string;
  modified: string;
  language: string;
  treeSitterGrammar: string | null;
  label: string;
  height: number;
  /** Blame for each line of `modified`, drawn before its line number; empty strings leave a line blank. */
  modifiedGutter?: string[];
}

// Monaco's default width of the line-number gutter, in characters.
const DEFAULT_LINE_NUMBER_CHARS = 5;

/** Monaco's gutter only draws text, so blame is written into the new side's line numbers, padded to line up. */
function applyModifiedGutter(diffEditor: MonacoDiffEditor, gutter: string[] | undefined) {
  const modifiedEditor = diffEditor.getModifiedEditor();
  if (!gutter) {
    modifiedEditor.updateOptions({ lineNumbers: "on", lineNumbersMinChars: DEFAULT_LINE_NUMBER_CHARS });
    return;
  }
  const labelWidth = gutter.reduce((width, label) => Math.max(width, label.length), 0);
  const numberWidth = String(Math.max(gutter.length, 1)).length;
  modifiedEditor.updateOptions({
    lineNumbers: (lineNumber) => `${(gutter[lineNumber - 1] ?? "").padEnd(labelWidth)}  ${lineNumber}`,
    lineNumbersMinChars: labelWidth + 2 + numberWidth,
  });
}

export function MonacoDiffHunk({ original, modified, language, treeSitterGrammar, label, height, modifiedGutter }: MonacoDiffHunkProps) {
  const { t } = useI18n();
  const appearance = useAppearance();
  const monaco = useMonaco();
  const containerRef = useRef<HTMLDivElement>(null);
  const [inViewport, setInViewport] = useState(() => typeof IntersectionObserver === "undefined");
  const [languageReady, setLanguageReady] = useState(language === "plaintext");
  const [languageFailed, setLanguageFailed] = useState(false);
  const [parseState, setParseState] = useState<"loading" | "parsed" | "recovered" | "language" | "tooLarge" | "parserUnavailable">(treeSitterGrammar ? "loading" : "language");
  const diffEditorRef = useRef<MonacoDiffEditor | null>(null);
  const resourceIdRef = useRef<number | null>(null);
  const viewStateKey = `hunk:${label}:${original.length}:${modified.length}`;
  const viewStateKeyRef = useRef(viewStateKey);
  viewStateKeyRef.current = viewStateKey;
  const gutterRef = useRef(modifiedGutter);
  gutterRef.current = modifiedGutter;

  const disposeEditor = (reason: MonacoDisposeReason) => {
    const diffEditor = diffEditorRef.current;
    if (diffEditor) {
      const saved = diffEditor.getModifiedEditor?.()?.saveViewState?.();
      saveReadOnlyMonacoViewState(viewStateKeyRef.current, saved);
      const model = diffEditor.getModel?.();
      diffEditor.setModel?.(null);
      model?.original?.dispose?.();
      model?.modified?.dispose?.();
      diffEditorRef.current = null;
    }
    unregisterReadOnlyMonacoEditor(resourceIdRef.current, reason);
    resourceIdRef.current = null;
  };

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setInViewport(true);
      return;
    }
    const element = containerRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        if (!visible) disposeEditor("offscreen");
        setInViewport(visible);
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => () => {
    disposeEditor("unmount");
  }, []);

  useEffect(() => {
    if (diffEditorRef.current) applyModifiedGutter(diffEditorRef.current, modifiedGutter);
  }, [modifiedGutter]);
  useEffect(() => {
    if (!inViewport) return;
    let cancelled = false;
    setLanguageReady(language === "plaintext");
    setLanguageFailed(false);
    void loadMonacoLanguage(language).then(() => {
      if (!cancelled) setLanguageReady(true);
    }).catch(() => {
      if (!cancelled) {
        setLanguageFailed(true);
        setLanguageReady(true);
      }
    });
    return () => { cancelled = true; };
  }, [inViewport, language]);

  useEffect(() => {
    if (!inViewport) return;
    let cancelled = false;
    setParseState(treeSitterGrammar ? "loading" : "language");
    void parseDiffHunkSyntax(treeSitterGrammar, original, modified).then((result) => {
      if (cancelled) return;
      setParseState(result.status === "unsupported" ? result.reason : result.recovered ? "recovered" : "parsed");
    });
    return () => { cancelled = true; };
  }, [inViewport, treeSitterGrammar, original, modified]);

  if (!inViewport) {
    return <div ref={containerRef} className="monacoDiffHunk monacoDiffHunkOffscreen" aria-label={label} style={{ height: `${height}px` }} />;
  }
  if (!languageReady || parseState === "loading") return <div ref={containerRef} className="monacoDiffLoading" role="status" style={{ minHeight: `${height}px` }}>{t("mz.loading")}</div>;
  // Defined during render so the theme exists before DiffEditor switches to it.
  const monacoTheme = ensureMonacoTheme(monaco, appearance);
  const codeSize = appearance.typography.codeFontSize;
  return (
    <div ref={containerRef} className="monacoDiffHunk" aria-label={label} data-tree-sitter-state={parseState}>
      {languageFailed && <div className="diffSyntaxFallback" role="status">{t("mz.loadFailed")}</div>}
      {treeSitterGrammar && parseState === "parserUnavailable" && <div className="diffSyntaxFallback" role="status">{t("mz.grammar")}</div>}
      {parseState === "tooLarge" && <div className="diffSyntaxFallback" role="status">{t("mz.tooLarge")}</div>}
      {parseState === "recovered" && <div className="diffSyntaxFallback" role="status">{t("mz.recovered")}</div>}
      <DiffEditor
        height={`${height}px`}
        language={languageFailed || parseState === "language" || parseState === "tooLarge" || parseState === "parserUnavailable" ? "plaintext" : language}
        original={original}
        modified={modified}
        theme={monacoTheme}
        beforeMount={(instance) => { ensureMonacoTheme(instance, appearance); }}
        onMount={(diffEditor) => {
          diffEditorRef.current = diffEditor;
          if (resourceIdRef.current === null) {
            resourceIdRef.current = registerReadOnlyMonacoEditor("hunkDiff", original, modified);
          }
          const saved = getReadOnlyMonacoViewState(viewStateKeyRef.current);
          if (saved) diffEditor.getModifiedEditor?.()?.restoreViewState?.(saved as never);
          applyModifiedGutter(diffEditor, gutterRef.current);
        }}
        options={{
          fontFamily: codeFontStack(appearance.typography),
          fontSize: codeSize,
          lineHeight: Math.round(codeSize * 1.54),
          automaticLayout: true,
          diffAlgorithm: "advanced",
          ignoreTrimWhitespace: false,
          lineNumbers: "on",
          minimap: { enabled: false },
          originalEditable: false,
          readOnly: true,
          renderSideBySide: true,
          scrollBeyondLastLine: false,
          wordWrap: "on",
        }}
      />
    </div>
  );
}
