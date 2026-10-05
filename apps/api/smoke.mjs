// End-to-end check with obviously fake data; cleans up after itself.
// BASE=http://localhost:8787 TOKEN=localtest node smoke.mjs
import assert from "node:assert/strict";

const BASE = process.env.BASE ?? "http://localhost:8787";
const auth = { Authorization: `Bearer ${process.env.TOKEN}`, "Content-Type": "application/json" };
const GUID = "smoke-test-fake-chat";
const now = Date.now();

async function call(path, init) {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { ...auth, ...init?.headers } });
  const body = res.status === 202 ? null : await res.json();
  assert.ok(res.ok, `${path} → ${res.status} ${JSON.stringify(body)}`);
  return body;
}
const ingest = (body) => call("/ingest", { method: "POST", body: JSON.stringify(body) });
const mcp = async (method, params) =>
  (await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).result;
const tool = async (name, args) => {
  const result = await mcp("tools/call", { name, arguments: args });
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const health = async () => (await fetch(`${BASE}/health`)).json();

const before = await health();
assert.equal((await fetch(`${BASE}/chats`)).status, 401);

const chat = {
  chat_id: 900000001,
  guid: GUID,
  display_name: "Smoke Test Chat",
  contact_name: null,
  identifier: "+15550100",
  service: "iMessage",
  is_group: false,
  participants: [{ handle: "+15550100", name: "Fake Person" }],
  last_message_at: new Date(now).toISOString(),
};
const msg = (id, guid, text, minsAgo) => ({
  id,
  guid,
  chat_id: chat.chat_id,
  sender: "+15550100",
  sender_name: "Fake Person",
  is_from_me: false,
  text,
  service: "iMessage",
  reply_to_guid: null,
  created_at: new Date(now - minsAgo * 60_000).toISOString(),
  attachments: [{ filename: "/Users/x/Library/Messages/Attachments/a/b/IMG_1.HEIC", mime_type: "image/heic", total_bytes: 10 }],
});
await ingest({
  chats: [chat],
  messages: [msg(900000001, "smoke-1", "zebraquokka alpha", 3), msg(900000002, "smoke-2", "zebraquokka beta", 2)],
});
// Same guid under a new ROWID (rebuilt chat.db) replaces the old row instead of failing.
await ingest({ chats: [chat], messages: [msg(900000003, "smoke-2", "zebraquokka beta edited", 2)] });

const tools = (await mcp("tools/list")).tools.map((t) => t.name).sort();
assert.deepEqual(tools, ["get_chat_history", "list_chats", "search_messages"]);

const hits = await tool("search_messages", { query: "zebraquokka", limit: 5 });
assert.equal(hits.length, 2);
assert.deepEqual(hits.map((h) => h.id), [900000003, 900000001]);
assert.equal(hits[0].chat_name, "Smoke Test Chat");
assert.match(hits[0].time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d-0[45]:00$/);
assert.equal(hits[0].attachments[0].filename, "IMG_1.HEIC");
assert.equal((await tool("search_messages", { query: "zebraquokka", sender: "me" })).length, 0);
assert.equal((await tool("search_messages", { query: "zebraquok*", sender: "fake" })).length, 2);

const history = await tool("get_chat_history", { chat_id: chat.chat_id });
assert.deepEqual(history.map((m) => m.id), [900000001, 900000003]);
const chats = await tool("list_chats", { query: "Smoke Test" });
assert.equal(chats[0].chat_id, chat.chat_id);
assert.equal((await call(`/search?q=zebraquokka`)).length, 2);

const mid = await health();
assert.equal(mid.messages, before.messages + 2);
assert.equal(mid.chats, before.chats + 1);

await ingest({ purge_chat_guids: [GUID] });
assert.equal((await tool("search_messages", { query: "zebraquokka" })).length, 0);
const after = await health();
assert.equal(after.messages, before.messages);
assert.equal(after.chats, before.chats);
console.log("smoke ok", { tools, hits: hits.length, health: after });
