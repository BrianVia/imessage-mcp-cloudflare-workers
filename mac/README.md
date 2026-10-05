# Mac push job

`imessage-push.ts` runs under bun every 5 minutes via launchd. It lists chats
with `imsg chats`, reads new messages with `imsg history`, and posts them to
`/ingest`. It never calls any other `imsg` command. Logs hold counts only.

| What | Path |
| --- | --- |
| launchd label | `com.brianvia.imessage-push` |
| plist (holds token, chmod 600) | `~/Library/LaunchAgents/com.brianvia.imessage-push.plist` |
| config | `~/.config/imessage-push/config.json` |
| state (last successful push) | `~/.config/imessage-push/state.json` |
| log | `~/Library/Logs/imessage-push.log` |

Needs [`imsg`](https://github.com/steipete/imsg) (`brew install steipete/tap/imsg`)
and bun at `~/.bun/bin/bun` (override with `BUN=...`).

## Install

```sh
./mac/install.sh < /path/to/token      # token on stdin, never in argv
launchctl kickstart -k gui/$(id -u)/com.brianvia.imessage-push
tail ~/Library/Logs/imessage-push.log
```

### Full Disk Access

`chat.db` is protected. The job runs as the bun binary, so add **that exact
binary** (e.g. `/Users/via/.bun/bin/bun`) in System Settings > Privacy &
Security > Full Disk Access and switch it on. If FDA is missing the log says
`Full Disk Access needed for <path>`. Use that path. Updating bun can replace
the binary, so recheck FDA after an upgrade.

Contact names need Contacts access for the same bun binary (System Settings >
Privacy & Security > Contacts). Without it, new messages arrive with handles
only and each `imsg` call stalls ~3 s on the permission check. Names pushed
earlier (e.g. from an SSH run) are kept, not erased.

## Config

`~/.config/imessage-push/config.json` (see `config.example.json`):

- `window_days` (90): how far back to keep. The server prunes older rows.
- `allowlist` / `denylist`: chat guid, identifier (phone/email/group id), or display name, exact and case-insensitive.
  When `allowlist` is non-empty only those chats are pushed. Excluded chats are deleted
  from the mirror on the next run.
- `imsg_path`: optional. Otherwise the job tries `/opt/homebrew/bin/imsg`, `/usr/local/bin/imsg`, then `PATH`.
- `api_url`: defaults to `https://messages.brianvia.com`.

Changes take effect on the next run. To backfill again (for example after widening
`window_days` or moving to a new Mac), delete `state.json`.

## Verify

```sh
curl -s https://messages.brianvia.com/health
```

## Uninstall

```sh
./mac/uninstall.sh
```

The mirrored data stays in D1 until it ages out. Delete it from the database if needed.
