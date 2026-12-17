#!/bin/bash
# Sanity-check a built KongAISwitch.app for auto-update: Sparkle embedded and
# linked, Info.plist keys present, version/build consistent, signature valid.
# Usage: scripts/verify-app.sh [path/to/KongAISwitch.app]
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:-$ROOT/build/KongAISwitch.app}"
PLIST="$APP/Contents/Info.plist"
FAIL=0

ok()   { echo "  ok   $*"; }
bad()  { echo "  FAIL $*"; FAIL=1; }
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$PLIST" 2>/dev/null; }

[ -d "$APP" ] || { echo "no app at $APP" >&2; exit 2; }
echo "Verifying $APP"

FW="$APP/Contents/Frameworks/Sparkle.framework"
[ -d "$FW" ] && ok "Sparkle.framework embedded" || bad "Sparkle.framework missing"
[ -x "$FW/Versions/B/Autoupdate" ] && ok "Autoupdate present" || bad "Autoupdate missing"
[ -d "$FW/Versions/B/Updater.app" ] && ok "Updater.app present" || bad "Updater.app missing"
[ -e "$FW/Versions/B/XPCServices" ] && bad "XPCServices still bundled (app is not sandboxed)" || ok "no unused XPC services"

BIN="$APP/Contents/MacOS/KongAISwitch"
otool -L "$BIN" | grep -q "@rpath/Sparkle.framework" && ok "binary links Sparkle" || bad "binary does not link Sparkle"
otool -l "$BIN" | grep -q "@executable_path/../Frameworks" && ok "rpath -> Contents/Frameworks" || bad "rpath missing"

FEED="$(plist SUFeedURL)"
KEY="$(plist SUPublicEDKey)"
[[ "$FEED" == https://* ]] && ok "SUFeedURL $FEED" || bad "SUFeedURL not https: '$FEED'"
[ -n "$KEY" ] && [ "$(printf '%s' "$KEY" | base64 -D 2>/dev/null | wc -c | tr -d ' ')" = "32" ] \
  && ok "SUPublicEDKey is a 32-byte key" || bad "SUPublicEDKey invalid"
[ "$(plist SUEnableAutomaticChecks)" = "true" ] && ok "SUEnableAutomaticChecks" || bad "SUEnableAutomaticChecks off"
if /usr/libexec/PlistBuddy -c "Print :NSAppTransportSecurity" "$PLIST" >/dev/null 2>&1; then
  bad "NSAppTransportSecurity present (test-only; must not ship)"
else
  ok "no ATS exceptions"
fi

SHORT="$(plist CFBundleShortVersionString)"
BUILD="$(plist CFBundleVersion)"
IFS=. read -r MA MI PA <<<"$SHORT"
EXPECT="$((10#${MA:-0} * 10000 + 10#${MI:-0} * 100 + 10#${PA:-0}))"
[ "$BUILD" = "$EXPECT" ] && ok "version $SHORT / build $BUILD" || bad "build $BUILD != expected $EXPECT for $SHORT"

if codesign --verify --deep --strict "$APP" 2>/dev/null; then ok "codesign --verify --deep --strict"; else bad "codesign verification failed"; fi

exit "$FAIL"
