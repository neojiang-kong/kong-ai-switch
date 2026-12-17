#!/bin/bash
# Build KongAISwitch.app — a real macOS bundle you can double-click.
#
# A bare SwiftPM executable cannot be a menu bar app: macOS needs an .app
# bundle with an Info.plist declaring LSUIElement so the app runs without a
# Dock icon or menu bar title of its own.
set -euo pipefail

CONFIG="${1:-release}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$ROOT/.." && pwd)"
APP="$ROOT/build/KongAISwitch.app"

# Version comes from package.json so the app, the CLI and the GitHub release
# tag can never drift. APP_VERSION overrides it (used by update-flow tests).
APP_VERSION="${APP_VERSION:-$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$REPO/package.json" | head -1)}"
if ! [[ "$APP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "error: could not read an X.Y.Z version from package.json (got '${APP_VERSION}')" >&2
  exit 1
fi
# CFBundleVersion is what Sparkle compares. major*10000 + minor*100 + patch
# (0.2.23 -> 223) is monotonic and above every legacy hand-numbered build.
IFS=. read -r V_MAJOR V_MINOR V_PATCH <<<"$APP_VERSION"
APP_BUILD="$((10#$V_MAJOR * 10000 + 10#$V_MINOR * 100 + 10#$V_PATCH))"

# Sparkle auto-update. The public key is safe to commit; the matching private
# key lives only in the maintainer's login Keychain (see macapp/make-release.sh).
SU_FEED_URL="${SU_FEED_URL:-https://github.com/neojiang-kong/kong-ai-switch/releases/latest/download/appcast.xml}"
SU_PUBLIC_ED_KEY="${SU_PUBLIC_ED_KEY:-XOyZoZkZ3+6SKldS3CR54jB6nP5pZi2O0R6TGsxlBCk=}"
# "-" is an ad-hoc signature (no developer account needed). Set to a
# "Developer ID Application: ..." identity to sign for real.
CODESIGN_IDENTITY="${CODESIGN_IDENTITY:--}"

# SwiftPM may emit either the classic `.build/<config>/` layout or the newer
# `.build/out/Products/<Config>/` layout (capitalized Debug/Release).
find_bin() {
  local cfg="$1"
  local capped
  capped="$(printf '%s' "$cfg" | awk '{print toupper(substr($0,1,1)) substr($0,2)}')"
  local candidates=(
    "$ROOT/.build/out/Products/$capped/KongAISwitch"
    "$ROOT/.build/$cfg/KongAISwitch"
  )
  local c
  for c in "${candidates[@]}"; do
    if [ -x "$c" ]; then
      printf '%s' "$c"
      return 0
    fi
  done
  return 1
}

find_resource_bundle() {
  local bin_dir
  bin_dir="$(dirname "$1")"
  local candidates=(
    "$bin_dir/KongAISwitch_KongAISwitch.bundle"
    "$ROOT/.build/out/Products/$(basename "$(dirname "$bin_dir")")/KongAISwitch_KongAISwitch.bundle"
  )
  local c
  for c in "${candidates[@]}"; do
    if [ -d "$c" ]; then
      printf '%s' "$c"
      return 0
    fi
  done
  return 1
}

echo "Building ($CONFIG) ..."
cd "$ROOT"
# SwiftPM can emit a benign build.db I/O warning; the binary is what matters.
# swift build can exit nonzero after "Build complete!" because of that benign
# build.db warning, so success is judged by the "Build complete!" line, not
# the exit status (which would also let a stale binary slip through).
BUILD_LOG="$(mktemp)"
swift build -c "$CONFIG" 2>&1 | tee "$BUILD_LOG" | grep -viE "ld: warning: search path|build\.db|disk I/O" || true
if ! grep -q "Build complete!" "$BUILD_LOG"; then
  rm -f "$BUILD_LOG"
  echo "Build failed (swift build did not report 'Build complete!')" >&2
  exit 1
fi
rm -f "$BUILD_LOG"

BIN="$(find_bin "$CONFIG" || true)"
if [ -z "${BIN:-}" ]; then
  echo "Build failed: KongAISwitch binary not found under .build/" >&2
  exit 1
fi
echo "  binary: $BIN"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/KongAISwitch"

# Logo / attribution assets live in the SwiftPM resource bundle. Generated
# Bundle.module looks in Bundle.main.resourceURL first — i.e. Contents/Resources/
# inside an .app — not next to the Mach-O in Contents/MacOS.
if BUNDLE="$(find_resource_bundle "$BIN")"; then
  echo "  resources: $BUNDLE"
  rm -rf "$APP/Contents/Resources/KongAISwitch_KongAISwitch.bundle"
  cp -R "$BUNDLE" "$APP/Contents/Resources/KongAISwitch_KongAISwitch.bundle"
else
  echo "warning: KongAISwitch_KongAISwitch.bundle not found; logos will fall back to SF Symbols" >&2
fi

# Finder / Launchpad icon. Regenerate with scripts/make-icon.sh.
if [ -f "$ROOT/Resources/AppIcon.icns" ]; then
  cp "$ROOT/Resources/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
else
  echo "warning: Resources/AppIcon.icns not found; the app will use a generic icon" >&2
fi

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>KongAISwitch</string>
    <key>CFBundleIdentifier</key>
    <string>com.konghq.kong-ai-switch</string>
    <key>CFBundleName</key>
    <string>Kong AI Switch</string>
    <key>CFBundleDisplayName</key>
    <string>Kong AI Switch</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>${APP_VERSION}</string>
    <key>CFBundleVersion</key>
    <string>${APP_BUILD}</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <!-- Menu bar only: no Dock icon, no app menu. -->
    <key>LSUIElement</key>
    <true/>
    <key>NSHighResolutionCapable</key>
    <true/>
    <!-- Sparkle 2 auto-update. EdDSA-signed archives only; the feed is the
         appcast.xml attached to the latest GitHub release. -->
    <key>SUFeedURL</key>
    <string>${SU_FEED_URL}</string>
    <key>SUPublicEDKey</key>
    <string>${SU_PUBLIC_ED_KEY}</string>
    <key>SUEnableAutomaticChecks</key>
    <true/>
    <key>SUScheduledCheckInterval</key>
    <integer>14400</integer>
    <key>SUVerifyUpdateBeforeExtraction</key>
    <true/>
</dict>
</plist>
PLIST

# Bundle the CLI inside the .app so zip downloads work without a manual
# checkout. Users still need Node.js on the machine; the script is pure JS
# with no npm dependencies.
#
# Also mirror into Application Support for older builds / TCC-safe overrides
# (a Documents checkout is not readable from an unsigned .app).
CLI_SRC="$(cd "$ROOT/.." && pwd)"
CLI_IN_APP="$APP/Contents/Resources/cli"
CLI_APP_SUPPORT="$HOME/Library/Application Support/KongAISwitch/cli"

install_cli() {
  local dest="$1"
  rm -rf "$dest"
  mkdir -p "$dest"
  cp -R "$CLI_SRC/src" "$dest/src"
  [ -f "$CLI_SRC/package.json" ] && cp "$CLI_SRC/package.json" "$dest/package.json"
}

if [ -f "$CLI_SRC/src/cli/index.js" ]; then
  echo "Bundling CLI into app Resources ..."
  install_cli "$CLI_IN_APP"
  echo "  $CLI_IN_APP"

  echo "Installing CLI to Application Support ..."
  install_cli "$CLI_APP_SUPPORT"
  echo "  $CLI_APP_SUPPORT"
else
  echo "warning: CLI source not found at $CLI_SRC/src/cli/index.js" >&2
fi

# --- Sparkle.framework -------------------------------------------------------
# SwiftPM resolves Sparkle as a prebuilt xcframework; embed its macOS slice.
SPARKLE_FW="$(find "$ROOT/.build/artifacts" -type d -name Sparkle.framework -path '*macos-*' 2>/dev/null | head -1)"
if [ -z "$SPARKLE_FW" ]; then
  echo "error: Sparkle.framework not found under .build/artifacts (run 'swift package resolve' with network access)" >&2
  exit 1
fi
mkdir -p "$APP/Contents/Frameworks"
ditto "$SPARKLE_FW" "$APP/Contents/Frameworks/Sparkle.framework"   # ditto keeps the Versions/ symlinks
FW="$APP/Contents/Frameworks/Sparkle.framework"
# The app is not sandboxed, so Sparkle runs its in-framework Autoupdate /
# Updater.app and never needs the sandbox-only XPC helper services. Dropping
# them avoids shipping (and signing) code that would never run.
rm -rf "$FW/Versions/B/XPCServices" "$FW/XPCServices"
# SwiftPM links Sparkle as @rpath/Sparkle.framework; point rpath at Frameworks/.
if ! otool -l "$APP/Contents/MacOS/KongAISwitch" | grep -q "@executable_path/../Frameworks"; then
  install_name_tool -add_rpath "@executable_path/../Frameworks" "$APP/Contents/MacOS/KongAISwitch"
fi

# --- Code signing (inside-out) ----------------------------------------------
# Sign nested code first, then the framework, then the app. Do not use --deep
# for the final pass: it signs nested code with the outer app's options and
# hides ordering mistakes. Ad-hoc ("-") by default, as before.
SIGN_ARGS=(--force --sign "$CODESIGN_IDENTITY")
if [ "$CODESIGN_IDENTITY" != "-" ]; then
  # Hardened runtime + secure timestamp are required for notarization, and
  # only work with a real identity (ad-hoc libraries fail library validation).
  SIGN_ARGS+=(--options runtime --timestamp)
fi
sign() { codesign "${SIGN_ARGS[@]}" "$@"; }

if sign "$FW/Versions/B/Autoupdate" \
  && sign "$FW/Versions/B/Updater.app" \
  && sign "$FW" \
  && sign "$APP"; then
  codesign --verify --deep --strict "$APP"
  echo "Signed ($([ "$CODESIGN_IDENTITY" = "-" ] && echo ad-hoc || echo "$CODESIGN_IDENTITY"))"
else
  echo "error: codesign failed; Sparkle will not run from an unsigned bundle" >&2
  exit 1
fi

echo "  version: $APP_VERSION (build $APP_BUILD)"
echo "Built $APP"
echo "Open it with:  open '$APP'"
