// Pushes recent iMessage history to the read-only mirror Worker.
// Only ever runs `imsg chats` and `imsg history` — nothing that sends or changes Messages.
// Contact names come from the AddressBook databases, opened read-only (see contacts.ts).
// Logs counts only, never message content.
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadContacts, normalizeHandle } from "./contacts";

interface Config {
  api_url: string;
  window_days: number;
  allowlist: string[];
  denylist: string[];
  imsg_path?: string;
}

interface ImsgChat {
  id: number;
  guid: string;
  name?: string;
  display_name?: string;
  contact_name?: string;
  identifier?: string;
  service?: string;
  is_group?: boolean;
  participants?: string[];
  last_message_at?: string;
}

interface ImsgMessage {
  id: number;
  guid: string;
  chat_id: number;
  sender?: string;
  sender_name?: string;
  is_from_me?: boolean;
  text?: string | null;
  reply_to_guid?: string;
  created_at: string;
  attachments?: Array<Record<string, unknown>>;
}

const HOME = homedir();
const CONFIG_PATH = join(HOME, ".config/imessage-push/config.json");
const STATE_PATH = join(HOME, ".config/imessage-push/state.json");
const CONTACTS_PATH = join(HOME, ".config/imessage-push/contacts.json");
const CHAT_DB = join(HOME, "Library/Messages/chat.db");
const OVERLAP_MS = 15 * 60_000;
const BATCH_MESSAGES = 500;
const BATCH_BYTES = 1_000_000;

function log(line: string) {
  console.log(`${new Date().toISOString()} ${line}`);
}

function fail(line: string): never {
  log(`ERROR ${line}`);
  process.exit(1);
}

function readJson<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}

function loadConfig(): Config {
  const file = readJson<Partial<Config>>(CONFIG_PATH) ?? {};
  return {
    api_url: (file.api_url ?? "https://messages.brianvia.com").replace(/\/$/, ""),
    window_days: file.window_days ?? 90,
    allowlist: file.allowlist ?? [],
    denylist: file.denylist ?? [],
    imsg_path: file.imsg_path,
  };
}

function resolveImsg(config: Config): string {
  const candidates = [config.imsg_path, "/opt/homebrew/bin/imsg", "/usr/local/bin/imsg", Bun.which("imsg")];
  const found = candidates.find((path): path is string => !!path && existsSync(path));
  return found ?? fail("imsg not found; set imsg_path in " + CONFIG_PATH);
}

function processPath(): string {
  try {
    return realpathSync(process.execPath);
  } catch {
    return process.execPath;
  }
}

function fdaError(): never {
  const exec = process.execPath;
  const real = processPath();
  fail(
    `Full Disk Access needed for ${exec}${real !== exec ? ` (resolves to ${real})` : ""} — ` +
      "enable it in System Settings > Privacy & Security > Full Disk Access, then rerun.",
  );
}

