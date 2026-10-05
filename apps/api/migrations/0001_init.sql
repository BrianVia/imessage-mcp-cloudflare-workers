CREATE TABLE chats (
  chat_id INTEGER PRIMARY KEY,
  guid TEXT NOT NULL UNIQUE,
  display_name TEXT,
  contact_name TEXT,
  identifier TEXT,
  service TEXT,
  is_group INTEGER NOT NULL DEFAULT 0,
  participants TEXT NOT NULL DEFAULT '[]',
  last_message_at TEXT
);
CREATE INDEX chats_last_message_at ON chats(last_message_at);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  guid TEXT NOT NULL UNIQUE,
  chat_id INTEGER NOT NULL,
  sender TEXT,
  sender_name TEXT,
  is_from_me INTEGER NOT NULL,
  text TEXT,
  service TEXT,
  reply_to_guid TEXT,
  created_at TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX messages_chat_created ON messages(chat_id, created_at);
CREATE INDEX messages_created ON messages(created_at);

CREATE VIRTUAL TABLE messages_fts USING fts5(
  text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
  UPDATE meta SET value = value + 1 WHERE key = 'message_count';
END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  UPDATE meta SET value = value - 1 WHERE key = 'message_count';
END;
CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
END;

-- Counts kept by triggers so /health never scans the tables.
CREATE TABLE meta (key TEXT PRIMARY KEY, value);
INSERT INTO meta (key, value) VALUES ('message_count', 0), ('chat_count', 0);
CREATE TRIGGER chats_ai AFTER INSERT ON chats BEGIN
  UPDATE meta SET value = value + 1 WHERE key = 'chat_count';
END;
CREATE TRIGGER chats_ad AFTER DELETE ON chats BEGIN
  UPDATE meta SET value = value - 1 WHERE key = 'chat_count';
END;
