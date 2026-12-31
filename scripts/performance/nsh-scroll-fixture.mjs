// Standalone, reusable fixture for windows-nsh-scroll.ps1 -Repository <path>.
// Never modify an existing directory, even if it looks like a previous fixture.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"].some((key) => process.env[key])) {
  throw new Error("Run the fixture generator outside a Git hook or overridden Git worktree");
}
const repo = process.argv[2] ? resolve(process.argv[2]) : join(mkdtempSync(join(tmpdir(), "gitcrest-scroll-")), "fixture");
mkdirSync(repo);
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
git("init", "--quiet", "-b", "main");
git("config", "core.autocrlf", "false");
const importer = spawn("git", ["fast-import", "--quiet"], {
  cwd: repo, windowsHide: true, stdio: ["pipe", "ignore", "inherit"],
});
const finished = once(importer, "close");
async function write(data) {
  if (!importer.stdin.write(data)) await once(importer.stdin, "drain");
}
function pathFor(i) {
  if (!i) return "000-main.rs";
  const file = `module-${String(i).padStart(5, "0")}.rs`;
  return i < 500 ? file : `src/pkg-${Math.floor(i / 100)}/${file}`;
}
await write("blob\nmark :1\ndata 12\nfn main() {}\n");
for (let i = 0; i < 100_000; i++) {
  // Keep the 50k-file tree stable. Interleave topic branches and merges
  // so the visible graph exercises curved edges as well as straight lines.
  const mark = i + 2;
  const topic = i % 10 === 5;
  const merge = i % 10 === 8;
  const parent = mark - (i % 10 === 6 ? 2 : 1);
  const subject = `${merge ? "Merge" : "Update"} module ${i} in the workspace`;
  await write(`commit refs/heads/${topic ? "topic" : "main"}\nmark :${mark}\ncommitter Author ${i % 12} <bench@example.invalid> ${1700000000 + i} +0000\ndata ${subject.length}\n${subject}\n`);
  if (i) await write(`from :${parent}\n`);
  if (merge) await write(`merge :${mark - 3}\n`);
  if (!i) {
    for (let j = 0; j < 50_000; j++) await write(`M 100644 :1 ${pathFor(j)}\n`);
  }
  await write("\n");
}
importer.stdin.end("done\n");
if ((await finished)[0] !== 0) throw new Error("fast-import failed");
git("reset", "--hard", "--quiet", "main");
for (let i = 1; i < 10_000; i++) writeFileSync(join(repo, pathFor(i)), `fn change_${i}() {}\n`);
const lines = Array.from({ length: 10_000 }, (_, i) => `pub fn compute_${i}() -> u32 { let n = ${i}; n + 4 }\n`);
writeFileSync(join(repo, pathFor(0)), lines.join(""));
if (git("rev-list", "--count", "HEAD").trim() !== "100000" ||
    git("ls-files").trim().split("\n").length !== 50_000 ||
    git("diff", "--name-only").trim().split("\n").length !== 10_000) {
  throw new Error("Unexpected fixture size");
}
console.log(repo);
