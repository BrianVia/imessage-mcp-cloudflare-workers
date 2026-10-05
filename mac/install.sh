#!/bin/sh
# Installs the launchd job. Token is read from stdin so it never lands in shell history:
#   ./mac/install.sh < /path/to/token
set -eu
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
LABEL=com.brianvia.imessage-push
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BUN=${BUN:-$HOME/.bun/bin/bun}
[ -x "$BUN" ] || { echo "bun not found at $BUN (set BUN=...)" >&2; exit 1; }
TOKEN=$(head -n1 | tr -d '[:space:]')
[ -n "$TOKEN" ] || { echo "pipe the API token on stdin" >&2; exit 1; }

mkdir -p "$HOME/.config/imessage-push" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
[ -f "$HOME/.config/imessage-push/config.json" ] || cp "$REPO_DIR/mac/config.example.json" "$HOME/.config/imessage-push/config.json"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
umask 077
sed -e "s|__BUN__|$BUN|" -e "s|__REPO_DIR__|$REPO_DIR|" -e "s|__HOME__|$HOME|g" \
  -e "s|__IMESSAGE_MCP_TOKEN__|$TOKEN|" "$REPO_DIR/mac/$LABEL.plist" > "$PLIST"
chmod 600 "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "installed $PLIST (runs every 5 min); log: $HOME/Library/Logs/imessage-push.log"
