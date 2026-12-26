#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION="${GITCREST_VERSION:-$(node -p "JSON.parse(require('fs').readFileSync('$ROOT_DIR/package.json','utf8')).version")}"
BIN_PATH="${GITCREST_MACOS_BIN_PATH:-$ROOT_DIR/crates/gitcrest-desktop/target/release/gitcrest-desktop}"
ARM64_BIN="$ROOT_DIR/crates/gitcrest-desktop/target/aarch64-apple-darwin/release/gitcrest-desktop"
X64_BIN="$ROOT_DIR/crates/gitcrest-desktop/target/x86_64-apple-darwin/release/gitcrest-desktop"
DIST_DIR="$ROOT_DIR/dist"
APP_BUNDLE="$DIST_DIR/mac/GitCrest.app"
DMG_PATH="$DIST_DIR/GitCrest-${VERSION}-mac.dmg"
ZIP_PATH="$DIST_DIR/GitCrest-${VERSION}-mac.zip"

if [[ "${GITCREST_MACOS_UNIVERSAL:-0}" == "1" ]]; then
  if [[ ! -x "$ARM64_BIN" || ! -x "$X64_BIN" ]]; then
    echo "Universal macOS build requires both $ARM64_BIN and $X64_BIN." >&2
    exit 1
  fi
else
  if [[ ! -x "$BIN_PATH" ]]; then
    echo "Release binary not found at $BIN_PATH. Build gitcrest-desktop --release first." >&2
    exit 1
  fi
fi

rm -rf "$APP_BUNDLE" "$DMG_PATH" "$ZIP_PATH"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

if [[ "${GITCREST_MACOS_UNIVERSAL:-0}" == "1" ]]; then
  lipo -create -output "$APP_BUNDLE/Contents/MacOS/GitCrest" "$ARM64_BIN" "$X64_BIN"
  lipo -info "$APP_BUNDLE/Contents/MacOS/GitCrest"
else
  cp "$BIN_PATH" "$APP_BUNDLE/Contents/MacOS/GitCrest"
fi
chmod +x "$APP_BUNDLE/Contents/MacOS/GitCrest"
sed "s/__VERSION__/${VERSION}/g" "$ROOT_DIR/packaging/macos/Info.plist.template" > "$APP_BUNDLE/Contents/Info.plist"

# Generate AppIcon.icns from build/icons/*.png when iconutil is available.
if command -v iconutil >/dev/null 2>&1 && [[ -d "$ROOT_DIR/build/icons" ]]; then
  ICONSET="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "$ICONSET"
  for spec in "16:16x16" "32:16x16@2x" "32:32x32" "64:32x32@2x" "128:128x128" "256:128x128@2x" "256:256x256" "512:256x256@2x" "512:512x512" "1024:512x512@2x"; do
    src_px="${spec%%:*}"
    dst_name="${spec##*:}"
    if [[ -f "$ROOT_DIR/build/icons/${src_px}x${src_px}.png" ]]; then
      cp "$ROOT_DIR/build/icons/${src_px}x${src_px}.png" "$ICONSET/icon_${dst_name}.png"
    fi
  done
  iconutil -c icns "$ICONSET" -o "$APP_BUNDLE/Contents/Resources/AppIcon.icns" || true
  rm -rf "$(dirname "$ICONSET")"
fi

SIGNED="false"
if [[ -n "${MACOS_SIGNING_IDENTITY:-}" ]]; then
  codesign --force --deep --options runtime --timestamp --sign "$MACOS_SIGNING_IDENTITY" "$APP_BUNDLE"
  SIGNED="true"
else
  codesign --force --deep --sign - "$APP_BUNDLE"
fi
codesign --verify --deep --strict "$APP_BUNDLE"

# Create ZIP for auto-update & direct download
ditto -c -k --sequesterRsrc --keepParent "$APP_BUNDLE" "$ZIP_PATH"

# Create DMG with /Applications symlink
DMG_STAGE="$(mktemp -d)"
cp -R "$APP_BUNDLE" "$DMG_STAGE/GitCrest.app"
ln -s /Applications "$DMG_STAGE/Applications"
hdiutil create -volname "GitCrest ${VERSION}" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_PATH"
rm -rf "$DMG_STAGE"

if [[ "$SIGNED" == "true" && -n "${APPLE_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
  xcrun notarytool submit "$DMG_PATH" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait
  xcrun stapler staple "$DMG_PATH"
  xcrun notarytool submit "$ZIP_PATH" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait
fi

# Emit latest-mac.yml manifest
node --input-type=module - "$DIST_DIR" "$VERSION" "$ZIP_PATH" "$DMG_PATH" <<'NODE'
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { dump } from 'js-yaml';

const [, , distDir, version, zipPath, dmgPath] = process.argv;
const entry = async (filePath) => ({
  url: basename(filePath),
  sha512: createHash('sha512').update(await readFile(filePath)).digest('base64'),
  size: (await stat(filePath)).size,
});
const files = [await entry(zipPath), await entry(dmgPath)];
const manifest = {
  version,
  files,
  path: files[0].url,
  sha512: files[0].sha512,
  releaseDate: new Date().toISOString(),
};
await writeFile(join(distDir, 'latest-mac.yml'), dump(manifest, { lineWidth: -1, noRefs: true }), 'utf8');
NODE

echo "Packaged macOS artifacts: $DMG_PATH and $ZIP_PATH"
