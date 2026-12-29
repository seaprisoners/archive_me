CREATE TABLE IF NOT EXISTS guilds (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  icon_hash           TEXT,
  archive_text        INTEGER NOT NULL DEFAULT 1,
  archive_attachments INTEGER NOT NULL DEFAULT 1,
  archive_stickers    INTEGER NOT NULL DEFAULT 1,
  added_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id          TEXT PRIMARY KEY,
  guild_id    TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  type        INTEGER NOT NULL,
  parent_id   TEXT,
  position    INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  history_cursor TEXT,
  history_complete INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,
  username     TEXT NOT NULL,
  display_name TEXT,
  avatar_hash  TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id         TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  guild_id   TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  author_id  TEXT NOT NULL,
  content    TEXT,
  created_at INTEGER NOT NULL,
  edited_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_channel_time ON messages(channel_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_guild_author ON messages(guild_id, author_id);
CREATE INDEX IF NOT EXISTS idx_messages_guild_time ON messages(guild_id, created_at, id);

CREATE TABLE IF NOT EXISTS attachments (
  id           TEXT PRIMARY KEY,
  message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename     TEXT NOT NULL,
  url          TEXT NOT NULL,
  content_type TEXT,
  size         INTEGER
);

CREATE TABLE IF NOT EXISTS message_emojis (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  emoji_key  TEXT NOT NULL,
  name       TEXT,
  is_custom  INTEGER NOT NULL DEFAULT 0,
  animated   INTEGER NOT NULL DEFAULT 0,
  count      INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (message_id, emoji_key)
);

CREATE TABLE IF NOT EXISTS message_stickers (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  sticker_id TEXT NOT NULL,
  name       TEXT NOT NULL,
  format     INTEGER NOT NULL,
  PRIMARY KEY (message_id, sticker_id)
);

CREATE TABLE IF NOT EXISTS member_events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('join', 'leave')),
  at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_events_guild_time ON member_events(guild_id, at);

CREATE TABLE IF NOT EXISTS opted_out_users (
  user_id      TEXT PRIMARY KEY,
  opted_out_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  username     TEXT NOT NULL,
  display_name TEXT,
  avatar_hash  TEXT,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS message_embeds (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('gifv', 'image')),
  url        TEXT NOT NULL,
  source_url TEXT,
  width      INTEGER,
  height     INTEGER,
  PRIMARY KEY (message_id, position)
);

CREATE TABLE IF NOT EXISTS recycle_bin (
  message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  guild_id   TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  deleted_by TEXT,
  reason     TEXT,
  deleted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recycle_bin_guild_time ON recycle_bin(guild_id, deleted_at);

CREATE TABLE IF NOT EXISTS message_pins (
  message_id  TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  pinned_at   INTEGER NOT NULL,
  unpinned_at INTEGER
);

CREATE TABLE IF NOT EXISTS message_reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  emoji_key  TEXT NOT NULL,
  name       TEXT,
  is_custom  INTEGER NOT NULL DEFAULT 0,
  animated   INTEGER NOT NULL DEFAULT 0,
  count      INTEGER NOT NULL,
  PRIMARY KEY (message_id, emoji_key)
);
