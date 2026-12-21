#!/bin/bash
set -euo pipefail
app=${1:?Supply the packaged Alter.app}
image=${2:?Supply the output DMG path}
codesign --verify --deep --strict "$app"
assets=$(mktemp -d)
trap 'rm -rf "$assets"' EXIT
sips -s format png scripts/macos/installer.svg --out "$assets/installer@2x.png"
sips -Z 600 "$assets/installer@2x.png" --out "$assets/installer.png"
mkdir -p "$(dirname "$image")"
dmgbuild -s scripts/macos/dmg.py -D "app=$app" -D "background=$assets/installer.png" Alter "$image"
