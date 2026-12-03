/// <reference lib="webworker" />
import type { Parser, Tree } from "@willbooster/web-tree-sitter";
import { loadGrammarModule, type LanguageDefinition } from "../../languages";
import type { SourceStructureResult } from "./tree-sitter";

export const TREE_SITTER_WORKER_PROTOCOL_VERSION = 1;
const MAX_PARSE_CODE_UNITS = 250_000;

export interface WorkerLanguagePayload {
  id: string;
  name: string;
  version: string;
  source: "builtin" | "plugin";
  extensions: string[];
  fileNames?: string[];
  monacoLanguage: string;
  syntax: LanguageDefinition["syntax"];
  structure: LanguageDefinition["structure"];
  grammar: { url: string } | { bytes: Uint8Array } | null;
}

export interface TreeSitterWorkerRequest {
  protocolVersion: typeof TREE_SITTER_WORKER_PROTOCOL_VERSION;
  requestId: number;
  revision: string;
  language: WorkerLanguagePayload;
  original: string;
  modified: string;
}

export interface TreeSitterWorkerResponse {
  protocolVersion: typeof TREE_SITTER_WORKER_PROTOCOL_VERSION;
  requestId: number;
  revision: string;
  result: SourceStructureResult;
}

function hydrateLanguage(payload: WorkerLanguagePayload): LanguageDefinition {
  const grammar = payload.grammar === null
    ? undefined
    : "url" in payload.grammar
      ? { url: payload.grammar.url }
      : { bytes: async () => payload.grammar && "bytes" in payload.grammar ? payload.grammar.bytes : new Uint8Array() };

  return {
    id: payload.id,
    name: payload.name,
    version: payload.version,
    source: payload.source,
    extensions: payload.extensions,
    fileNames: payload.fileNames,
    monacoLanguage: payload.monacoLanguage,
    syntax: payload.syntax,
    structure: payload.structure,
    grammar,
  };
}

async function handleParse(request: TreeSitterWorkerRequest): Promise<SourceStructureResult> {
  if (request.original.length + request.modified.length > MAX_PARSE_CODE_UNITS) {
    return { status: "unsupported", reason: "tooLarge" };
  }
  const language = hydrateLanguage(request.language);
  let loader: Awaited<ReturnType<typeof loadGrammarModule>>;
  try {
    loader = await loadGrammarModule();
  } catch {
    return { status: "unsupported", reason: "parserUnavailable" };
  }

  const fromText = [loader.declarationsFromText(language, request.original), loader.declarationsFromText(language, request.modified)];
  if (fromText[0] && fromText[1]) {
    return { status: "parsed", original: fromText[0], modified: fromText[1], recovered: false };
  }

  let parser: Parser | undefined;
  let originalTree: Tree | null | undefined;
  let modifiedTree: Tree | null | undefined;
  try {
    parser = await loader.createParser(language);
    originalTree = parser.parse(request.original);
    modifiedTree = parser.parse(request.modified);
    if (!originalTree || !modifiedTree) {
      return { status: "unsupported", reason: "parserUnavailable" };
    }
    return {
      status: "parsed",
      original: loader.declarationsFromTree(language, originalTree.rootNode),
      modified: loader.declarationsFromTree(language, modifiedTree.rootNode),
      recovered: originalTree.rootNode.hasError || modifiedTree.rootNode.hasError,
    };
  } catch {
    return { status: "unsupported", reason: "parserUnavailable" };
  } finally {
    originalTree?.delete();
    modifiedTree?.delete();
    parser?.delete();
  }
}

self.addEventListener("message", (event: MessageEvent<TreeSitterWorkerRequest>) => {
  const request = event.data;
  if (!request || request.protocolVersion !== TREE_SITTER_WORKER_PROTOCOL_VERSION) return;
  void handleParse(request).then((result) => {
    const response: TreeSitterWorkerResponse = {
      protocolVersion: TREE_SITTER_WORKER_PROTOCOL_VERSION,
      requestId: request.requestId,
      revision: request.revision,
      result,
    };
    self.postMessage(response);
  });
});
