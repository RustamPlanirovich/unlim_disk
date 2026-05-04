#!/bin/zsh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="Unlimited Disk"
BUNDLE_ID="local.unlimited-disk.app"
VERSION="$(node -p "require('${ROOT_DIR}/package.json').version")"
DIST_DIR="${ROOT_DIR}/dist"
BUILD_DIR="${DIST_DIR}/macos"
APP_BUNDLE="${BUILD_DIR}/${APP_NAME}.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RUNTIME_DIR="${RESOURCES_DIR}/app"
ICONSET_DIR="${BUILD_DIR}/UnlimitedDisk.iconset"
ICON_FILE="${RESOURCES_DIR}/UnlimitedDisk.icns"
DMG_ROOT="${BUILD_DIR}/dmg-root"
VOL_NAME="${APP_NAME}"
RW_DMG="${BUILD_DIR}/${APP_NAME}-rw.dmg"
FINAL_DMG="${DIST_DIR}/UnlimitedDisk-${VERSION}.dmg"

cd "$ROOT_DIR"

DATA_BACKUP_DIR="$(mktemp -d /tmp/unlimited-disk-data.XXXXXX)"
DATA_BACKED_UP=0
restore_data() {
  if [[ "$DATA_BACKED_UP" == "1" ]]; then
    rm -rf "${ROOT_DIR}/data"
    ditto "${DATA_BACKUP_DIR}/data" "${ROOT_DIR}/data"
  fi
  rm -rf "$DATA_BACKUP_DIR"
}

if [[ -d data ]]; then
  ditto data "${DATA_BACKUP_DIR}/data"
  DATA_BACKED_UP=1
fi

trap restore_data EXIT
rm -rf "$BUILD_DIR"
npm run build
restore_data
trap - EXIT

rm -rf "$BUILD_DIR"
mkdir -p "$MACOS_DIR" "$RESOURCES_DIR" "$RUNTIME_DIR" "$DMG_ROOT"

node scripts/create-macos-icon.mjs "$ICONSET_DIR" "$ICON_FILE"

rsync -a --delete .next/standalone/ "$RUNTIME_DIR/"
mkdir -p "$RUNTIME_DIR/.next"
rsync -a --delete public/ "$RUNTIME_DIR/public/"
rsync -a --delete .next/static/ "$RUNTIME_DIR/.next/static/"

if [[ -d data ]]; then
  rsync -a data/ "$RUNTIME_DIR/data/"
else
  mkdir -p "$RUNTIME_DIR/data"
fi

if [[ -f .env.local ]]; then
  cp .env.local "$RUNTIME_DIR/.env.local"
elif [[ -f .env.local.example ]]; then
  cp .env.local.example "$RUNTIME_DIR/.env.local.example"
fi

cat > "${CONTENTS_DIR}/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>UnlimitedDisk</string>
  <key>CFBundleIconFile</key>
  <string>UnlimitedDisk</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <false/>
</dict>
</plist>
PLIST

cat > "${MACOS_DIR}/UnlimitedDisk" <<'LAUNCHER'
#!/bin/zsh
set -euo pipefail

APP_NAME="Unlimited Disk"
PORT="${UNLIMITED_DISK_PORT:-4010}"
HOSTNAME="${UNLIMITED_DISK_HOSTNAME:-127.0.0.1}"
URL="http://${HOSTNAME}:${PORT}"
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/opt/local/bin:${PATH:-}"

BUNDLE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RESOURCE_APP="${BUNDLE_DIR}/Resources/app"
SUPPORT_DIR="${HOME}/Library/Application Support/Unlimited Disk"
RUNTIME_DIR="${SUPPORT_DIR}/runtime"
LOG_FILE="${SUPPORT_DIR}/server.log"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "${BUNDLE_DIR}/Info.plist" 2>/dev/null || echo unknown)"
VERSION_FILE="${SUPPORT_DIR}/bundle-version"
BUILD_ID="$(cat "${RESOURCE_APP}/.next/BUILD_ID" 2>/dev/null || echo unknown)"
RUNTIME_MARKER="${VERSION}:${BUILD_ID}"

mkdir -p "$SUPPORT_DIR"

