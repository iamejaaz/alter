#!/bin/sh
set -eu

pid=$1
dest=$2
source=$3
head=$4
marker=$5
mode=$6

while kill -0 "$pid" 2>/dev/null; do sleep 0.3; done

reopen() {
  case "$mode" in
    window) open "$dest" ;;
    background) open -g "$dest" --args --background ;;
  esac
}
trap reopen EXIT

stage=$(mktemp -d "$(dirname "$dest")/.alter-update.XXXXXXXX")
if ! ditto "$source" "$stage/new" || ! test -x "$stage/new/Contents/MacOS/alter"; then
  rm -rf "$stage"
  exit 1
fi
if ! mv "$dest" "$stage/previous"; then
  rm -rf "$stage"
  exit 1
fi
if ! mv "$stage/new" "$dest"; then
  mv "$stage/previous" "$dest" || exit 1
  rm -rf "$stage"
  exit 1
fi
rm -rf "$stage"
printf '%s\n' "$head" > "$marker"
