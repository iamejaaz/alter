#!/bin/bash
set -euo pipefail

[[ "${GITHUB_ACTIONS:-}" == true && "$RUNNER_OS" == macOS ]]
case "$RUNNER_ARCH" in
  ARM64) arch=aarch64 cpu=arm64 ;;
  X64) arch=x64 cpu=x86_64 ;;
  *) exit 1 ;;
esac
version=$(node -p "require('./src-tauri/tauri.conf.json').version")
name="Alter_${version}_$arch"
image="download/dmg/$name.dmg"
if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch && -f "download/$name.dmg" ]]; then
  image="download/$name.dmg"
fi
installed=/Applications/Alter.app
[[ ! -e "$installed" && ! -L "$installed" ]]
if lsof -nP -iTCP:8765 -sTCP:LISTEN; then exit 1; fi
hdiutil verify "$image"
if [[ "$MAC_SIGNING_MODE" == developer-id ]]; then
  codesign --verify --strict "$image"
  xcrun stapler validate "$image"
  spctl --assess --type open --context context:primary-signature -vv "$image"
fi
mount=$(mktemp -d)
hdiutil attach -readonly -noautoopen -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount"' EXIT
python scripts/macos/check-layout.py "$mount"
ditto "$mount/Alter.app" "$installed"
hdiutil detach "$mount"
trap - EXIT

verify_app() {
  codesign --verify --deep --strict "$1"
  local info
  info=$(codesign -dv --verbose=4 "$1" 2>&1)
  grep -Fx 'Identifier=com.ejaaz.alter' <<< "$info"
  grep -E '^Sealed Resources version=2 ' <<< "$info"
  local right
  for right in com.apple.security.device.audio-input com.apple.security.automation.apple-events; do
    [[ $(codesign -d --entitlements - --xml "$1" 2>/dev/null | plutil -extract "${right//./\\.}" raw -o - -) == true ]]
  done
  case "$MAC_SIGNING_MODE" in
    adhoc) grep -Fx 'Signature=adhoc' <<< "$info" ;;
    developer-id)
      grep '^Authority=Developer ID Application:' <<< "$info"
      xcrun stapler validate "$1"
      spctl --assess --type execute -vv "$1"
      ;;
    *) exit 1 ;;
  esac
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist")" = "$version"
  lipo "$1/Contents/MacOS/alter" -verify_arch "$cpu"
}
verify_app "$installed"
if [[ "$GITHUB_EVENT_NAME" == push ]]; then
  mkdir updater
  tar -xzf "download/macos/$name.app.tar.gz" -C updater
  verify_app updater/Alter.app
  diff -qr "$installed" updater/Alter.app
fi

open "$installed"
for _ in {1..30}; do
  if [[ $(curl --max-time 2 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8765/) == 401 ]]; then
    pid=$(lsof -nP -t -iTCP:8765 -sTCP:LISTEN)
    test "$(ps -ww -p "$pid" -o comm=)" = "$installed/Contents/MacOS/alter"
    python3 scripts/macos/check-quit.py swift -e 'import AppKit
      guard let pid = Int32(CommandLine.arguments.last!),
            let app = NSRunningApplication(processIdentifier: pid),
            app.bundleIdentifier == "com.ejaaz.alter", app.terminate() else { exit(1) }' "$pid"
    exit 0
  fi
  sleep 1
done
echo "Alter failed the installed launch or quit check" >&2
exit 1
