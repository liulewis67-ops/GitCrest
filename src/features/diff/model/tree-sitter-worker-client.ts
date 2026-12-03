import type { LanguageDefinition } from "../../languages";
import { parseSourceStructure, type SourceStructureResult } from "./tree-sitter";
import {
  TREE_SITTER_WORKER_PROTOCOL_VERSION,
  type TreeSitterWorkerRequest,
  type TreeSitterWorkerResponse,
  type WorkerLanguagePayload,
} from "./tree-sitter.worker";

const MAX_IN_FLIGHT_JOBS = 8;

interface PendingJob {
  key: string;
  requestId: number;
  resolve: (result: SourceStructureResult) => void;
}

let workerInstance: Worker | null = null;
let workerDisabled = false;
let pageHideBound = false;
let nextRequestId = 1;
const pendingById = new Map<number, PendingJob>();
const inFlightByKey = new Map<string, Promise<SourceStructureResult>>();

function recycleWorker(fallbackReason: "parserUnavailable" = "parserUnavailable"): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  const jobs = [...pendingById.values()];
  pendingById.clear();
  for (const job of jobs) {
    inFlightByKey.delete(job.key);
    job.resolve({ status: "unsupported", reason: fallbackReason });
  }
}

function getWorker(): Worker | null {
  if (workerDisabled || typeof Worker === "undefined") return null;
  if (workerInstance) return workerInstance;
  try {
    const worker = new Worker(new URL("./tree-sitter.worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<TreeSitterWorkerResponse>) => {
      const response = event.data;
      if (!response || response.protocolVersion !== TREE_SITTER_WORKER_PROTOCOL_VERSION) return;
      const job = pendingById.get(response.requestId);
      if (!job) return;
      pendingById.delete(response.requestId);
      inFlightByKey.delete(job.key);
      job.resolve(response.result);
    });
    worker.addEventListener("error", () => {
      workerDisabled = true;
      recycleWorker("parserUnavailable");
    });
    workerInstance = worker;
    if (!pageHideBound && typeof window !== "undefined") {
      pageHideBound = true;
      window.addEventListener("pagehide", disposeTreeSitterWorker);
    }
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

async function serializeLanguage(language: LanguageDefinition): Promise<WorkerLanguagePayload> {
  const grammar = !language.grammar
    ? null
    : "url" in language.grammar
      ? { url: language.grammar.url }
      : { bytes: await language.grammar.bytes() };
  return {
    id: language.id,
    name: language.name,
    version: language.version,
    source: language.source,
    extensions: language.extensions,
    fileNames: language.fileNames,
    monacoLanguage: language.monacoLanguage,
    syntax: language.syntax,
    structure: language.structure,
    grammar,
  };
}

/**
 * Parses source structure off the main UI thread using a dedicated Tree-sitter Web Worker.
 * Deduplicates identical in-flight requests by key and falls back cleanly when Workers are unavailable.
 */
export function parseSourceStructureInWorker(
  language: LanguageDefinition | undefined,
  revision: string,
  original: string,
  modified: string,
): Promise<SourceStructureResult> {
  if (!language) return Promise.resolve({ status: "unsupported", reason: "language" });

  // Markdown structure uses lightweight text scanning without WASM; keep fast path local.
  if (language.structure.type === "markdown") {
    return parseSourceStructure(language, original, modified);
  }

  const key = `${language.id}\u0000${language.version}\u0000${revision}`;
  const existing = inFlightByKey.get(key);
  if (existing) return existing;

  const worker = getWorker();
  if (!worker) {
    return parseSourceStructure(language, original, modified);
  }

  // Bound queued/in-flight work so rapid file switching cannot saturate the worker.
  if (pendingById.size >= MAX_IN_FLIGHT_JOBS) {
    const oldestId = pendingById.keys().next().value;
    if (oldestId !== undefined) {
      const oldest = pendingById.get(oldestId);
      pendingById.delete(oldestId);
      if (oldest) {
        inFlightByKey.delete(oldest.key);
        oldest.resolve({ status: "unsupported", reason: "parserUnavailable" });
      }
    }
  }

  const requestId = nextRequestId++;
  const promise = new Promise<SourceStructureResult>((resolve) => {
    pendingById.set(requestId, { key, requestId, resolve });
    void serializeLanguage(language).then((serialized) => {
      if (!pendingById.has(requestId)) return;
      const activeWorker = getWorker();
      if (!activeWorker) {
        pendingById.delete(requestId);
        inFlightByKey.delete(key);
        void parseSourceStructure(language, original, modified).then(resolve);
        return;
      }
      const message: TreeSitterWorkerRequest = {
        protocolVersion: TREE_SITTER_WORKER_PROTOCOL_VERSION,
        requestId,
        revision,
        language: serialized,
        original,
        modified,
      };
      activeWorker.postMessage(message);
    }).catch(() => {
      pendingById.delete(requestId);
      inFlightByKey.delete(key);
      resolve({ status: "unsupported", reason: "parserUnavailable" });
    });
  });

  inFlightByKey.set(key, promise);
  return promise;
}

export function disposeTreeSitterWorker(): void {
  recycleWorker("parserUnavailable");
}
