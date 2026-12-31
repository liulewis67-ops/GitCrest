#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION="${GITCREST_VERSION:-$(node -p "JSON.parse(require('fs').readFileSync('$ROOT_DIR/package.json','utf8')).version")}"
LINUX_ARCH="${GITCREST_LINUX_ARCH:-$(uname -m)}"
BIN_PATH="$ROOT_DIR/crates/gitcrest-desktop/target/release/gitcrest-desktop"
DIST_DIR="$ROOT_DIR/dist"
APPDIR="$DIST_DIR/linux-unpacked"
APPIMAGE_PATH="$DIST_DIR/GitCrest-${VERSION}-${LINUX_ARCH}.AppImage"

if [[ ! -x "$BIN_PATH" ]]; then
  echo "Release binary not found at $BIN_PATH. Build gitcrest-desktop --release first." >&2
  exit 1
fi

rm -rf "$APPDIR" "$APPIMAGE_PATH"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/resources" "$APPDIR/usr/share/icons/hicolor/256x256/apps"

cp "$BIN_PATH" "$APPDIR/usr/bin/gitcrest"
chmod +x "$APPDIR/usr/bin/gitcrest"
cp "$ROOT_DIR/packaging/linux/gitcrest.desktop" "$APPDIR/gitcrest.desktop"
cp "$ROOT_DIR/build/icons/256x256.png" "$APPDIR/gitcrest.png"
cp "$ROOT_DIR/build/icons/256x256.png" "$APPDIR/usr/share/icons/hicolor/256x256/apps/gitcrest.png"

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
SELF="$(readlink -f "$0")"
HERE="$(dirname "$SELF")"
export APPDIR="$HERE"
export GITCREST_RESOURCES_DIR="$HERE/resources"
exec "$HERE/usr/bin/gitcrest" "$@"
EOF
chmod +x "$APPDIR/AppRun"

# Embed Ed25519 update verification public key if a signing key is configured.
if [[ -n "${GITCREST_UPDATE_PUBLIC_KEY:-}" || -n "${LINUX_UPDATE_SIGNING_KEY:-}" ]]; then
  node --input-type=module - "$APPDIR/resources/gitcrest-update-public-key" <<'NODE'
import { writeFile } from 'node:fs/promises';
import { exportLinuxUpdatePublicKey } from './scripts/update-manifest-signature-policy.mjs';
const out = process.argv[2];
const pub = process.env.GITCREST_UPDATE_PUBLIC_KEY || exportLinuxUpdatePublicKey(process.env.LINUX_UPDATE_SIGNING_KEY);
await writeFile(out, `${pub}\n`, 'utf8');
NODE
  mkdir -p "$APPDIR/usr/bin/resources"
  cp "$APPDIR/resources/gitcrest-update-public-key" "$APPDIR/usr/bin/resources/gitcrest-update-public-key"
fi

APPIMAGETOOL="${APPIMAGETOOL:-$(command -v appimagetool || true)}"
if [[ -z "$APPIMAGETOOL" ]]; then
  APPIMAGETOOL="$DIST_DIR/.tools/appimagetool-${LINUX_ARCH}.AppImage"
  if [[ ! -x "$APPIMAGETOOL" ]]; then
    mkdir -p "$DIST_DIR/.tools"
    APPIMAGETOOL_URL="${APPIMAGETOOL_URL:-https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-${LINUX_ARCH}.AppImage}"
    curl -fsSL "$APPIMAGETOOL_URL" -o "$APPIMAGETOOL"
    if [[ -n "${APPIMAGETOOL_SHA256:-}" ]]; then
      echo "${APPIMAGETOOL_SHA256}  ${APPIMAGETOOL}" | sha256sum -c -
    fi
    chmod +x "$APPIMAGETOOL"
  fi
fi

ARCH="${LINUX_ARCH}" APPIMAGE_EXTRACT_AND_RUN=1 "$APPIMAGETOOL" "$APPDIR" "$APPIMAGE_PATH"
chmod +x "$APPIMAGE_PATH"

# Generate latest-linux.yml manifest
node --input-type=module - "$DIST_DIR" "$VERSION" "$APPIMAGE_PATH" <<'NODE'
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { dump } from 'js-yaml';

const [, , distDir, version, appImagePath] = process.argv;
const sha512 = createHash('sha512').update(await readFile(appImagePath)).digest('base64');
const size = (await stat(appImagePath)).size;
const url = basename(appImagePath);
const manifest = {
  version,
  files: [{ url, sha512, size }],
  path: url,
  sha512,
  releaseDate: new Date().toISOString(),
};
await writeFile(join(distDir, 'latest-linux.yml'), dump(manifest, { lineWidth: -1, noRefs: true }), 'utf8');
NODE

if [[ -n "${LINUX_UPDATE_SIGNING_KEY:-}" ]]; then
  KEY_TMP="$(mktemp)"
  chmod 600 "$KEY_TMP"
  printf '%s' "$LINUX_UPDATE_SIGNING_KEY" > "$KEY_TMP"
  trap 'rm -f "$KEY_TMP"' EXIT
  node "$ROOT_DIR/scripts/sign-linux-update-manifest.mjs" "$DIST_DIR/latest-linux.yml" "$KEY_TMP"
fi

echo "Packaged Linux AppImage: $APPIMAGE_PATH"
