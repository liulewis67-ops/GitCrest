import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = process.cwd();
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const expectedVersion = pkg.version;
const output = resolve(process.env.GITCREST_PACKAGED_OUTPUT ?? join(root, "dist"));

let appData;
let installDirectory;
let diskImageMountPoint;
let diskImageMounted = false;
let executable;

try {
  appData = await mkdtemp(join(tmpdir(), "gitcrest-nsh-smoke-"));
  const dbPath = join(appData, "gitcrest.sqlite");

  if (process.platform === "win32") {
    const installer = await findOptionalWindowsInstaller(output);
    if (installer) {
      await assertArtifactSize(installer, 50 * 1024 * 1024);
      installDirectory = join(appData, "installed");
      // Simulate an Electron v0.1.13 installation to verify upgrade cleanup preserves user data.
      await mkdir(join(installDirectory, "resources", "bin"), { recursive: true });
      await writeFile(join(installDirectory, "resources", "app.asar"), "legacy-electron-asar");
      await writeFile(join(installDirectory, "resources", "bin", "gitcrest-core.exe"), "legacy-sidecar");
      await writeFile(join(installDirectory, "LICENSE.electron.txt"), "legacy-license");
      await writeFile(join(installDirectory, "ffmpeg.dll"), "legacy-ffmpeg");

      await runProcess(installer, ["/S", `/D=${installDirectory}`]);
      executable = join(installDirectory, "GitCrest.exe");
      assert.equal(existsSync(executable), true, "NSIS installer should place GitCrest.exe in installDirectory");
      const stage = join(appData, "update stage");
      await mkdir(stage);
      await runProcess(installer, ["/S", "--gitcrest-stage"], { ...process.env, GITCREST_UPDATE_STAGE: stage });
      assert.deepEqual(await readdir(stage), ["GitCrest.exe"], "Staging must only extract the new binary");
      assert.ok((await readFile(executable)).equals(await readFile(join(stage, "GitCrest.exe"))));
      assert.equal(
        existsSync(join(installDirectory, "resources", "app.asar")),
        false,
        "Upgrade installer must remove legacy Electron resources/app.asar",
      );
      assert.equal(
        existsSync(join(installDirectory, "LICENSE.electron.txt")),
        false,
        "Upgrade installer must remove legacy Electron runtime files",
      );
      assert.equal(
        existsSync(join(installDirectory, "ffmpeg.dll")),
        false,
        "Upgrade installer must remove legacy Chromium ffmpeg.dll",
      );
    } else {
      executable = join(output, "win-unpacked", "GitCrest.exe");
      if (!existsSync(executable)) {
        executable = join(root, "crates", "gitcrest-desktop", "target", "release", "gitcrest-desktop.exe");
      }
      assert.equal(existsSync(executable), true, `No native Windows executable found in ${output} or target/release`);
    }
  } else if (process.platform === "darwin") {
    const dmg = await findMacDiskImage(output);
    const macMaxBytes = process.env.GITCREST_MACOS_UNIVERSAL === "1" ? 90 * 1024 * 1024 : 50 * 1024 * 1024;
    await assertArtifactSize(dmg, macMaxBytes);
    installDirectory = join(appData, "installed");
    diskImageMountPoint = join(appData, "mounted");
    await mkdir(installDirectory);
    await mkdir(diskImageMountPoint);
    await runProcess("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", diskImageMountPoint]);
    diskImageMounted = true;
    const mountedApp = join(diskImageMountPoint, "GitCrest.app");
    assert.equal(existsSync(mountedApp), true, "macOS DMG should contain GitCrest.app");
    const installedApp = join(installDirectory, "GitCrest.app");
    await runProcess("ditto", [mountedApp, installedApp]);
    await runProcess("codesign", ["--verify", "--deep", "--strict", installedApp]);
    executable = join(installedApp, "Contents", "MacOS", "GitCrest");
    assert.equal(existsSync(executable), true, "GitCrest binary should exist inside GitCrest.app");
  } else {
    executable = await findLinuxAppImage(output);
    await assertArtifactSize(executable, 50 * 1024 * 1024);
  }

  const baseEnv = {
    ...process.env,
    ...(process.platform === "linux" ? { APPIMAGE_EXTRACT_AND_RUN: "1" } : {}),
    GITCREST_DATABASE_PATH: dbPath,
  };
  if (process.env.GITCREST_REQUIRE_SIGNED_UPDATES === "1") {
    const manifest = { win32: "latest.yml", darwin: "latest-mac.yml", linux: "latest-linux.yml" }[process.platform];
    baseEnv.GITCREST_SMOKE_UPDATE_MANIFEST = await readFile(join(output, manifest), "utf8");
  }

  // 1. Version verification
  const ver = await runProcessCapture(executable, ["--version"], baseEnv, 15_000);
  assert.equal(ver.code, 0, `--version should exit 0, got ${ver.code}: ${ver.stderr}`);
  assert.match(ver.stdout, new RegExp(`GitCrest\\s+${expectedVersion.replaceAll(".", "\\.")}`), "version output should match package.json");

  // 2. Single-binary in-process CoreEngine + embedded bundle.nshc smoke test
  const smoke = await runProcessCapture(executable, ["--smoke-test"], baseEnv, 20_000);
  assert.equal(smoke.code, 0, `--smoke-test should exit 0, got ${smoke.code}: ${smoke.stderr}`);
  const payload = JSON.parse(smoke.stdout.trim().split(/\r?\n/).pop());
  assert.equal(payload.ok, true, "smoke payload should report ok=true");
  assert.equal(payload.version, expectedVersion, "smoke payload version should match");
  if (process.env.GITCREST_REQUIRE_SIGNED_UPDATES === "1") {
    assert.equal(payload.updateEnabled, true, "Packaged GitCrest must support in-app updates");
  }
  assert.equal(payload.appId, "com.lewis.gitcrest", "smoke payload appId should match com.lewis.gitcrest");
  assert.ok(payload.bundleBytes > 1024, "embedded QuickJS bundle.nshc should be present");
  assert.equal(existsSync(dbPath), true, "SQLite database should be initialized at GITCREST_DATABASE_PATH");

  // 3. GIT_ASKPASS single-binary self-execution pipe test (must exit quickly with zero GUI launch)
  const askpassStart = Date.now();
  const askpass = await runProcessCapture(
    executable,
    ["Username for 'https://gitcrest-smoke-nonexistent.invalid'"],
    { ...baseEnv, GITCREST_GIT_ASKPASS: "1" },
    5_000,
  );
  const askpassMs = Date.now() - askpassStart;
  assert.equal(askpass.code, 1, "GIT_ASKPASS for unknown host should exit with code 1 without hanging");
  assert.ok(askpassMs < 3_000, `GIT_ASKPASS self-execution took ${askpassMs}ms (expected < 3000ms)`);

  console.log(
    `Packaged NSH native smoke passed: ${executable} (v${payload.version}, bundle=${payload.bundleBytes}B, coreStartup=${payload.startupMs}ms, askpass=${askpassMs}ms)`,
  );
} finally {
  try {
    if (installDirectory && process.platform === "win32") {
      const uninstaller = join(installDirectory, "Uninstall GitCrest.exe");
      if (existsSync(uninstaller)) await runProcess(uninstaller, ["/S"]);
    }
  } finally {
    try {
      if (diskImageMounted && diskImageMountPoint) {
        await runProcess("hdiutil", ["detach", diskImageMountPoint]);
        diskImageMounted = false;
      }
    } finally {
      if (appData) {
        await removeTemporaryDirectory(appData);
      }
    }
  }
}

