#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { dump, load } from "js-yaml";
import {
  exportLinuxUpdatePublicKey,
  signLinuxUpdateInfo,
  verifyLinuxUpdateInfoSignature,
} from "./update-manifest-signature-policy.mjs";

const root = process.cwd();
const args = new Set(process.argv.slice(2));
const skipBuild = args.has("--skip-build");
const platformArg = process.argv.find((arg) => arg.startsWith("--platform="))?.split("=")[1];
const platform = platformArg || (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux");
const updateKey = process.env.GITCREST_UPDATE_SIGNING_KEY || process.env.LINUX_UPDATE_SIGNING_KEY;
// Only the public key belongs in Cargo's environment and the resulting binary.
delete process.env.GITCREST_UPDATE_SIGNING_KEY;
delete process.env.LINUX_UPDATE_SIGNING_KEY;
delete process.env.GITCREST_UPDATE_PUBLIC_KEY;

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

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgba(pngBytes) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (pngBytes.length < 33 || !pngBytes.subarray(0, 8).equals(sig)) {
    throw new Error("Invalid PNG header while generating Windows icon.");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset + 12 <= pngBytes.length) {
    const length = pngBytes.readUInt32BE(offset);
    const type = pngBytes.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBytes.length) break;
    const data = pngBytes.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error(`Unsupported PNG format (depth=${bitDepth}, colorType=${colorType}, interlace=${interlace}).`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const expectedRaw = height * (stride + 1);
  if (raw.length < expectedRaw) {
    throw new Error(`Truncated PNG image data (${raw.length} < ${expectedRaw}).`);
  }
  const recon = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[rowStart + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[prevRow + x] : 0;
      const c = x >= bpp && y > 0 ? recon[prevRow + x - bpp] : 0;
      let val;
      if (filter === 0) val = cur;
      else if (filter === 1) val = (cur + a) & 0xff;
      else if (filter === 2) val = (cur + b) & 0xff;
      else if (filter === 3) val = (cur + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (cur + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG scanline filter: ${filter}`);
      recon[dstRow + x] = val;
    }
  }
  if (colorType === 6) {
    return { width, height, rgba: recon };
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

function encodeRgbaToIcoDib(width, height, rgba) {
  const xorSize = width * height * 4;
  const andRowStride = Math.ceil(width / 32) * 4;
  const andSize = andRowStride * height;
  const dib = Buffer.alloc(40 + xorSize + andSize);
  dib.writeUInt32LE(40, 0);
  dib.writeInt32LE(width, 4);
  dib.writeInt32LE(height * 2, 8);
  dib.writeUInt16LE(1, 12);
  dib.writeUInt16LE(32, 14);
  dib.writeUInt32LE(0, 16);
  dib.writeUInt32LE(xorSize + andSize, 20);

  const andBase = 40 + xorSize;
  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const srcOff = (srcY * width + x) * 4;
      const xorOff = 40 + (y * width + x) * 4;
      const r = rgba[srcOff];
      const g = rgba[srcOff + 1];
      const b = rgba[srcOff + 2];
      const a = rgba[srcOff + 3];
      dib[xorOff] = b;
      dib[xorOff + 1] = g;
      dib[xorOff + 2] = r;
      dib[xorOff + 3] = a;
      if (a === 0) {
        dib[andBase + y * andRowStride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return dib;
}

/** Build a standard multi-size Windows .ico (32-bit uncompressed BGRA DIB frames for NSIS & rc.exe compatibility). */
async function ensureWindowsIcon() {
  const icoPath = join(root, "build", "icon.ico");
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const frames = [];
  for (const size of sizes) {
    const pngPath = join(root, "build", "icons", `${size}x${size}.png`);
    if (existsSync(pngPath)) {
      const { width, height, rgba } = decodePngToRgba(await readFile(pngPath));
      frames.push({ size: width, bytes: encodeRgbaToIcoDib(width, height, rgba) });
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
  return true;
}

// Preserve the v1 signature encoding used by older Linux clients. Platform, CPU,
// and the installer protocol are part of the authenticated payload.
async function signUpdateManifest(version, universal) {
  const file = { windows: "latest.yml", macos: "latest-mac.yml", linux: "latest-linux.yml" }[platform];
  const path = join(root, "dist", file);
  const manifest = load(await readFile(path, "utf8"));
  if (manifest.version !== version) throw new Error("Unexpected update manifest version.");
  const arch = { x64: "x86_64", arm64: "aarch64" }[process.arch];
  if (!arch) throw new Error(`Unsupported update architecture: ${process.arch}`);
  const signed = signLinuxUpdateInfo({
    ...manifest,
    gitcrestPlatform: platform,
    gitcrestArch: universal ? "universal" : arch,
    gitcrestUpdateFormat: 1,
  }, updateKey);
  const yaml = dump(signed, { lineWidth: -1, noRefs: true });
  if (!verifyLinuxUpdateInfoSignature(load(yaml), process.env.GITCREST_UPDATE_PUBLIC_KEY)) {
    throw new Error("Update manifest signature verification failed.");
  }
  await writeFile(path, yaml, "utf8");
}

async function main() {
  const version = await verifyVersionParity();
  if (updateKey) {
    if (skipBuild) throw new Error("Signed updates require a fresh build with the matching public key.");
    process.env.GITCREST_UPDATE_PUBLIC_KEY = exportLinuxUpdatePublicKey(updateKey);
    if (process.env.GITCREST_REQUIRE_SIGNED_UPDATES === "1") {
      const expected = (await readFile(join(root, "packaging", "update-public-key"), "utf8")).trim();
      if (process.env.GITCREST_UPDATE_PUBLIC_KEY !== expected) {
        throw new Error("Update signing key does not match the key trusted by released GitCrest clients.");
      }
    }
  } else if (process.env.GITCREST_REQUIRE_SIGNED_UPDATES === "1") {
    throw new Error("Set GITCREST_UPDATE_SIGNING_KEY or LINUX_UPDATE_SIGNING_KEY to sign desktop updates.");
  }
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
    if (!(await packageWindows(version))) return;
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
  if (updateKey) await signUpdateManifest(version, macosUniversal);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