if [[ ! -f "$VERSION_FILE" ]] || [[ "$(cat "$VERSION_FILE" 2>/dev/null || true)" != "$RUNTIME_MARKER" ]]; then
  mkdir -p "$RUNTIME_DIR"
  rsync -a --delete --exclude data --exclude .env.local "$RESOURCE_APP/" "$RUNTIME_DIR/"
  if [[ ! -d "$RUNTIME_DIR/data" ]]; then
    if [[ -d "$RESOURCE_APP/data" ]]; then
      cp -R "$RESOURCE_APP/data" "$RUNTIME_DIR/data"
    else
      mkdir -p "$RUNTIME_DIR/data"
    fi
  fi
  if [[ ! -f "$RUNTIME_DIR/.env.local" && -f "$RESOURCE_APP/.env.local" ]]; then
    cp "$RESOURCE_APP/.env.local" "$RUNTIME_DIR/.env.local"
  fi
  printf '%s' "$RUNTIME_MARKER" > "$VERSION_FILE"
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  /usr/bin/osascript -e 'display dialog "Node.js is required to run Unlimited Disk. Install Node.js, then open the app again." buttons {"OK"} default button "OK" with icon stop' >/dev/null
  exit 1
fi

if /usr/bin/curl -fsS "$URL/api/health" >/dev/null 2>&1 || /usr/bin/curl -fsS "$URL" >/dev/null 2>&1; then
  /usr/bin/open "$URL"
  exit 0
fi

cd "$RUNTIME_DIR"
PORT="$PORT" HOSTNAME="$HOSTNAME" NODE_ENV=production "$NODE_BIN" server.js >> "$LOG_FILE" 2>&1 &
SERVER_PID=$!

cleanup() {
  if kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

for _ in {1..80}; do
  if /usr/bin/curl -fsS "$URL/api/health" >/dev/null 2>&1 || /usr/bin/curl -fsS "$URL" >/dev/null 2>&1; then
    /usr/bin/open "$URL"
    wait "$SERVER_PID"
    exit $?
  fi
  sleep 0.25
done

/usr/bin/open "$URL"
wait "$SERVER_PID"
LAUNCHER

chmod +x "${MACOS_DIR}/UnlimitedDisk"

cp -R "$APP_BUNDLE" "$DMG_ROOT/"
ln -s /Applications "${DMG_ROOT}/Applications"
cp "$ICON_FILE" "${DMG_ROOT}/.VolumeIcon.icns"

APP_SIZE_KB="$(du -sk "$APP_BUNDLE" | awk '{print $1}')"
DMG_SIZE_MB="$((APP_SIZE_KB / 1024 + 220))"

rm -f "$RW_DMG" "$FINAL_DMG"
hdiutil create -size "${DMG_SIZE_MB}m" -fs HFS+ -volname "$VOL_NAME" "$RW_DMG" >/dev/null

MOUNT_DIR="$(mktemp -d /tmp/unlimited-disk-dmg.XXXXXX)"
cleanup_dmg() {
  hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true
  rm -rf "$MOUNT_DIR"
}
trap cleanup_dmg EXIT

hdiutil attach "$RW_DMG" -mountpoint "$MOUNT_DIR" -nobrowse -noverify -quiet
cp -R "${DMG_ROOT}/"* "$MOUNT_DIR/"
cp "${DMG_ROOT}/.VolumeIcon.icns" "$MOUNT_DIR/.VolumeIcon.icns"

if command -v SetFile >/dev/null 2>&1; then
  SetFile -c icnC "$MOUNT_DIR/.VolumeIcon.icns"
  SetFile -a C "$MOUNT_DIR"
else
  xattr -wx com.apple.FinderInfo 0000000000000000040000000000000000000000000000000000000000000000 "$MOUNT_DIR"
fi

sync
hdiutil detach "$MOUNT_DIR" -quiet
trap - EXIT
rm -rf "$MOUNT_DIR"

hdiutil convert "$RW_DMG" -format UDZO -imagekey zlib-level=9 -o "$FINAL_DMG" >/dev/null
rm -f "$RW_DMG"

echo "Created ${APP_BUNDLE}"
echo "Created ${FINAL_DMG}"