function checkChatDbReadable() {
  try {
    closeSync(openSync(CHAT_DB, "r"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") fdaError();
    fail(`cannot open ${CHAT_DB}: ${code}`);
  }
}

async function imsg<T>(bin: string, args: string[]): Promise<T[]> {
  if (args[0] !== "chats" && args[0] !== "history") throw new Error("read-only: only chats/history allowed");
  const proc = Bun.spawn([bin, ...args, "--json"], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    if (/authoriz|permission|not permitted|full disk/i.test(stderr)) fdaError();
    fail(`imsg ${args[0]} exited ${code}: ${stderr.trim().slice(0, 300)}`);
  }
  return stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

function matches(chat: ImsgChat, patterns: string[]): boolean {
  const fields = [chat.guid, chat.identifier, chat.display_name, chat.name, chat.contact_name]
    .filter((f): f is string => !!f)
    .map((f) => f.toLowerCase());
  return patterns.some((p) => fields.includes(p.toLowerCase()));
}

async function post(config: Config, token: string, body: unknown) {
  const res = await fetch(`${config.api_url}/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) fail(`ingest ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json() as Promise<{ pruned: { messages: number; chats: number } }>;
}

async function main() {
  const token = process.env.IMESSAGE_MCP_TOKEN || fail("IMESSAGE_MCP_TOKEN is not set");
  const config = loadConfig();
  const bin = resolveImsg(config);
  checkChatDbReadable();

  const startedAt = new Date();
  const windowStart = startedAt.getTime() - config.window_days * 86_400_000;
  const state = readJson<{ last_success_at?: string; contacts_hash?: string }>(STATE_PATH);
  const contacts = loadContacts(HOME, CONTACTS_PATH);
  // New or changed contacts re-send the whole window so older rows pick up the names.
  const lastSuccess =
    state?.last_success_at && state.contacts_hash === contacts.hash
      ? Date.parse(state.last_success_at) - OVERLAP_MS
      : windowStart;
  const since = new Date(Math.max(windowStart, lastSuccess)).toISOString();

  const allChats = await imsg<ImsgChat>(bin, ["chats", "--limit", "100000"]);
  const inWindow = allChats.filter((c) => c.last_message_at && Date.parse(c.last_message_at) >= windowStart);
  const excluded = (c: ImsgChat) =>
    matches(c, config.denylist) || (config.allowlist.length > 0 && !matches(c, config.allowlist));
  const purgeGuids = inWindow.filter(excluded).map((c) => c.guid);
  const changed = inWindow.filter((c) => !excluded(c) && Date.parse(c.last_message_at!) >= Date.parse(since));

  const messages: ImsgMessage[] = [];
  for (const chat of changed) {
    messages.push(
      ...(await imsg<ImsgMessage>(bin, [
        "history", "--chat-id", String(chat.id), "--start", since, "--limit", "100000", "--attachments",
      ])),
    );
  }

  // imsg gives participants as bare handles; prefer AddressBook names, then names imsg put on senders.
  const names = new Map<string, string>();
  for (const m of messages) if (m.sender && m.sender_name) names.set(m.sender, m.sender_name);
  const nameOf = (handle?: string | null) =>
    (handle && (contacts.names.get(normalizeHandle(handle)) ?? names.get(handle))) || null;
  const chatById = new Map(changed.map((c) => [c.id, c]));
  const chats = changed.map((c) => {
    // 1:1 chats usually carry the bare handle as their title; drop it so the contact name shows instead.
    const title = c.display_name || c.name || null;
    const titleIsHandle = !!title && !!c.identifier && normalizeHandle(title) === normalizeHandle(c.identifier);
    return {
      chat_id: c.id,
      guid: c.guid,
      display_name: titleIsHandle ? null : title,
      contact_name: c.contact_name || (c.is_group ? null : nameOf(c.identifier)),
      identifier: c.identifier || null,
      service: c.service || null,
      is_group: !!c.is_group,
      participants: (c.participants ?? []).map((handle) => ({ handle, name: nameOf(handle) })),
      last_message_at: c.last_message_at ?? null,
    };
  });
  const payload = messages
    .filter((m) => Date.parse(m.created_at) >= windowStart)
    .map((m) => ({
      id: m.id,
      guid: m.guid,
      chat_id: m.chat_id,
      sender: m.sender || null,
      sender_name: m.sender_name || nameOf(m.sender),
      is_from_me: !!m.is_from_me,
      text: m.text ?? null,
      service: chatById.get(m.chat_id)?.service ?? null,
      reply_to_guid: m.reply_to_guid || null,
      created_at: m.created_at,
      attachments: m.attachments ?? [],
    }));

  // Chats go in the first request; messages are split by count and size.
  const batches: Array<typeof payload> = [];
  let current: typeof payload = [];
  let bytes = 0;
  for (const m of payload) {
    const size = JSON.stringify(m).length;
    if (current.length && (current.length >= BATCH_MESSAGES || bytes + size > BATCH_BYTES)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(m);
    bytes += size;
  }
  batches.push(current);

  let pruned = { messages: 0, chats: 0 };
  for (const [i, batch] of batches.entries()) {
    const result = await post(config, token, {
      chats: i === 0 ? chats : [],
      messages: batch,
      purge_chat_guids: i === 0 ? purgeGuids : [],
      window_days: config.window_days,
    });
    pruned = result.pruned;
  }

  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify({ last_success_at: startedAt.toISOString(), contacts_hash: contacts.hash }, null, 2));
  log(
    `ok since=${since} contacts=${contacts.names.size} chats=${chats.length} messages=${payload.length} batches=${batches.length} ` +
      `purged_chats=${purgeGuids.length} pruned_messages=${pruned.messages} pruned_chats=${pruned.chats}`,
  );
}

await main().catch((error) => fail(String(error instanceof Error ? error.message : error).slice(0, 200)));
