import { Hono } from "hono";

interface Env {
  DB: D1Database;
  API_TOKEN: string;
}

export interface PushChat {
  chat_id: number;
  guid: string;
  display_name: string | null;
  contact_name: string | null;
  identifier: string | null;
  service: string | null;
  is_group: boolean;
  participants: Array<{ handle: string; name: string | null }>;
  last_message_at: string | null;
}

export interface Attachment {
  filename: string | null;
  transfer_name: string | null;
  mime_type: string | null;
  uti: string | null;
  total_bytes: number | null;
  is_sticker: boolean;
  missing: boolean;
}

export interface PushMessage {
  id: number;
  guid: string;
  chat_id: number;
  sender: string | null;
  sender_name: string | null;
  is_from_me: boolean;
  text: string | null;
  service: string | null;
  reply_to_guid: string | null;
  created_at: string;
  attachments: Attachment[];
}

interface MessageRow {
  id: number;
  chat_id: number;
  sender: string | null;
  sender_name: string | null;
  is_from_me: number;
  text: string | null;
  service: string | null;
  reply_to_guid: string | null;
  created_at: string;
  attachments: string;
  chat_display_name: string | null;
  chat_contact_name: string | null;
  chat_identifier: string | null;
}

interface ChatRow {
  chat_id: number;
  guid: string;
  display_name: string | null;
  contact_name: string | null;
  identifier: string | null;
  service: string | null;
  is_group: number;
  participants: string;
  last_message_at: string | null;
}

type JsonRpcId = string | number | null;
type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string } };

const DEFAULT_WINDOW_DAYS = 90;
const MAX_INGEST_MESSAGES = 1000;

const MCP_INSTRUCTIONS =
  "Read-only mirror of Brian's iMessage/SMS history (rolling 90-day window, refreshed every ~5 minutes from his Mac). " +
  "Nothing here can send, react to, or change messages. Times are given as America/New_York with offset (time) plus UTC (time_utc). " +
  "Use list_chats to find a conversation's chat_id, get_chat_history to read it, and search_messages for keyword lookups across all chats.";

const MCP_TOOLS = [
  {
    name: "search_messages",
    description:
      "Full-text search over Brian's iMessage/SMS text (last 90 days). Every word in `query` must appear (whole-word, case-insensitive; end a word with * for prefix match). " +
      "Optionally narrow by chat_id (from list_chats), sender (phone/email handle or contact name substring; use \"me\" for Brian's own messages), and since/until (ISO 8601 dates or datetimes). " +
      "Returns newest first: id, chat_id, chat name, sender handle + contact name, is_from_me, time (America/New_York with offset), time_utc, text, attachment metadata. Use get_chat_history with the chat_id and before/after to see surrounding context.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to search for." },
        chat_id: { type: "integer", description: "Only search this chat (chat_id from list_chats)." },
        sender: { type: "string", description: 'Handle or contact-name substring, or "me".' },
        since: { type: "string", description: "Inclusive lower bound, ISO 8601 (e.g. 2026-09-01 or 2026-09-01T09:00:00-04:00)." },
        until: { type: "string", description: "Exclusive upper bound, ISO 8601." },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "list_chats",
    description:
      "List conversations (1:1 and group) that have messages in the last 90 days, most recent first. Returns chat_id, name, identifier, service, is_group, participants (handle + contact name), last_message_at. " +
      "Optional `query` filters by chat name, contact name, handle, or participant (case-insensitive substring).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Substring to match against chat name, contact names, and handles." },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_chat_history",
    description:
      "Read messages from one chat (chat_id from list_chats) in chronological order. With no bounds returns the most recent `limit` messages. " +
      "`before` returns the latest messages strictly before that time; `after` returns the earliest messages strictly after it (use both for a window). Timestamps are ISO 8601. " +
      "Each message has sender handle + contact name, is_from_me, time (America/New_York with offset), time_utc, text, attachment metadata.",
    inputSchema: {
      type: "object",
      properties: {
        chat_id: { type: "integer" },
        before: { type: "string", description: "ISO 8601 exclusive upper bound." },
        after: { type: "string", description: "ISO 8601 exclusive lower bound." },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
      },
      required: ["chat_id"],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const isInt = (value: unknown): value is number => Number.isSafeInteger(value);
const isStrOrNull = (value: unknown) => value === null || typeof value === "string";

function isPushChat(value: unknown): value is PushChat {
  return (
    isRecord(value) &&
    isInt(value.chat_id) &&
    typeof value.guid === "string" &&
    isStrOrNull(value.display_name) &&
    isStrOrNull(value.contact_name) &&
    isStrOrNull(value.identifier) &&
    isStrOrNull(value.service) &&
    typeof value.is_group === "boolean" &&
    Array.isArray(value.participants) &&
    isStrOrNull(value.last_message_at)
  );
}

function isPushMessage(value: unknown): value is PushMessage {
  return (
    isRecord(value) &&
    isInt(value.id) &&
    typeof value.guid === "string" &&
    isInt(value.chat_id) &&
    isStrOrNull(value.sender) &&
    isStrOrNull(value.sender_name) &&
    typeof value.is_from_me === "boolean" &&
    isStrOrNull(value.text) &&
    isStrOrNull(value.service) &&
    isStrOrNull(value.reply_to_guid) &&
    typeof value.created_at === "string" &&
    !Number.isNaN(Date.parse(value.created_at)) &&
    Array.isArray(value.attachments)
  );
}

/** Parses an ISO 8601 string into canonical UTC ISO (the format stored in D1), or null. */
export function toUtcIso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const etFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "longOffset",
});

