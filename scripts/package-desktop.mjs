#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { dump } from "js-yaml";

const root = process.cwd();
const args = new Set(process.argv.slice(2));
const skipBuild = args.has("--skip-build");
const platformArg = process.argv.find((arg) => arg.startsWith("--platform="))?.split("=")[1];
const platform = platformArg || (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux");

async function verifyVersionParity() {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const version = pkg.version;
  const nsh = JSON.parse(await readFile(join(root, "nsh-app", "nsh.json"), "utf8"));
  if (nsh.version !== version) {
    throw new Error(`Version mismatch: package.json (${version}) != nsh-app/nsh.json (${nsh.version})`);
  }
  const cargoFiles = [
    "crates/gitcrest-core/Cargo.toml",
    "crates/gitcrest-syntax/Cargo.toml",
    "ext/gitcrest-nshm/Cargo.toml",
    "crates/gitcrest-desktop/Cargo.toml",
  ];
  for (const rel of cargoFiles) {
    const content = await readFile(join(root, rel), "utf8");
    const match = content.match(/^version\s*=\s*"([^"]+)"/m);
    if (!match || match[1] !== version) {
      throw new Error(`Version mismatch: package.json (${version}) != ${rel} (${match?.[1] ?? "missing"})`);
    }
  }
  return version;
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(" ")} failed with exit code ${result.status}`);
  }
}

/** Build a multi-size Windows .ico (PNG-encoded frames) directly from build/icons/*.png. */
async function ensureWindowsIcon() {
  const icoPath = join(root, "build", "icon.ico");
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const frames = [];
  for (const size of sizes) {
    const pngPath = join(root, "build", "icons", `${size}x${size}.png`);
    if (existsSync(pngPath)) {
      frames.push({ size, bytes: await readFile(pngPath) });
    }
  }
  if (frames.length === 0) return undefined;

  const headerSize = 6 + frames.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(frames.length, 4);

  let offset = headerSize;
  frames.forEach((frame, index) => {
    const pos = 6 + index * 16;
    header.writeUInt8(frame.size >= 256 ? 0 : frame.size, pos);
    header.writeUInt8(frame.size >= 256 ? 0 : frame.size, pos + 1);
    header.writeUInt8(0, pos + 2);
    header.writeUInt8(0, pos + 3);
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(frame.bytes.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += frame.bytes.length;
  });

  await writeFile(icoPath, Buffer.concat([header, ...frames.map((f) => f.bytes)]));
  return icoPath;
}

function findMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    "makensis",
    "C:\\Program Files (x86)\\NSIS\\makensis.exe",
    "C:\\Program Files\\NSIS\\makensis.exe",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["/VERSION"], { stdio: "ignore" });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return undefined;
}

function findSigntool() {
  const candidates = [
    process.env.SIGNTOOL,
    "signtool",
    "C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.26100.0\\x64\\signtool.exe",
    "C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.22621.0\\x64\\signtool.exe",
    "C:\\Program Files (x86)\\Windows Kits\\10\\App Certification Kit\\signtool.exe",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["sign", "/?"], { stdio: "ignore" });
    if (!probe.error) return candidate;
  }
  return undefined;
}

async function signWindowsBinaryIfConfigured(filePath) {
  const cscLink = (process.env.WINDOWS_CSC_LINK || process.env.CSC_LINK || "").trim();
  if (!cscLink) return false;
  const signtool = findSigntool();
  if (!signtool) {
    throw new Error("WINDOWS_CSC_LINK is configured, but signtool.exe was not found.");
  }
  const timestampUrl = process.env.WINDOWS_TIMESTAMP_URL || "http://timestamp.digicert.com";
  const password = process.env.WINDOWS_CSC_KEY_PASSWORD || process.env.CSC_KEY_PASSWORD || "";
  let pfxPath = cscLink;
  let tempPfx = false;
  if (!existsSync(cscLink)) {
    pfxPath = join(root, "dist", ".windows-signing-cert.pfx");
    const raw = cscLink.replace(/^data:[^;]+;base64,/i, "");
    await writeFile(pfxPath, Buffer.from(raw, "base64"));
    tempPfx = true;
  }
  try {
    const signArgs = [
      "sign",
      "/fd",
      "SHA256",
      "/tr",
      timestampUrl,
      "/td",
      "SHA256",
      "/f",
      pfxPath,
      ...(password ? ["/p", password] : []),
      filePath,
    ];
    run(signtool, signArgs);
    return true;
  } finally {
    if (tempPfx && existsSync(pfxPath)) {
      const { unlink } = await import("node:fs/promises");
      await unlink(pfxPath).catch(() => {});
    }
  }
}

async function emitWindowsManifest(distDir, version, installerPath) {
  const sha512 = createHash("sha512").update(await readFile(installerPath)).digest("base64");
  const size = (await stat(installerPath)).size;
  const url = basename(installerPath);
  const manifest = {
    version,
    files: [{ url, sha512, size }],
    path: url,
    sha512,
    releaseDate: new Date().toISOString(),
  };
  await writeFile(join(distDir, "latest.yml"), dump(manifest, { lineWidth: -1, noRefs: true }), "utf8");
}

async function packageWindows(version) {
  const releaseExe = join(root, "crates", "gitcrest-desktop", "target", "release", "gitcrest-desktop.exe");
  if (!existsSync(releaseExe)) {
    throw new Error(`Release binary not found at ${releaseExe}`);
  }
  const distDir = join(root, "dist");
  const unpackedDir = join(distDir, "win-unpacked");
  await mkdir(unpackedDir, { recursive: true });
  const targetExe = join(unpackedDir, "GitCrest.exe");
  await copyFile(releaseExe, targetExe);
  await signWindowsBinaryIfConfigured(targetExe);
  const exeBytes = (await stat(targetExe)).size;
  console.log(`Staged ${targetExe} (${(exeBytes / (1024 * 1024)).toFixed(2)} MiB)`);

  const icoPath = await ensureWindowsIcon();
  const makensis = findMakensis();
  const outInstaller = join(distDir, `GitCrest-Setup-${version}.exe`);
  if (!makensis) {
    if (process.env.CI || args.has("--require-installer")) {
      throw new Error("makensis (NSIS) is required to build the Windows installer.");
    }
    console.warn("makensis not found locally; skipped NSIS installer creation (unpacked GitCrest.exe is ready).");
    return;
  }

  const nsisArgs = [
    `/DPRODUCT_VERSION=${version}`,
    `/DSOURCE_DIR=${resolve(unpackedDir)}`,
    `/DOUT_FILE=${resolve(outInstaller)}`,
    ...(icoPath ? [`/DICON_FILE=${resolve(icoPath)}`] : []),
    resolve(root, "packaging", "windows", "gitcrest.nsi"),
  ];
  run(makensis, nsisArgs);
  await signWindowsBinaryIfConfigured(outInstaller);
  await emitWindowsManifest(distDir, version, outInstaller);
  const installerBytes = (await stat(outInstaller)).size;
  console.log(`Built NSIS installer: ${outInstaller} (${(installerBytes / (1024 * 1024)).toFixed(2)} MiB)`);
}

async function main() {
  const version = await verifyVersionParity();
  const macosUniversal = platform === "macos" && process.env.GITCREST_MACOS_UNIVERSAL === "1";
  if (!skipBuild) {
    if (macosUniversal) {
      for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin"]) {
        console.log(`Building gitcrest-desktop v${version} (${target}, release)...`);
        run("cargo", [
          "build",
          "--manifest-path",
          "crates/gitcrest-desktop/Cargo.toml",
          "--release",
          "--target",
          target,
        ]);
      }
    } else {
      console.log(`Building gitcrest-desktop v${version} (release)...`);
      run("cargo", ["build", "--manifest-path", "crates/gitcrest-desktop/Cargo.toml", "--release"]);
    }
  }

  if (platform === "windows") {
    await packageWindows(version);
  } else if (platform === "macos") {
    run("bash", [join(root, "packaging", "macos", "package.sh")], {
      env: { ...process.env, GITCREST_VERSION: version },
    });
  } else if (platform === "linux") {
    run("bash", [join(root, "packaging", "linux", "package.sh")], {
      env: { ...process.env, GITCREST_VERSION: version },
    });
  } else {
    throw new Error(`Unsupported platform: ${platform}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
