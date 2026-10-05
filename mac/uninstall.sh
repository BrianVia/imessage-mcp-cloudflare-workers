#!/bin/sh
# Removes the launchd job. Leaves config/state and the mirrored data alone.
set -eu
LABEL=com.brianvia.imessage-push
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "removed $LABEL"