async function assertArtifactSize(filePath, maxBytes) {
  const bytes = (await stat(filePath)).size;
  const mib = (bytes / (1024 * 1024)).toFixed(2);
  assert.ok(bytes > 0 && bytes <= maxBytes, `${filePath} is ${mib} MiB, outside limit ${(maxBytes / (1024 * 1024)).toFixed(0)} MiB`);
  console.log(`Artifact size verified: ${filePath} = ${mib} MiB`);
}

async function findOptionalWindowsInstaller(distPath) {
  if (!existsSync(distPath)) return undefined;
  const entries = await readdir(distPath, { withFileTypes: true });
  const installers = entries
    .filter((entry) => entry.isFile() && /^GitCrest[ -]Setup[ -].*\.exe$/i.test(entry.name))
    .map((entry) => join(distPath, entry.name));
  return installers.sort((a, b) => b.localeCompare(a))[0];
}

async function findMacDiskImage(distPath) {
  const entries = await readdir(distPath, { withFileTypes: true });
  const images = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".dmg"))
    .map((entry) => join(distPath, entry.name));
  assert.ok(images.length > 0, `a macOS DMG should exist in ${distPath}`);
  return images.sort((a, b) => b.localeCompare(a))[0];
}

async function findLinuxAppImage(distPath) {
  const entries = await readdir(distPath, { withFileTypes: true });
  const images = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".appimage"))
    .map((entry) => join(distPath, entry.name));
  assert.ok(images.length > 0, `a Linux AppImage should exist in ${distPath}`);
  return images.sort((a, b) => b.localeCompare(a))[0];
}

function runProcess(command, args, env = process.env) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: "inherit", env, windowsHide: true });
    const timeout = setTimeout(() => child.kill(), 120_000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectPromise(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${command} exited with code ${code ?? "null"} and signal ${signal ?? "none"}`));
    });
  });
}

function runProcessCapture(command, args, env, timeoutMs) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    const timeout = setTimeout(() => {
      child.kill();
      rejectPromise(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectPromise(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

async function removeTemporaryDirectory(path) {
  const deadline = Date.now() + 5_000;
  let lastError;
  while (existsSync(path) && Date.now() < deadline) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch (error) {
      lastError = error;
    }
    if (existsSync(path)) await new Promise((r) => setTimeout(r, 100));
  }
  if (existsSync(path) && lastError) throw lastError;
}
