#!/bin/bash
set -euo pipefail

usage() {
  echo "Usage: release-local.sh build vX.Y.Z | test vX.Y.Z | test <Build run ID> | upload vX.Y.Z" >&2
  exit 1
}
[[ $# == 2 ]] || usage
mode=$1
ref=$2
repo=${ALTER_REPO:-iamejaaz/alter}
cache=${ALTER_RELEASE_CACHE:-$HOME/Library/Caches/alter-release}
out="$cache/out/$ref"
[[ $(uname -m) == arm64 ]] || { echo "Run this on an Apple Silicon Mac" >&2; exit 1; }

python_tools() {
  python3 -m venv --clear "$1"
  "$1/bin/pip" install -q dmgbuild==1.6.7 ds-store==1.3.4 mac-alias==2.2.4
}

require_tag() {
  [[ "$ref" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage
}

build() {
  local src sdk=/Library/Developer/CommandLineTools/SDKs/MacOSX15.5.sdk
  [[ -d "$sdk" ]] || { echo "Missing $sdk, the SDK of the GitHub Mac builds" >&2; exit 1; }
  mkdir -p "$cache"
  exec 9> "$cache/lock"
  lockf -s -t 0 9 || { echo "Another build is still running" >&2; exit 1; }
  tmp=$(mktemp -d "$(getconf DARWIN_USER_TEMP_DIR)alter-release.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  src="$tmp/src"
  rm -rf "$out" "$cache/git"
  mkdir -p "$out/dmg" "$out/macos" "$src"
  find "$cache/out" -mindepth 1 -maxdepth 1 -mtime +2 -exec rm -rf {} +
  if [[ -d "$cache/target" && $(du -sk "$cache/target" | cut -f1) -gt $((6 * 1024 * 1024)) ]]; then
    echo "The build cache is over 6 GB. This build starts from scratch."
    rm -rf "$cache/target"
  fi

  git init -q --bare "$cache/git"
  git -C "$cache/git" fetch -q --depth 1 "https://github.com/$repo.git" "refs/tags/$ref"
  git --git-dir="$cache/git" --work-tree="$src" checkout -q --detach FETCH_HEAD
  cd "$src"
  version=$(node -p "require('./src-tauri/tauri.conf.json').version")
  [[ "$ref" == "v$version" ]] || { echo "Tag must match v$version" >&2; exit 1; }

  export RUSTUP_HOME="$cache/rustup" RUSTUP_TOOLCHAIN=stable RUSTFLAGS="--remap-path-prefix=$HOME=/build"
  rustup toolchain install stable --profile minimal --no-self-update --target aarch64-apple-darwin,x86_64-apple-darwin
  rustc --version
  python_tools "$cache/venv"
  npm ci
  printf '{"build":{"beforeBuildCommand":"npx vite build"},"bundle":{"createUpdaterArtifacts":true}}' > packaging.json
  npm run tauri signer generate -- --ci -p "" -f -w "$tmp/throwaway.key" > /dev/null

  export GIT_DIR="$cache/git" SDKROOT="$sdk" CARGO_TARGET_DIR="$cache/target"
  local arch target bundle app
  for arch in aarch64 x64; do
    target=aarch64-apple-darwin
    [[ $arch == aarch64 ]] || target=x86_64-apple-darwin
    bundle="$cache/target/$target/release/bundle"
    app="$bundle/macos/Alter.app"
    rm -rf "$bundle"
    TAURI_SIGNING_PRIVATE_KEY=$(cat "$tmp/throwaway.key") TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
      npm run tauri build -- --config packaging.json --config scripts/macos/adhoc.json --bundles app --target "$target"
    if otool -L "$app/Contents/MacOS/alter" | tail -n +2 | grep -Ev '^\s+(/System/Library|/usr/lib)/'; then
      echo "The $arch app needs a library that other Macs do not have" >&2
      exit 1
    fi
    if [[ $arch == aarch64 ]]; then
      MACOSX_DEPLOYMENT_TARGET=$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$app/Contents/Info.plist") \
        cargo test --manifest-path src-tauri/Cargo.toml --release --locked --lib --features tauri/custom-protocol \
        --target "$target" -- awake:: peer
    fi
    PATH="$cache/venv/bin:$PATH" bash scripts/macos/build-dmg.sh "$app" "$out/dmg/Alter_${version}_$arch.dmg"
    mv "$app.tar.gz" "$out/macos/Alter_${version}_$arch.app.tar.gz"
    rm -rf "$bundle"
    cargo clean --manifest-path src-tauri/Cargo.toml --release --target "$target" -p alter
  done
  rm -rf node_modules
  git rev-parse HEAD > "$out/commit"
  mv "$src" "$out/src"
  cd "$out"
  shasum -a 256 dmg/*.dmg macos/*.app.tar.gz | tee macos.sha256
  echo "Built $ref. Next: release-local.sh test $ref"
}

quit_alter() {
  pgrep -xq alter || return 0
  osascript -e 'tell application id "com.ejaaz.alter" to quit' 2>/dev/null || true
  for _ in {1..20}; do pgrep -xq alter || return 0; sleep 1; done
  echo "Alter is still running" >&2
  return 1
}

restore_installed() {
  quit_alter || true
  [[ ! -e "$installed" ]] || mv "$installed" "$work/Alter-failed.app"
  [[ ! -e "$work/Alter-previous.app" ]] || mv "$work/Alter-previous.app" "$installed"
  echo "The test failed. $installed is again what it was before the test." >&2
}

replace_installed() {
  installed=/Applications/Alter.app
  if pgrep -xq alter || [[ -e "$installed" ]]; then
    read -r -p "Quit Alter and replace $installed with the $tag build? [y/N] " answer
    [[ "$answer" == y ]] || exit 1
    quit_alter
    if [[ -e "$installed" ]]; then
      mv "$installed" "$work/Alter-previous.app"
      echo "The previous copy is $work/Alter-previous.app"
    fi
  fi
  trap restore_installed EXIT
}

check_download() {
  rm -rf updater
  PATH="$work/venv/bin:$PATH" GITHUB_ACTIONS=true RUNNER_OS=macOS RUNNER_ARCH="$1" \
    GITHUB_EVENT_NAME=push MAC_SIGNING_MODE=${MAC_SIGNING_MODE:-adhoc} bash scripts/macos/verify-download.sh
}

test_run() {
  read -r event tag sha conclusion < <(gh run view "$ref" -R "$repo" --json event,headBranch,headSha,conclusion \
    --jq '[.event, .headBranch, .headSha, .conclusion] | @tsv')
  [[ "$event" == push && "$tag" == v* && "$conclusion" == success ]] || {
    echo "Run $ref is not a successful tag build" >&2
    exit 1
  }
  mkdir "$work/src"
  gh api "repos/$repo/tarball/$sha" | tar -xz -C "$work/src" --strip-components 1
  gh run download "$ref" -R "$repo" -n alter-macos-aarch64 -D "$work/src/download"
  python_tools "$work/venv"
  replace_installed
  cd "$work/src"
  check_download ARM64
  (cd download && shasum -a 256 dmg/*.dmg macos/*.app.tar.gz macos/*.app.tar.gz.sig) > "$work/verified-macos-aarch64.sha256"
  trap - EXIT
  open "$installed"
  echo "Apple Silicon $tag passed. Publish with:"
  echo "gh workflow run publish.yml -R $repo --ref $tag -f build_run=$ref -f mac_tested=true -f mac_sha256=\"\$(cat $work/verified-macos-aarch64.sha256)\""
}

test_tag() {
  tag=$ref
  (cd "$out" && rm -f verified-macos.sha256 && shasum -a 256 -c macos.sha256)
  mkdir -p "$work/src/download"
  cp -R "$out/src/" "$work/src"
  cp -R "$out/dmg" "$out/macos" "$work/src/download"
  python_tools "$work/venv"
  replace_installed
  cd "$work/src"
  check_download X64
  mv "$installed" "$work/Alter-x64.app"
  check_download ARM64
  (cd download && shasum -a 256 dmg/*.dmg macos/*.app.tar.gz) > "$out/verified-macos.sha256"
  trap - EXIT
  open "$installed"
  echo "Both Mac versions of $tag passed. Next: release-local.sh upload $tag"
}

upload() {
  local draft sha run conclusion state
  [[ -f "$out/verified-macos.sha256" ]] || { echo "Run release-local.sh test $ref first" >&2; exit 1; }
  cd "$out"
  shasum -a 256 -c verified-macos.sha256
  sha=$(cat commit)
  draft="mac-$ref-${sha:0:12}"
  read -r run conclusion < <(gh run list -R "$repo" --workflow release.yml --event push --branch "$ref" --commit "$sha" \
    --limit 1 --json databaseId,conclusion --jq '.[] | [.databaseId, .conclusion] | @tsv') || {
    echo "No Build run for $ref at $sha" >&2
    exit 1
  }
  state=$(gh release list -R "$repo" --limit 100 --json tagName,isDraft --jq ".[] | select(.tagName == \"$draft\") | .isDraft")
  if [[ -z "$state" ]]; then
    gh release create "$draft" -R "$repo" --draft --prerelease --title "Mac files for $ref" \
      --notes "Unsigned files for the publish workflow. Do not publish this draft."
  elif [[ "$state" != true ]]; then
    echo "$draft is not a single draft" >&2
    exit 1
  fi
  gh release upload "$draft" -R "$repo" --clobber dmg/*.dmg macos/*.app.tar.gz
  [[ "$conclusion" == success ]] || echo "Build run $run has not succeeded yet. Wait for it before you publish."
  echo "Publish with:"
  echo "gh workflow run publish.yml -R $repo --ref $ref -f build_run=$run -f mac_tested=true -f mac_sha256=\"\$(cat '$out/verified-macos.sha256')\""
}

case "$mode" in
  build) require_tag; build ;;
  test)
    work=$(mktemp -d)
    if [[ "$ref" =~ ^[0-9]+$ ]]; then test_run; else require_tag; test_tag; fi
    ;;
  upload) require_tag; upload ;;
  *) usage ;;
esac
