// Local debugging launcher for the native NSH + GPUI desktop app and Rust core.
//
//   pnpm debug                 run gitcrest-desktop (debug) with RUST_LOG=info,RUST_BACKTRACE=1
//   pnpm debug:core            build and run only gitcrest-core HTTP API on a fixed port
//
// Options: --skip-core-build, --core-port <n> (core-only, default 47800).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const coreManifestPath = join(root, "crates", "gitcrest-core", "Cargo.toml");
const desktopManifestPath = join(root, "crates", "gitcrest-desktop", "Cargo.toml");
const coreExecutable = join(root, "target", "debug", process.platform === "win32" ? "gitcrest-core.exe" : "gitcrest-core");

const args = process.argv.slice(2);
const coreOnly = args.includes("--core-only");
const skipCoreBuild = args.includes("--skip-core-build");
const corePortIndex = args.indexOf("--core-port");
const corePort = corePortIndex >= 0 ? Number(args[corePortIndex + 1]) : 47800;
if (!Number.isInteger(corePort) || corePort <= 0 || corePort > 65_535) {
  fail(`--core-port needs a port number, got "${args[corePortIndex + 1] ?? ""}".`);
}

const debugEnv = { ...process.env, RUST_BACKTRACE: process.env.RUST_BACKTRACE ?? "1" };
process.on("SIGINT", () => {});

const databaseDirectory = join(tmpdir(), "gitcrest-debug");
await mkdir(databaseDirectory, { recursive: true });
const databasePath = process.env.GITCREST_DATABASE_PATH ?? join(databaseDirectory, "gitcrest.sqlite");

if (coreOnly) {
  if (!skipCoreBuild) {
    log("Building gitcrest-core (debug)…");
    const code = await run("cargo", ["build", "--manifest-path", coreManifestPath], debugEnv);
    if (code !== 0) fail(`cargo build failed with exit code ${code}.`);
  }
  if (!existsSync(coreExecutable)) fail(`No core binary at ${coreExecutable}. Run without --skip-core-build.`);
  const token = "debug-token";
  log([
    "Starting gitcrest-core alone. Press Ctrl+C to stop.",
    `  API        http://127.0.0.1:${corePort}`,
    `  Token      ${token}   (read-write; local debugging only)`,
    `  Database   ${databasePath}`,
    `  Try        curl -H "Authorization: Bearer ${token}" http://127.0.0.1:${corePort}/api/version`,
  ].join("\n"));
  const code = await run(coreExecutable, [], {
    ...debugEnv,
    GITCREST_HOST: "127.0.0.1",
    GITCREST_PORT: String(corePort),
    GITCREST_DATABASE_PATH: databasePath,
    GITCREST_AUTH_TOKEN: token,
    GITCREST_READONLY_TOKEN: `${token}-readonly`,
    GITCREST_CONFLICT_TOKEN: `${token}-conflict`,
    GITCREST_CORS_ORIGIN: "http://localhost:5173",
  }, ["pipe", "inherit", "inherit"]);
  process.exit(code);
}

log([
  "Starting GitCrest Native Desktop (NSH + GPUI) in debug mode. Press Ctrl+C to stop.",
  `  Database   ${databasePath}`,
  `  RUST_LOG   ${process.env.RUST_LOG ?? "info"}`,
].join("\n"));
const code = await run("cargo", ["run", "--manifest-path", desktopManifestPath], {
  ...debugEnv,
  RUST_LOG: process.env.RUST_LOG ?? "info",
  GITCREST_DATABASE_PATH: databasePath,
});
process.exit(code);

function run(command, commandArgs, env, stdio = "inherit") {
  return new Promise((resolvePromise) => {
    const child = spawn(command, commandArgs, { cwd: root, env, stdio });
    child.on("error", (error) => fail(`Could not start ${command}: ${error.message}`));
    child.on("exit", (exitCode, signal) => resolvePromise(exitCode ?? (signal ? 1 : 0)));
  });
}

function log(message) {
  console.log(`\n[debug] ${message.replaceAll("\n", "\n[debug] ")}\n`);
}

function fail(message) {
  console.error(`[debug] ${message}`);
  process.exit(1);
}
