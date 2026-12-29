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
  local src="$cache/src" sdk=/Library/Developer/CommandLineTools/SDKs/MacOSX15.5.sdk
  [[ -d "$sdk" ]] || { echo "Missing $sdk, the SDK of the GitHub Mac builds" >&2; exit 1; }
  rm -rf "$cache/out" "$cache/git" "$src"
  mkdir -p "$out/dmg" "$out/macos" "$src"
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

  rustc --version
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  python_tools "$cache/venv"
  npm ci
  printf '{"build":{"beforeBuildCommand":"npx vite build"},"bundle":{"createUpdaterArtifacts":true}}' > packaging.json
  npm run tauri signer generate -- --ci -p "" -f -w "$cache/throwaway.key" > /dev/null

  local arch target bundle app
  for arch in aarch64 x64; do
    target=aarch64-apple-darwin
    [[ $arch == aarch64 ]] || target=x86_64-apple-darwin
    bundle="$cache/target/$target/release/bundle"
    app="$bundle/macos/Alter.app"
    rm -rf "$bundle"
    GIT_DIR="$cache/git" SDKROOT="$sdk" CARGO_TARGET_DIR="$cache/target" \
      TAURI_SIGNING_PRIVATE_KEY=$(cat "$cache/throwaway.key") TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
      npm run tauri build -- --config packaging.json --config scripts/macos/adhoc.json --bundles app --target "$target"
    if otool -L "$app/Contents/MacOS/alter" | tail -n +2 | grep -Ev '^\s+(/System/Library|/usr/lib)/'; then
      echo "The $arch app needs a library that other Macs do not have" >&2
      exit 1
    fi
    PATH="$cache/venv/bin:$PATH" bash scripts/macos/build-dmg.sh "$app" "$out/dmg/Alter_${version}_$arch.dmg"
    mv "$app.tar.gz" "$out/macos/Alter_${version}_$arch.app.tar.gz"
    rm -rf "$bundle"
    CARGO_TARGET_DIR="$cache/target" cargo clean --manifest-path src-tauri/Cargo.toml --release --target "$target" -p alter
  done
  rm -rf "$cache"/throwaway.key* node_modules
  git --git-dir="$cache/git" rev-parse HEAD > "$out/commit"
  mv "$src" "$out/src"
  cd "$out"
  shasum -a 256 dmg/*.dmg macos/*.app.tar.gz | tee macos.sha256
  echo "Built $ref. Next: release-local.sh test $ref"
}

replace_installed() {
  installed=/Applications/Alter.app
  if pgrep -xq alter || [[ -e "$installed" ]]; then
    read -r -p "Quit Alter and replace $installed with the $tag build? [y/N] " answer
    [[ "$answer" == y ]] || exit 1
    osascript -e 'tell application id "com.ejaaz.alter" to quit' 2>/dev/null || true
    for _ in {1..20}; do pgrep -xq alter || break; sleep 1; done
    ! pgrep -xq alter || { echo "Alter is still running" >&2; exit 1; }
    if [[ -e "$installed" ]]; then
      mv "$installed" "$work/Alter-previous.app"
      echo "The previous copy is $work/Alter-previous.app"
    fi
  fi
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
  cp "$out/macos.sha256" "$out/verified-macos.sha256"
  open "$installed"
  echo "Both Mac versions of $tag passed. Next: release-local.sh upload $tag"
}

upload() {
  local draft="mac-$ref" sha run conclusion
  [[ -f "$out/verified-macos.sha256" ]] || { echo "Run release-local.sh test $ref first" >&2; exit 1; }
  cd "$out"
  shasum -a 256 -c verified-macos.sha256
  sha=$(cat commit)
  read -r run conclusion < <(gh run list -R "$repo" --workflow release.yml --event push --branch "$ref" --commit "$sha" \
    --limit 1 --json databaseId,conclusion --jq '.[] | [.databaseId, .conclusion] | @tsv') || {
    echo "No Build run for $ref at $sha" >&2
    exit 1
  }
  if ! gh release view "$draft" -R "$repo" > /dev/null 2>&1; then
    gh release create "$draft" -R "$repo" --draft --prerelease --title "Mac files for $ref" \
      --notes "Unsigned files for the publish workflow. Do not publish this draft."
  fi
  [[ $(gh release view "$draft" -R "$repo" --json isDraft --jq .isDraft) == true ]] || {
    echo "$draft is not a draft" >&2
    exit 1
  }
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
