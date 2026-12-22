#!/bin/bash
set -euo pipefail

run=${1:?Supply the Build run ID of the release tag}
repo=${ALTER_REPO:-iamejaaz/alter}
[[ $(uname -m) == arm64 ]] || { echo "Run this on an Apple Silicon Mac" >&2; exit 1; }
read -r event tag sha conclusion < <(gh run view "$run" -R "$repo" --json event,headBranch,headSha,conclusion \
  --jq '[.event, .headBranch, .headSha, .conclusion] | @tsv')
[[ "$event" == push && "$tag" == v* && "$conclusion" == success ]] || {
  echo "Run $run is not a successful tag build" >&2
  exit 1
}

work=$(mktemp -d)
mkdir "$work/src"
gh api "repos/$repo/tarball/$sha" | tar -xz -C "$work/src" --strip-components 1
gh run download "$run" -R "$repo" -n alter-macos-aarch64 -D "$work/src/download"
python3 -m venv "$work/venv"
"$work/venv/bin/pip" install -q ds-store==1.3.4 mac-alias==2.2.4

installed=/Applications/Alter.app
if pgrep -xq alter || [[ -e "$installed" ]]; then
  read -r -p "Quit Alter and replace $installed with the $tag build? [y/N] " answer
  [[ "$answer" == y ]] || exit 1
  osascript -e 'tell application id "com.ejaaz.alter" to quit' 2>/dev/null || true
  for _ in {1..20}; do pgrep -xq alter || break; sleep 1; done
  ! pgrep -xq alter || { echo "Alter is still running" >&2; exit 1; }
  [[ ! -e "$installed" ]] || mv "$installed" "$work/Alter-previous.app"
fi

cd "$work/src"
PATH="$work/venv/bin:$PATH" GITHUB_ACTIONS=true RUNNER_OS=macOS RUNNER_ARCH=ARM64 \
  GITHUB_EVENT_NAME=push MAC_SIGNING_MODE=${MAC_SIGNING_MODE:-adhoc} bash scripts/macos/verify-download.sh
(cd download && shasum -a 256 dmg/*.dmg macos/*.app.tar.gz macos/*.app.tar.gz.sig) > "$work/verified-macos-aarch64.sha256"
open "$installed"
echo "Apple Silicon $tag passed. Publish with:"
echo "gh workflow run publish.yml -R $repo --ref $tag -f build_run=$run -f mac_tested=true -f arm_sha256=\"\$(cat $work/verified-macos-aarch64.sha256)\""
