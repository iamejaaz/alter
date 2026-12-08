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

stage=$(mktemp -d "$dest.update.XXXXXXXX")
if ! ditto "$source" "$stage/new.app" || ! test -x "$stage/new.app/Contents/MacOS/alter"; then
  rm -rf "$stage"
  exit 1
fi
if ! mv "$dest" "$stage/previous.app"; then
  rm -rf "$stage"
  exit 1
fi
if ! mv "$stage/new.app" "$dest"; then
  mv "$stage/previous.app" "$dest" || exit 1
  rm -rf "$stage"
  exit 1
fi
rm -rf "$stage"
printf '%s\n' "$head" > "$marker"
