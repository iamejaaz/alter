#!/bin/bash
set -euo pipefail

for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
  if [[ -z "${!name:-}" ]]; then
    echo "Missing release secret $name" >&2
    exit 1
  fi
done
[[ "$APPLE_SIGNING_IDENTITY" == "Developer ID Application: "*" ($APPLE_TEAM_ID)" ]] || {
  echo "Expected a Developer ID Application identity for the configured team" >&2
  exit 1
}
[[ "${GITHUB_ACTIONS:-}" == true && "$RUNNER_OS" == macOS ]]
case "$RUNNER_ARCH" in
  ARM64) arch=aarch64 ;;
  X64) arch=x64 ;;
  *) exit 1 ;;
esac

umask 077
temp=$(mktemp -d)
keychain="$temp/release.keychain-db"
password=$(openssl rand -hex 32)
cleanup() {
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf "$temp"
}
trap cleanup EXIT
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$temp/release.p12"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$temp/release.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
security find-identity -v -p codesigning "$keychain" | grep -Fq "\"$APPLE_SIGNING_IDENTITY\""
umask 022

version=$(node -p "require('./src-tauri/tauri.conf.json').version")
bundle=src-tauri/target/release/bundle
app="$bundle/macos/Alter.app"
image="$bundle/dmg/Alter_${version}_$arch.dmg"
npm run tauri build -- --config packaging.json --bundles app
codesign --verify --deep --strict "$app"
xcrun stapler validate "$app"
spctl --assess --type execute -vv "$app"

bash scripts/macos/build-dmg.sh "$app" "$image"
codesign --sign "$APPLE_SIGNING_IDENTITY" --timestamp "$image"
xcrun notarytool submit "$image" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" \
  --team-id "$APPLE_TEAM_ID" --wait --timeout 30m --output-format json > "$temp/result.json"
plutil -p "$temp/result.json"
test "$(plutil -extract status raw "$temp/result.json")" = Accepted
xcrun stapler staple "$image"
xcrun stapler validate "$image"
