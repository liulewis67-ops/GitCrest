// Pure TS commit message composition & sensitive file guard (zero React dependency).

export {
  composeCommitMessage,
  splitCommitMessage,
} from "../../../src/features/commits/model/commit-message";

const SENSITIVE_PATH =
  /(^|\/)(\.env(?:\.|$)|id_(?:rsa|dsa|ed25519)(?:$|\.)|[^/]+\.(?:pem|key|p12|pfx)|credentials(?:\.|$)|secrets?\.)/i;

export function getSensitiveCommitPaths(paths: readonly string[]): string[] {
  return paths.filter((path) => SENSITIVE_PATH.test(path));
}

export function isSensitiveCommitPath(path: string): boolean {
  return SENSITIVE_PATH.test(path);
}
