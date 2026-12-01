const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

function createDatabase(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const db = new Database(filePath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 10000");
  db.pragma("synchronous = FULL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('attendee', 'organizer')),
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
      capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 50000),
      available INTEGER NOT NULL CHECK (available BETWEEN 0 AND capacity),
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_created_at ON events(created_at DESC);

    CREATE TABLE IF NOT EXISTS holds (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      seat_count INTEGER NOT NULL CHECK (seat_count BETWEEN 1 AND 10),
      status TEXT NOT NULL CHECK (status IN ('active', 'confirmed', 'cancelled', 'expired')),
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS holds_event_status ON holds(event_id, status, expires_at);
    CREATE INDEX IF NOT EXISTS holds_user_created ON holds(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      hold_id TEXT NOT NULL UNIQUE REFERENCES holds(id),
      event_id TEXT NOT NULL REFERENCES events(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      seat_count INTEGER NOT NULL CHECK (seat_count BETWEEN 1 AND 10),
      status TEXT NOT NULL CHECK (status IN ('confirmed', 'cancelled')),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bookings_user_created ON bookings(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      user_id TEXT NOT NULL REFERENCES users(id),
      key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
      hold_id TEXT NOT NULL REFERENCES holds(id),
      booking_id TEXT NOT NULL REFERENCES bookings(id),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, key)
    );
  `);

  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  return db;
}

module.exports = { createDatabase };
