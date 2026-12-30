#!/bin/bash
set -euo pipefail

usage() {
  echo "Usage: release.sh build | upload" >&2
  exit 1
}
[[ $# == 1 ]] || usage
root=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
repo=${ALTER_REPO:-iamejaaz/alter}
out="${ALTER_RELEASE_CACHE:-$HOME/Library/Caches/alter-release}/android"
keys=${ALTER_ANDROID_KEYS:-$HOME/.alter-android-release}
certificate=5f8190abd43c1aa7fd07003a2e4b93e4d78d2f665ab10246eb9d50456f958f8b
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}
export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
tools="$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -n 1)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "$1" >&2
  exit 1
}

release() {
  if gh api "repos/$repo/releases/tags/android" > "$tmp/release.json" 2> "$tmp/error"; then return; fi
  grep -q "HTTP 404" "$tmp/error" || { cat "$tmp/error" >&2; exit 1; }
  rm "$tmp/release.json"
}

asset() {
  node -p 'require(process.argv[1]).assets.find(a => a.name === process.argv[2] && a.state === "uploaded")?.digest ?? ""' \
    "$tmp/release.json" "$1"
}

published() {
  local digest badging
  echo '{"version":0}' > "$tmp/published.json"
  release
  [[ -f "$tmp/release.json" ]] || return 0
  digest=$(asset android.json)
  [[ -z "$digest" ]] || gh release download android -R "$repo" --pattern android.json --output "$tmp/published.json" --clobber
  digest=$(asset Alter.apk)
  [[ -n "$digest" && "$digest" != "sha256:$(field "$tmp/published.json" sha256)" ]] || return 0
  gh release download android -R "$repo" --pattern Alter.apk --output "$tmp/published.apk" --clobber
  badging=$("$tools/aapt2" dump badging "$tmp/published.apk")
  printf '{"version":%s,"sha256":"%s"}\n' "$(sed -n "s/^package: .* versionCode='\([0-9]*\)'.*/\1/p" <<< "$badging")" "${digest#sha256:}" > "$tmp/published.json"
}

field() {
  node -p 'require(process.argv[1])[process.argv[2]]' "$1" "$2"
}

check() {
  local apk=$1 size signers badging package
  size=$(stat -f %z "$apk")
  (( size < 7000000 )) || fail "The app has $size bytes. It must stay under 7 MB."
  signers=$("$tools/apksigner" verify --print-certs "$apk" | sed -n 's/^Signer .*certificate SHA-256 digest: //p')
  [[ "$signers" == "$certificate" ]] || fail "The app is not signed with the release key. Phones would refuse it as an update."
  badging=$("$tools/aapt2" dump badging "$apk")
  ! grep -Eq "^(application-debuggable|testOnly)" <<< "$badging" || fail "This is a test build"
  package=$(sed -n "s/^package: name='\([^']*\)' versionCode='\([0-9]*\)' versionName='\([^']*\)'.*/\1 \2 \3/p" <<< "$badging")
  read -r id version name <<< "$package"
  [[ "$id" == com.ejaaz.alter.phone ]] || fail "Wrong app: $id"
  echo "Alter.apk $name (version $version), $size bytes, signed with the release key"
}

build() {
  local commit live
  [[ -f "$keys/keystore.properties" ]] || fail "No key in $keys"
  [[ -z "$(git -C "$root" status --porcelain -- android)" ]] || fail "Commit your changes in android first"
  commit=$(git -C "$root" rev-parse HEAD)
  git clone -q --no-checkout "$root" "$tmp/src"
  git -C "$tmp/src" checkout -q --detach "$commit"
  (cd "$tmp/src/android" && ALTER_ANDROID_KEYS="$keys" ./gradlew --no-daemon assembleRelease)
  mkdir "$tmp/out"
  cp "$tmp/src/android/app/build/outputs/apk/release/app-release.apk" "$tmp/out/Alter.apk"
  check "$tmp/out/Alter.apk"
  published
  live=$(field "$tmp/published.json" version)
  (( version > live )) || fail "Version $live is already published. Raise versionCode and versionName in android/app/build.gradle."
  printf '{"version":%s,"name":"%s","sha256":"%s"}\n' "$version" "$name" \
    "$(shasum -a 256 "$tmp/out/Alter.apk" | cut -d ' ' -f 1)" > "$tmp/out/android.json"
  echo "$commit" > "$tmp/out/commit"
  rm -rf "$out"
  mkdir -p "$(dirname "$out")"
  mv "$tmp/out" "$out"
  cat "$out/android.json"
  echo "Built $out/Alter.apk. Try it on a phone. Next: release.sh upload"
}

put() {
  local want
  want="sha256:$(shasum -a 256 "$1" | cut -d ' ' -f 1)"
  release
  [[ "$(asset "$1")" == "$want" ]] || gh release upload android -R "$repo" --clobber "$1"
  release
  [[ "$(asset "$1")" == "$want" ]] || fail "$1 did not arrive. Run the command again."
}

upload() {
  local commit sum live place
  [[ -f "$out/android.json" ]] || fail "Run release.sh build first"
  cd "$out"
  check Alter.apk
  sum=$(shasum -a 256 Alter.apk | cut -d ' ' -f 1)
  [[ "$(field "$out/android.json" sha256)" == "$sum" && "$(field "$out/android.json" version)" == "$version" ]] ||
    fail "Alter.apk and android.json do not belong together. Run release.sh build again."
  commit=$(cat commit)
  place=$(gh api "repos/$repo/compare/$commit...master" --jq .merge_base_commit.sha) || fail "Push the commit $commit first"
  [[ "$place" == "$commit" ]] || fail "The commit $commit is not on master"
  published
  live=$(field "$tmp/published.json" version)
  (( version > live )) || [[ "$(field "$tmp/published.json" sha256)" == "$sum" ]] ||
    fail "Version $live is already published. Raise versionCode and versionName in android/app/build.gradle and build again."
  cat > "$tmp/notes.md" <<NOTES
Use the chats of Alter on your Mac from your Android phone. This is version $name.

You need a phone with Android 12 or newer, and Alter on your Mac.

1. Tap **Alter.apk** below on your phone.
2. Open the downloaded file and tap **Install**. Your phone warns about apps that do not come from the Play Store. Choose **Download anyway**, and turn on **Allow from this source** if it asks.
3. On your Mac, open **Settings**, then **Remote control**, and click **Set up my phone**. It shows you the next steps.

Already have the app? Install this version over it. Your phone stays connected to your Mac.
NOTES
  if [[ ! -f "$tmp/release.json" ]]; then
    gh release create android -R "$repo" --target "$commit" --latest=false --title "Alter for Android" --notes-file "$tmp/notes.md"
  fi
  put Alter.apk
  put android.json
  gh release edit android -R "$repo" --latest=false --title "Alter for Android" --notes-file "$tmp/notes.md"
  echo "Version $name is on https://github.com/$repo/releases/tag/android"
}

case "$1" in
  build) build ;;
  upload) upload ;;
  *) usage ;;
esac