/** "2026-10-05T01:16:08.354Z" → "2026-10-04T21:16:08-04:00" */
export function toEasternIso(utc: string): string {
  const parts = Object.fromEntries(etFormat.formatToParts(new Date(utc)).map((p) => [p.type, p.value]));
  const offset = parts.timeZoneName === "GMT" ? "+00:00" : parts.timeZoneName!.slice(3);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

/** Turns free text into an FTS5 MATCH expression: every word quoted, trailing * kept as prefix match. */
export function ftsQuery(query: string): string | null {
  const terms = query
    .split(/\s+/)
    .map((word) => {
      const prefix = word.endsWith("*");
      const core = word.replace(/\*+$/, "").replace(/"/g, '""');
      return core ? `"${core}"${prefix ? "*" : ""}` : "";
    })
    .filter(Boolean);
  return terms.length ? terms.join(" ") : null;
}

function chatName(row: { display_name: string | null; contact_name: string | null; identifier: string | null }) {
  return row.display_name || row.contact_name || row.identifier || null;
}

function formatMessage(row: MessageRow) {
  return {
    id: row.id,
    chat_id: row.chat_id,
    chat_name: chatName({
      display_name: row.chat_display_name,
      contact_name: row.chat_contact_name,
      identifier: row.chat_identifier,
    }),
    sender: row.sender,
    sender_name: row.is_from_me ? "me" : row.sender_name,
    is_from_me: row.is_from_me === 1,
    time: toEasternIso(row.created_at),
    time_utc: row.created_at,
    text: row.text,
    attachments: JSON.parse(row.attachments) as Attachment[],
    reply_to_guid: row.reply_to_guid,
    service: row.service,
  };
}

function formatChat(row: ChatRow) {
  return {
    chat_id: row.chat_id,
    name: chatName(row),
    identifier: row.identifier,
    service: row.service,
    is_group: row.is_group === 1,
    participants: JSON.parse(row.participants) as PushChat["participants"],
    last_message_at: row.last_message_at && toEasternIso(row.last_message_at),
    last_message_at_utc: row.last_message_at,
  };
}

const MESSAGE_SELECT = `SELECT m.id, m.chat_id, m.sender, m.sender_name, m.is_from_me, m.text, m.service, m.reply_to_guid,
  m.created_at, m.attachments, c.display_name AS chat_display_name, c.contact_name AS chat_contact_name,
  c.identifier AS chat_identifier
  FROM messages m LEFT JOIN chats c ON c.chat_id = m.chat_id`;

function clampLimit(value: unknown, fallback: number, max: number): number {
  const n = typeof value === "string" ? Number(value) : value;
  return isInt(n) && n > 0 ? Math.min(n, max) : fallback;
}

class BadRequest extends Error {}

function optionalTime(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  const iso = toUtcIso(value);
  if (!iso) throw new BadRequest(`${name} must be an ISO 8601 date or datetime`);
  return iso;
}

export async function searchMessages(db: D1Database, args: Record<string, unknown>) {
  const match = typeof args.query === "string" ? ftsQuery(args.query) : null;
  if (!match) throw new BadRequest("query is required");
  const where = ["messages_fts MATCH ?"];
  const binds: unknown[] = [match];
  if (args.chat_id !== undefined && args.chat_id !== null && args.chat_id !== "") {
    const chatId = Number(args.chat_id);
    if (!isInt(chatId)) throw new BadRequest("chat_id must be an integer");
    where.push("m.chat_id = ?");
    binds.push(chatId);
  }
  if (typeof args.sender === "string" && args.sender.trim()) {
    const sender = args.sender.trim();
    if (sender.toLowerCase() === "me") {
      where.push("m.is_from_me = 1");
    } else {
      where.push("(m.sender LIKE ? OR m.sender_name LIKE ?)");
      binds.push(`%${sender}%`, `%${sender}%`);
    }
  }
  const since = optionalTime(args.since, "since");
  const until = optionalTime(args.until, "until");
  if (since) where.push("m.created_at >= ?"), binds.push(since);
  if (until) where.push("m.created_at < ?"), binds.push(until);
  const limit = clampLimit(args.limit, 20, 100);
  const sql = `${MESSAGE_SELECT} JOIN messages_fts f ON f.rowid = m.id
    WHERE ${where.join(" AND ")} ORDER BY m.created_at DESC LIMIT ?`;
  const { results } = await db.prepare(sql).bind(...binds, limit).all<MessageRow>();
  return results.map(formatMessage);
}

export async function listChats(db: D1Database, args: Record<string, unknown>) {
  const limit = clampLimit(args.limit, 50, 500);
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const sql = query
    ? `SELECT * FROM chats WHERE display_name LIKE ?1 OR contact_name LIKE ?1 OR identifier LIKE ?1 OR participants LIKE ?1
       ORDER BY last_message_at DESC LIMIT ?2`
    : "SELECT * FROM chats ORDER BY last_message_at DESC LIMIT ?2";
  const { results } = await db.prepare(sql).bind(`%${query}%`, limit).all<ChatRow>();
  return results.map(formatChat);
}

export async function getChatHistory(db: D1Database, args: Record<string, unknown>) {
  const chatId = Number(args.chat_id);
  if (!isInt(chatId)) throw new BadRequest("chat_id must be an integer");
  const before = optionalTime(args.before, "before");
  const after = optionalTime(args.after, "after");
  const limit = clampLimit(args.limit, 50, 500);
  const where = ["m.chat_id = ?"];
  const binds: unknown[] = [chatId];
  if (before) where.push("m.created_at < ?"), binds.push(before);
  if (after) where.push("m.created_at > ?"), binds.push(after);
  // Only `after` → read forward from it; otherwise take the newest page and flip it to chronological.
  const forward = after !== null && before === null;
  const sql = `${MESSAGE_SELECT} WHERE ${where.join(" AND ")}
    ORDER BY m.created_at ${forward ? "ASC" : "DESC"}, m.id ${forward ? "ASC" : "DESC"} LIMIT ?`;
  const { results } = await db.prepare(sql).bind(...binds, limit).all<MessageRow>();
  const rows = forward ? results : results.reverse();
  return rows.map(formatMessage);
}

function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

const TOOL_HANDLERS: Record<string, (db: D1Database, args: Record<string, unknown>) => Promise<unknown>> = {
  search_messages: searchMessages,
  list_chats: listChats,
  get_chat_history: getChatHistory,
};

export async function dispatchMcp(body: unknown, db: D1Database): Promise<JsonRpcResponse | null> {
  if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(null, -32600, "Invalid Request");
  }
  const id: JsonRpcId =
    typeof body.id === "string" || typeof body.id === "number" || body.id === null ? body.id : null;

  if (body.method.startsWith("notifications/")) return null;
  if (body.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "imessage", version: "1.0.0" },
        instructions: MCP_INSTRUCTIONS,
      },
    };
  }
  if (body.method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (body.method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  if (body.method !== "tools/call") return rpcError(id, -32601, "Method not found");

  if (!isRecord(body.params) || typeof body.params.name !== "string") {
    return rpcError(id, -32602, "Invalid params");
  }
  const handler = TOOL_HANDLERS[body.params.name];
  if (!handler) {
    return {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: `Unknown tool: ${body.params.name}` }], isError: true },
    };
  }
  const args = isRecord(body.params.arguments) ? body.params.arguments : {};
  try {
    const result = await handler(db, args);
    return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } };
  } catch (error) {
    if (!(error instanceof BadRequest)) throw error;
    return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: error.message }], isError: true } };
  }
}

