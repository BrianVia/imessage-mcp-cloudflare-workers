# imessage-mcp-cloudflare-workers

A **read-only mirror** of Brian's iMessage/SMS history. Data flows one way
(Mac → Worker) every 5 minutes. Nothing here can send, react to, or change
messages: the Worker has no write path to Messages, and the Mac job only runs
`imsg chats` and `imsg history`.

- `apps/api`: Cloudflare Worker + D1 (FTS5 search) at `https://messages.brianvia.com`.
- `mac`: bun script + launchd job that pushes the last 90 days. See [`mac/README.md`](mac/README.md).

Only a rolling window (default 90 days) is stored. Each push and an hourly cron
delete anything older. Attachments are metadata only (name, type, size), never files.

## HTTP API

`GET /health` is public and returns counts and timestamps only. Everything else
requires `Authorization: Bearer <API_TOKEN>`.

- `POST /ingest` upserts `{chats, messages, purge_chat_guids, window_days}` from the Mac job.
- `GET /chats?query=&limit=`
- `GET /chats/:id/messages?before=&after=&limit=`
- `GET /search?q=&chat_id=&sender=&since=&until=&limit=`
- `POST /mcp` stateless Streamable HTTP MCP endpoint.

## MCP

Connect an MCP client to `https://messages.brianvia.com/mcp` with the bearer token.

- `search_messages(query, chat_id?, sender?, since?, until?, limit?)`: full-text search, newest first. `sender: "me"` = Brian's own messages.
- `list_chats(limit?, query?)`: conversations, most recent first.
- `get_chat_history(chat_id, before?, after?, limit?)`: one chat in chronological order.

Messages include sender handle and contact name, `is_from_me`, chat name,
`time` (America/New_York with offset), `time_utc`, text, and attachment metadata.

## Deploy

See [`CLOUDFLARE_SETUP.md`](CLOUDFLARE_SETUP.md). `apps/api/smoke.mjs` is an
end-to-end check that pushes fake rows, searches them, and deletes them.
