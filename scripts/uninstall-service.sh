#!/usr/bin/env bash
# Remove the Alter background service.
set -euo pipefail

if [[ $(uname -s) == Linux ]]; then
  unit=com.ejaaz.alter.service
  file="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$unit"
  if [[ -f $file ]]; then
    systemctl --user disable --now "$unit"
    rm -f "$file"
    systemctl --user daemon-reload
  fi
  echo "Removed the Alter background service."
  exit 0
fi

LABEL="com.ejaaz.alter"
PLIST_DST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl unload "$PLIST_DST" 2>/dev/null || true
rm -f "$PLIST_DST"
echo "Removed the Alter background service."