function cleanAttachment(value: unknown): Attachment {
  const a = isRecord(value) ? value : {};
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const filename = str(a.filename);
  return {
    // Basename only: the Mac's full attachment path is not useful off-device.
    filename: filename && filename.split("/").pop()!,
    transfer_name: str(a.transfer_name),
    mime_type: str(a.mime_type),
    uti: str(a.uti),
    total_bytes: typeof a.total_bytes === "number" ? a.total_bytes : null,
    is_sticker: a.is_sticker === true,
    missing: a.missing === true,
  };
}

/** Deletes data older than the window and chats left with no messages. */
async function prune(db: D1Database, windowDays: number) {
  const cutoff = new Date(Date.now() - windowDays * 86_400_000).toISOString();
  const [messages, chats] = await db.batch([
    db.prepare("DELETE FROM messages WHERE created_at < ? RETURNING id").bind(cutoff),
    db
      .prepare(
        `DELETE FROM chats WHERE (last_message_at IS NULL OR last_message_at < ?)
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = chats.chat_id) RETURNING chat_id`,
      )
      .bind(cutoff),
  ]);
  // meta.changes also counts trigger writes; RETURNING rows are the real count.
  return { messages: messages!.results.length, chats: chats!.results.length };
}

async function windowDays(db: D1Database): Promise<number> {
  const value = await db.prepare("SELECT value FROM meta WHERE key = 'window_days'").first<number>("value");
  return isInt(value) && value > 0 ? value : DEFAULT_WINDOW_DAYS;
}

