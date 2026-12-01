const crypto = require("node:crypto");
const path = require("node:path");
const { promisify } = require("node:util");
const express = require("express");
const { createDatabase } = require("./db");

const scrypt = promisify(crypto.scrypt);
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_HOLD_TTL_MS = 2 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function cookieValue(req, name) {
  const cookies = (req.headers.cookie || "").split(";");
  for (const cookie of cookies) {
    const [key, ...value] = cookie.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return null;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createApp({ db, holdTtlMs = DEFAULT_HOLD_TTL_MS } = {}) {
  if (!db) throw new Error("createApp requires a database connection");
  if (!Number.isSafeInteger(holdTtlMs) || holdTtlMs <= 0) {
    throw new Error("holdTtlMs must be a positive integer");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));
  app.use("/api", (req, res, next) => {
    if (req.body !== undefined && (req.body === null || typeof req.body !== "object" || Array.isArray(req.body))) {
      return res.status(400).json({ error: "Request body must be a JSON object." });
    }
    if (req.body === undefined) req.body = {};
    next();
  });

  const statements = {
    getUser: db.prepare("SELECT id, name, email, role FROM users WHERE id = ?"),
    releaseExpired: db.prepare(`
      SELECT id, event_id, seat_count FROM holds
      WHERE status = 'active' AND expires_at <= ?
    `),
    expireHold: db.prepare(`
      UPDATE holds SET status = 'expired'
      WHERE id = ? AND status = 'active' AND expires_at <= ?
    `),
    addAvailable: db.prepare("UPDATE events SET available = available + ? WHERE id = ?"),
  };

  const expireHolds = db.transaction((now) => {
    const expired = statements.releaseExpired.all(now);
    for (const hold of expired) {
      if (statements.expireHold.run(hold.id, now).changes === 1) {
        statements.addAvailable.run(hold.seat_count, hold.event_id);
      }
    }
  });

  function requireAuth(req, res, next) {
    const token = cookieValue(req, "seatwise_session");
    if (!token) return res.status(401).json({ error: "Sign in to continue." });

    const session = db.prepare(`
      SELECT user_id, expires_at FROM sessions WHERE token_hash = ?
    `).get(hashToken(token));
    if (!session || session.expires_at <= Date.now()) {
      if (session) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
      res.clearCookie("seatwise_session", cookieOptions());
      return res.status(401).json({ error: "Your session has expired. Please sign in again." });
    }

    req.user = statements.getUser.get(session.user_id);
    if (!req.user) return res.status(401).json({ error: "Your account is no longer available." });
    next();
  }

  function requireOrganizer(req, res, next) {
    if (req.user.role !== "organizer") {
      return res.status(403).json({ error: "Only organisers can create events." });
    }
    next();
  }

  function cookieOptions() {
    return {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
    };
  }

  function startSession(userId, res) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + SESSION_TTL_MS;
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(hashToken(token), userId, expiresAt);
    res.cookie("seatwise_session", token, {
      ...cookieOptions(),
      expires: new Date(expiresAt),
    });
  }

  app.get("/health", (_req, res) => res.json({ ok: true }));

  app.post("/api/auth/signup", asyncRoute(async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const role = req.body.role === "organizer" ? "organizer" : "attendee";

    if (!name || name.length > 80) return res.status(400).json({ error: "Name must be 1–80 characters." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return res.status(400).json({ error: "Enter a valid email address." });
    }
    if (password.length < 10 || password.length > 200) {
      return res.status(400).json({ error: "Password must be 10–200 characters." });
    }

    const salt = crypto.randomBytes(16);
    const derived = await scrypt(password, salt, 64);
    const passwordHash = `${salt.toString("hex")}:${derived.toString("hex")}`;
    const userId = crypto.randomUUID();
    try {
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(userId, name, email, passwordHash, role, Date.now());
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return res.status(409).json({ error: "An account with that email already exists." });
      }
      throw error;
    }

    startSession(userId, res);
    res.status(201).json({ user: statements.getUser.get(userId) });
  }));

  app.post("/api/auth/login", asyncRoute(async (req, res) => {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const record = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    if (!record || password.length > 200) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }

    const [saltHex, hashHex] = record.password_hash.split(":");
    const actual = await scrypt(password, Buffer.from(saltHex, "hex"), 64);
    if (!crypto.timingSafeEqual(actual, Buffer.from(hashHex, "hex"))) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }

    startSession(record.id, res);
    res.json({ user: statements.getUser.get(record.id) });
  }));

  app.post("/api/auth/logout", requireAuth, (req, res) => {
    const token = cookieValue(req, "seatwise_session");
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    res.clearCookie("seatwise_session", cookieOptions());
    res.status(204).end();
  });

  app.get("/api/me", requireAuth, (req, res) => res.json({ user: req.user }));

  app.get("/api/events", requireAuth, (_req, res) => {
    expireHolds.immediate(Date.now());
    const events = db.prepare(`
      SELECT e.id, e.name, e.capacity, e.available, e.created_at, u.name AS organiser,
        COALESCE((SELECT SUM(h.seat_count) FROM holds h
          WHERE h.event_id = e.id AND h.status = 'active'), 0) AS active_holds,
        COALESCE((SELECT SUM(b.seat_count) FROM bookings b
          WHERE b.event_id = e.id AND b.status = 'confirmed'), 0) AS confirmed_bookings
      FROM events e JOIN users u ON u.id = e.created_by
      ORDER BY e.created_at DESC
    `).all().map((event) => ({
      ...event,
      available: event.capacity - event.active_holds - event.confirmed_bookings,
    }));
    res.json({ events });
  });

  app.post("/api/events", requireAuth, requireOrganizer, (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const capacity = req.body.capacity;
    if (!name || name.length > 120) {
      return res.status(400).json({ error: "Event name must be 1–120 characters." });
    }
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 50000) {
      return res.status(400).json({ error: "Capacity must be a whole number between 1 and 50,000." });
    }

    const id = crypto.randomUUID();
    const createdAt = Date.now();
    db.prepare(`
      INSERT INTO events (id, name, capacity, available, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, name, capacity, capacity, req.user.id, createdAt);
    res.status(201).json({ event: { id, name, capacity, available: capacity, created_at: createdAt } });
  });

  app.post("/api/events/:eventId/holds", requireAuth, (req, res) => {
    const seatCount = req.body.seatCount;
    if (!Number.isSafeInteger(seatCount) || seatCount < 1 || seatCount > 10) {
      return res.status(400).json({ error: "Choose between 1 and 10 seats per hold." });
    }

    const hold = db.transaction(() => {
      expireHolds(Date.now());
      const event = db.prepare("SELECT id FROM events WHERE id = ?").get(req.params.eventId);
      if (!event) return { error: "Event not found.", status: 404 };

      const now = Date.now();
      const reserved = db.prepare(`
        UPDATE events SET available = available - ?
        WHERE id = ? AND available >= ?
      `).run(seatCount, event.id, seatCount);
      if (reserved.changes !== 1) return { error: "Not enough seats are available.", status: 409 };

      const id = crypto.randomUUID();
      const expiresAt = now + holdTtlMs;
      db.prepare(`
        INSERT INTO holds (id, event_id, user_id, seat_count, status, expires_at, created_at)
        VALUES (?, ?, ?, ?, 'active', ?, ?)
      `).run(id, event.id, req.user.id, seatCount, expiresAt, now);
      return { hold: { id, event_id: event.id, seat_count: seatCount, status: "active", expires_at: expiresAt } };
    }).immediate();

    if (hold.error) return res.status(hold.status).json({ error: hold.error });
    res.status(201).json({ hold: hold.hold });
  });

  app.post("/api/holds/:holdId/confirm", requireAuth, (req, res) => {
    const key = req.get("Idempotency-Key");
    if (typeof key !== "string" || key.length < 1 || key.length > 200) {
      return res.status(400).json({ error: "Provide an Idempotency-Key header (1–200 characters)." });
    }

    const result = db.transaction(() => {
      expireHolds(Date.now());
      const previous = db.prepare(`
        SELECT i.hold_id, b.id, b.event_id, b.seat_count, b.status, b.created_at
        FROM idempotency_keys i JOIN bookings b ON b.id = i.booking_id
        WHERE i.user_id = ? AND i.key = ?
      `).get(req.user.id, key);
      if (previous) {
        if (previous.hold_id !== req.params.holdId) {
          return { error: "This idempotency key was already used for a different hold.", status: 409 };
        }
        return { booking: previous, replayed: true };
      }

      const hold = db.prepare("SELECT * FROM holds WHERE id = ? AND user_id = ?")
        .get(req.params.holdId, req.user.id);
      if (!hold) return { error: "Hold not found.", status: 404 };

      if (hold.status === "confirmed") {
        const booking = db.prepare("SELECT * FROM bookings WHERE hold_id = ?").get(hold.id);
        if (booking && booking.status === "confirmed") {
          db.prepare(`
            INSERT INTO idempotency_keys (user_id, key, hold_id, booking_id, created_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(req.user.id, key, hold.id, booking.id, Date.now());
          return { booking, replayed: false };
        }
      }
      if (hold.status !== "active" || hold.expires_at <= Date.now()) {
        return { error: "This hold is no longer active.", status: 409 };
      }

      const booking = {
        id: crypto.randomUUID(),
        hold_id: hold.id,
        event_id: hold.event_id,
        user_id: hold.user_id,
        seat_count: hold.seat_count,
        status: "confirmed",
        created_at: Date.now(),
      };
      db.prepare(`
        INSERT INTO bookings (id, hold_id, event_id, user_id, seat_count, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'confirmed', ?)
      `).run(booking.id, hold.id, hold.event_id, hold.user_id, hold.seat_count, booking.created_at);
      db.prepare("UPDATE holds SET status = 'confirmed' WHERE id = ? AND status = 'active'").run(hold.id);
      db.prepare(`
        INSERT INTO idempotency_keys (user_id, key, hold_id, booking_id, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(req.user.id, key, hold.id, booking.id, Date.now());
      return { booking, replayed: false };
    }).immediate();

    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ booking: result.booking, replayed: result.replayed });
  });

  app.delete("/api/holds/:holdId", requireAuth, (req, res) => {
    const result = db.transaction(() => {
      expireHolds(Date.now());
      const hold = db.prepare("SELECT * FROM holds WHERE id = ? AND user_id = ?")
        .get(req.params.holdId, req.user.id);
      if (!hold) return { error: "Hold not found.", status: 404 };
      if (hold.status !== "active") return { error: "This hold is no longer active.", status: 409 };

      const cancelled = db.prepare("UPDATE holds SET status = 'cancelled' WHERE id = ? AND status = 'active'")
        .run(hold.id);
      if (cancelled.changes === 1) statements.addAvailable.run(hold.seat_count, hold.event_id);
      return {};
    }).immediate();

    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(204).end();
  });

  app.delete("/api/bookings/:bookingId", requireAuth, (req, res) => {
    const result = db.transaction(() => {
      expireHolds(Date.now());
      const booking = db.prepare("SELECT * FROM bookings WHERE id = ? AND user_id = ?")
        .get(req.params.bookingId, req.user.id);
      if (!booking) return { error: "Booking not found.", status: 404 };
      if (booking.status !== "confirmed") return { error: "This booking is already cancelled.", status: 409 };

      const cancelled = db.prepare(`
        UPDATE bookings SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'confirmed'
      `).run(booking.id, req.user.id);
      if (cancelled.changes === 1) statements.addAvailable.run(booking.seat_count, booking.event_id);
      return {};
    }).immediate();

    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(204).end();
  });

  app.get("/api/me/reservations", requireAuth, (req, res) => {
    expireHolds.immediate(Date.now());
    const holds = db.prepare(`
      SELECT h.id, h.event_id, e.name AS event_name, h.seat_count, h.status, h.expires_at, h.created_at
      FROM holds h JOIN events e ON e.id = h.event_id
      WHERE h.user_id = ? AND h.status != 'confirmed' ORDER BY h.created_at DESC
    `).all(req.user.id);
    const bookings = db.prepare(`
      SELECT b.id, b.event_id, e.name AS event_name, b.seat_count, b.status, b.created_at
      FROM bookings b JOIN events e ON e.id = b.event_id
      WHERE b.user_id = ? ORDER BY b.created_at DESC
    `).all(req.user.id);
    res.json({ holds, bookings });
  });

  app.use(express.static(path.join(__dirname, "public")));
  app.use((error, _req, res, _next) => {
    if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
      return res.status(400).json({ error: "Request body must be valid JSON." });
    }
    console.error(error);
    res.status(500).json({ error: "An unexpected server error occurred." });
  });

  return app;
}

if (require.main === module) {
  const databasePath = process.env.DB_PATH || path.join(__dirname, "data", "bookings.sqlite");
  const db = createDatabase(databasePath);
  const app = createApp({ db });
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, "0.0.0.0", () => {
    console.log(`Seatwise is running at http://localhost:${port}`);
  });
}

module.exports = { createApp };
