#!/bin/bash
# Prepare the auto-update half of a release: EdDSA-sign the app zip with
# Sparkle's sign_update and write dist/appcast.xml for it.
#
# This script only reads the zip and writes dist/appcast.xml. It never talks
# to GitHub; the `gh release` commands it prints are for you to run.
#
# Full release (from the repo root, after bumping package.json + CHANGELOG):
#
#   macapp/build-app.sh release
#   ditto -c -k --keepParent macapp/build/KongAISwitch.app dist/KongAISwitch-macOS.zip
#   macapp/make-release.sh                      # -> dist/appcast.xml
#   gh release create v<ver> dist/KongAISwitch-macOS.zip dist/appcast.xml \
#       --title "Kong AI Switch <ver>" --notes "<release notes>"
#
# The app polls .../releases/latest/download/appcast.xml, so every release MUST
# carry an appcast.xml asset. A release without one makes update checks fail
# (silently for background checks) for everyone on an updater-enabled build.
#
# Signing key: Sparkle's private EdDSA key is read from the login Keychain
# (item "https://sparkle-project.org", account "ed25519"), where
# `generate_keys` put it. The public half is SUPublicEDKey in build-app.sh.
# Back the private key up once:  generate_keys -x ~/kong-ai-switch-sparkle.key
# (store that file in a password manager, then delete it). To restore on
# another Mac:                    generate_keys -f ~/kong-ai-switch-sparkle.key
# Lose the key and installed apps can never verify another update; they would
# need a manual reinstall.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$ROOT/.." && pwd)"
ZIP="${1:-$REPO/dist/KongAISwitch-macOS.zip}"
OUT="${APPCAST_OUT:-$REPO/dist/appcast.xml}"
GH_REPO="neojiang-kong/kong-ai-switch"
ASSET="KongAISwitch-macOS.zip"

SPARKLE_BIN="${SPARKLE_BIN:-$ROOT/.build/artifacts/sparkle/Sparkle/bin}"
[ -x "$SPARKLE_BIN/sign_update" ] || {
  echo "error: sign_update not found in $SPARKLE_BIN (run 'swift package resolve' in macapp/, or set SPARKLE_BIN)" >&2
  exit 1
}
[ -f "$ZIP" ] || { echo "error: $ZIP not found; build and zip the app first" >&2; exit 1; }

# --- Read the truth out of the zip, not from package.json --------------------
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ditto -x -k "$ZIP" "$WORK"
APP="$WORK/KongAISwitch.app"
PLIST="$APP/Contents/Info.plist"
[ -f "$PLIST" ] || { echo "error: $ZIP does not contain KongAISwitch.app" >&2; exit 1; }
pl() { /usr/libexec/PlistBuddy -c "Print :$1" "$PLIST"; }

VERSION="$(pl CFBundleShortVersionString)"
BUILD="$(pl CFBundleVersion)"
MIN_OS="$(pl LSMinimumSystemVersion)"
APP_KEY="$(pl SUPublicEDKey)"
APP_FEED="$(pl SUFeedURL)"

PKG_VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$REPO/package.json" | head -1)"
[ "$VERSION" = "$PKG_VERSION" ] || {
  echo "error: zip is version $VERSION but package.json says $PKG_VERSION; rebuild the app and re-zip" >&2
  exit 1
}
codesign --verify --deep --strict "$APP" || { echo "error: app in zip fails codesign verification" >&2; exit 1; }
[ -d "$APP/Contents/Frameworks/Sparkle.framework" ] || { echo "error: app in zip has no Sparkle.framework" >&2; exit 1; }

# The key baked into the app must be the one we are about to sign with, or no
# installed copy will accept the update.
KEYCHAIN_KEY="$("$SPARKLE_BIN/generate_keys" -p 2>/dev/null || true)"
[ -n "$KEYCHAIN_KEY" ] || { echo "error: no Sparkle signing key in the Keychain (generate_keys, or generate_keys -f <backup>)" >&2; exit 1; }
[ "$KEYCHAIN_KEY" = "$APP_KEY" ] || {
  echo "error: SUPublicEDKey in the app does not match the Keychain signing key" >&2
  exit 1
}

# --- Sign --------------------------------------------------------------------
# sign_update prints:  sparkle:edSignature="..." length="..."
SIG_ATTRS="$("$SPARKLE_BIN/sign_update" "$ZIP")"
ED_SIG="$(printf '%s' "$SIG_ATTRS" | sed -n 's/.*sparkle:edSignature="\([^"]*\)".*/\1/p')"
LENGTH="$(printf '%s' "$SIG_ATTRS" | sed -n 's/.*length="\([^"]*\)".*/\1/p')"
[ -n "$ED_SIG" ] && [ -n "$LENGTH" ] || { echo "error: could not parse sign_update output" >&2; exit 1; }
[ "$LENGTH" = "$(stat -f%z "$ZIP")" ] || { echo "error: length mismatch" >&2; exit 1; }
"$SPARKLE_BIN/sign_update" --verify "$ZIP" "$ED_SIG" >/dev/null || { echo "error: signature does not verify" >&2; exit 1; }

URL="https://github.com/$GH_REPO/releases/download/v$VERSION/$ASSET"
NOTES="https://github.com/$GH_REPO/releases/tag/v$VERSION"
PUBDATE="$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S +0000')"

mkdir -p "$(dirname "$OUT")"
cat > "$OUT" <<XML
<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Kong AI Switch</title>
    <link>https://github.com/$GH_REPO</link>
    <description>Most recent update to Kong AI Switch</description>
    <language>en</language>
    <item>
      <title>Version $VERSION</title>
      <pubDate>$PUBDATE</pubDate>
      <sparkle:version>$BUILD</sparkle:version>
      <sparkle:shortVersionString>$VERSION</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>$MIN_OS</sparkle:minimumSystemVersion>
      <sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>
      <sparkle:releaseNotesLink>$NOTES</sparkle:releaseNotesLink>
      <enclosure url="$URL" length="$LENGTH" type="application/octet-stream" sparkle:edSignature="$ED_SIG"/>
    </item>
  </channel>
</rss>
XML
xmllint --noout "$OUT"

echo "Signed $ZIP"
echo "  version:   $VERSION (build $BUILD), min macOS $MIN_OS"
echo "  length:    $LENGTH"
echo "  feed baked into app: $APP_FEED"
echo "Wrote $OUT"
echo
echo "Publish with (appcast.xml must be attached to the release):"
echo "  gh release create v$VERSION \"$ZIP\" \"$OUT\" --title \"Kong AI Switch $VERSION\" --notes-file <notes.md>"
echo "or, if the release already exists:"
echo "  gh release upload v$VERSION \"$ZIP\" \"$OUT\" --clobber"
echo
echo "Then confirm the feed is live:"
echo "  curl -fsSL -o /dev/null -w '%{http_code}\n' \"$APP_FEED\""