const app = new Hono<{ Bindings: Env }>();

app.onError((error, c) => {
  if (error instanceof BadRequest) return c.json({ error: error.message }, 400);
  console.error(error);
  return c.json({ error: "internal error" }, 500);
});

// Unauthenticated: counts and timestamps only, never content.
app.get("/health", async (c) => {
  const db = c.env.DB;
  const [meta, range] = await db.batch([
    db.prepare("SELECT key, value FROM meta"),
    db.prepare("SELECT MIN(created_at) AS oldest, MAX(created_at) AS newest FROM messages"),
  ]);
  const m = Object.fromEntries((meta!.results as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value]));
  const r = range!.results[0] as { oldest: string | null; newest: string | null };
  return c.json({
    ok: true,
    last_push_at: m.last_push_at ?? null,
    window_days: m.window_days ?? DEFAULT_WINDOW_DAYS,
    chats: m.chat_count ?? 0,
    messages: m.message_count ?? 0,
    oldest_message_at: r.oldest,
    newest_message_at: r.newest,
  });
});

app.use("*", async (c, next) => {
  if (!c.env.API_TOKEN || c.req.header("Authorization") !== `Bearer ${c.env.API_TOKEN}`) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await next();
});

app.post("/ingest", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!isRecord(body)) return c.json({ error: "body must be a JSON object" }, 400);
  const chats = body.chats ?? [];
  const messages = body.messages ?? [];
  const purge = body.purge_chat_guids ?? [];
  if (!Array.isArray(chats) || !chats.every(isPushChat)) return c.json({ error: "invalid chats" }, 400);
  if (!Array.isArray(messages) || !messages.every(isPushMessage)) return c.json({ error: "invalid messages" }, 400);
  if (!Array.isArray(purge) || !purge.every((g) => typeof g === "string")) {
    return c.json({ error: "invalid purge_chat_guids" }, 400);
  }
  if (messages.length > MAX_INGEST_MESSAGES) {
    return c.json({ error: `at most ${MAX_INGEST_MESSAGES} messages per request` }, 413);
  }
  const days = body.window_days ?? DEFAULT_WINDOW_DAYS;
  if (!isInt(days) || days < 1 || days > 3650) return c.json({ error: "window_days must be 1-3650" }, 400);

  const db = c.env.DB;
  // One statement per kind via json_each, so a batch stays a handful of D1 queries.
  const chatRows = chats.map((chat) => ({
    ...chat,
    is_group: chat.is_group ? 1 : 0,
    participants: JSON.stringify(chat.participants),
    last_message_at: toUtcIso(chat.last_message_at),
  }));
  const messageRows = messages.map((msg) => ({
    ...msg,
    is_from_me: msg.is_from_me ? 1 : 0,
    created_at: toUtcIso(msg.created_at),
    attachments: JSON.stringify(msg.attachments.map(cleanAttachment)),
  }));
  const col = (name: string) => `json_extract(value, '$.${name}')`;
  // Contact names need the pusher to have Contacts access; a push without them
  // (null names) keeps names an earlier push supplied instead of erasing them.
  const stmts: D1PreparedStatement[] = [
    // ROWIDs change if chat.db is rebuilt (e.g. a new Mac); guid is the stable identity,
    // so drop any row holding an incoming guid under a different id before upserting by id.
    db
      .prepare(
        `DELETE FROM chats WHERE chat_id IN (SELECT c.chat_id FROM json_each(?1) j
         JOIN chats c ON c.guid = json_extract(j.value, '$.guid') AND c.chat_id <> json_extract(j.value, '$.chat_id'))`,
      )
      .bind(JSON.stringify(chatRows)),
    db
      .prepare(
        `INSERT INTO chats (chat_id, guid, display_name, contact_name, identifier, service, is_group, participants, last_message_at)
         SELECT ${["chat_id", "guid", "display_name", "contact_name", "identifier", "service", "is_group", "participants", "last_message_at"].map(col).join(", ")}
         FROM json_each(?1) WHERE true
         ON CONFLICT(chat_id) DO UPDATE SET guid = excluded.guid, display_name = excluded.display_name,
           contact_name = COALESCE(excluded.contact_name, chats.contact_name), identifier = excluded.identifier,
           service = excluded.service, is_group = excluded.is_group,
           participants = CASE WHEN excluded.participants LIKE '%"name":"%' OR chats.participants NOT LIKE '%"name":"%'
             THEN excluded.participants ELSE chats.participants END,
           last_message_at = excluded.last_message_at`,
      )
      .bind(JSON.stringify(chatRows)),
    db
      .prepare(
        `DELETE FROM messages WHERE id IN (SELECT m.id FROM json_each(?1) j
         JOIN messages m ON m.guid = json_extract(j.value, '$.guid') AND m.id <> json_extract(j.value, '$.id'))`,
      )
      .bind(JSON.stringify(messageRows)),
    db
      .prepare(
        `INSERT INTO messages (id, guid, chat_id, sender, sender_name, is_from_me, text, service, reply_to_guid, created_at, attachments)
         SELECT ${["id", "guid", "chat_id", "sender", "sender_name", "is_from_me", "text", "service", "reply_to_guid", "created_at", "attachments"].map(col).join(", ")}
         FROM json_each(?1) WHERE true
         ON CONFLICT(id) DO UPDATE SET guid = excluded.guid, chat_id = excluded.chat_id, sender = excluded.sender,
           sender_name = COALESCE(excluded.sender_name, messages.sender_name), is_from_me = excluded.is_from_me, text = excluded.text,
           service = excluded.service, reply_to_guid = excluded.reply_to_guid, created_at = excluded.created_at,
           attachments = excluded.attachments`,
      )
      .bind(JSON.stringify(messageRows)),
    db
      .prepare("DELETE FROM messages WHERE chat_id IN (SELECT chat_id FROM chats WHERE guid IN (SELECT value FROM json_each(?1)))")
      .bind(JSON.stringify(purge)),
    db.prepare("DELETE FROM chats WHERE guid IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(purge)),
  ];
  const maxId = messages.reduce((max, m) => Math.max(max, m.id), 0);
  stmts.push(
    db
      .prepare(
        `INSERT INTO meta (key, value) VALUES ('last_push_at', ?1), ('window_days', ?2), ('last_push_rowid', ?3)
         ON CONFLICT(key) DO UPDATE SET value = CASE WHEN key = 'last_push_rowid'
           THEN MAX(COALESCE(value, 0), excluded.value) ELSE excluded.value END`,
      )
      .bind(new Date().toISOString(), days, maxId),
  );
  await db.batch(stmts);
  const pruned = await prune(db, days);
  return c.json({ chats: chats.length, messages: messages.length, purged_chats: purge.length, pruned });
});

app.get("/chats", async (c) => c.json(await listChats(c.env.DB, c.req.query())));

app.get("/chats/:id/messages", async (c) =>
  c.json(await getChatHistory(c.env.DB, { ...c.req.query(), chat_id: c.req.param("id") })),
);

app.get("/search", async (c) => {
  const q = c.req.query();
  return c.json(await searchMessages(c.env.DB, { ...q, query: q.query ?? q.q }));
});

app.get("/mcp", (c) => c.body(null, 405));

app.post("/mcp", async (c) => {
  const body = await c.req.json().catch(() => undefined);
  if (body === undefined) return c.json(rpcError(null, -32700, "Parse error"), 400);
  const response = await dispatchMcp(body, c.env.DB);
  return response === null ? c.body(null, 202) : c.json(response);
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env) {
    const pruned = await prune(env.DB, await windowDays(env.DB));
    console.log(`cron prune: messages=${pruned.messages} chats=${pruned.chats}`);
  },
} satisfies ExportedHandler<Env>;
