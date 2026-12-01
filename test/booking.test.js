const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDatabase } = require("../db");
const { createApp } = require("../server");

async function setup(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "seatwise-test-"));
  const db = createDatabase(path.join(directory, "test.sqlite"));
  const app = createApp({ db, ...options });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  async function call(url, options = {}, cookie) {
    const response = await fetch(`${baseUrl}${url}`, {
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(options.headers || {}),
      },
    });
    const payload = response.status === 204 ? null : await response.json();
    return { response, payload, cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }

  async function signup(email, role = "attendee") {
    const { response, payload, cookie } = await call("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ name: "Test User", email, password: "a-secure-test-password", role }),
    });
    assert.equal(response.status, 201, JSON.stringify(payload));
    return { user: payload.user, cookie };
  }

  return { call, signup, db };
}

test("concurrent holds cannot oversell and availability reconciles", async (t) => {
  const { call, signup } = await setup(t);
  const { cookie } = await signup("organizer@example.test", "organizer");
  const created = await call("/api/events", {
    method: "POST",
    body: JSON.stringify({ name: "One seat only", capacity: 7 }),
  }, cookie);
  const eventId = created.payload.event.id;

  const attempts = await Promise.all(Array.from({ length: 30 }, () => call(
    `/api/events/${eventId}/holds`,
    { method: "POST", body: JSON.stringify({ seatCount: 1 }) },
    cookie,
  )));
  assert.equal(attempts.filter((attempt) => attempt.response.status === 201).length, 7);
  assert.equal(attempts.filter((attempt) => attempt.response.status === 409).length, 23);

  const events = await call("/api/events", {}, cookie);
  assert.equal(events.payload.events[0].available, 0);
  assert.equal(events.payload.events[0].active_holds, 7);
  assert.equal(events.payload.events[0].confirmed_bookings, 0);
});

test("confirmation is idempotent and hold ownership is enforced", async (t) => {
  const { call, signup } = await setup(t);
  const owner = await signup("owner@example.test", "organizer");
  const stranger = await signup("stranger@example.test");
  const created = await call("/api/events", {
    method: "POST",
    body: JSON.stringify({ name: "Small workshop", capacity: 2 }),
  }, owner.cookie);
  const held = await call(`/api/events/${created.payload.event.id}/holds`, {
    method: "POST",
    body: JSON.stringify({ seatCount: 1 }),
  }, owner.cookie);
  const holdId = held.payload.hold.id;

  const denied = await call(`/api/holds/${holdId}/confirm`, {
    method: "POST",
    headers: { "Idempotency-Key": "not-the-owner" },
  }, stranger.cookie);
  assert.equal(denied.response.status, 404);

  const confirm = () => call(`/api/holds/${holdId}/confirm`, {
    method: "POST",
    headers: { "Idempotency-Key": "confirm-one" },
  }, owner.cookie);
  const [first, retry] = await Promise.all([confirm(), confirm()]);
  assert.equal(first.response.status, 200);
  assert.equal(retry.response.status, 200);
  assert.equal(first.payload.booking.id, retry.payload.booking.id);
  assert.notEqual(first.payload.replayed, retry.payload.replayed);
  const laterRetry = await confirm();
  assert.equal(laterRetry.payload.booking.id, first.payload.booking.id);
  assert.equal(laterRetry.payload.replayed, true);

  const events = await call("/api/events", {}, owner.cookie);
  assert.equal(events.payload.events[0].available, 1);
  assert.equal(events.payload.events[0].active_holds, 0);
  assert.equal(events.payload.events[0].confirmed_bookings, 1);

  const foreignCancel = await call(`/api/bookings/${first.payload.booking.id}`, {
    method: "DELETE",
  }, stranger.cookie);
  assert.equal(foreignCancel.response.status, 404);
  const cancelled = await call(`/api/bookings/${first.payload.booking.id}`, {
    method: "DELETE",
  }, owner.cookie);
  assert.equal(cancelled.response.status, 204);
  const afterCancel = await call("/api/events", {}, owner.cookie);
  assert.equal(afterCancel.payload.events[0].available, 2);
  assert.equal(afterCancel.payload.events[0].confirmed_bookings, 0);

  const retryAfterCancel = await confirm();
  assert.equal(retryAfterCancel.response.status, 200);
  assert.equal(retryAfterCancel.payload.booking.id, first.payload.booking.id);
  assert.equal(retryAfterCancel.payload.booking.status, "cancelled");
  const newKeyAfterCancel = await call(`/api/holds/${holdId}/confirm`, {
    method: "POST",
    headers: { "Idempotency-Key": "second-confirm-attempt" },
  }, owner.cookie);
  assert.equal(newKeyAfterCancel.response.status, 409);
});

test("cancelling an active hold returns its seats to inventory", async (t) => {
  const { call, signup } = await setup(t);
  const organizer = await signup("hold-cancel-organizer@example.test", "organizer");
  const owner = await signup("hold-cancel-owner@example.test");
  const stranger = await signup("hold-cancel-stranger@example.test");
  const event = await call("/api/events", {
    method: "POST",
    body: JSON.stringify({ name: "One seat, two chances", capacity: 1 }),
  }, organizer.cookie);
  const hold = await call(`/api/events/${event.payload.event.id}/holds`, {
    method: "POST",
    body: JSON.stringify({ seatCount: 1 }),
  }, owner.cookie);

  const denied = await call(`/api/holds/${hold.payload.hold.id}`, { method: "DELETE" }, stranger.cookie);
  assert.equal(denied.response.status, 404);
  const cancelled = await call(`/api/holds/${hold.payload.hold.id}`, { method: "DELETE" }, owner.cookie);
  assert.equal(cancelled.response.status, 204);

  const nextHold = await call(`/api/events/${event.payload.event.id}/holds`, {
    method: "POST",
    body: JSON.stringify({ seatCount: 1 }),
  }, stranger.cookie);
  assert.equal(nextHold.response.status, 201);
  const events = await call("/api/events", {}, organizer.cookie);
  assert.equal(events.payload.events[0].available, 0);
  assert.equal(events.payload.events[0].active_holds, 1);
});

test("expired holds release seats on the next inventory read", async (t) => {
  const { call, signup } = await setup(t, { holdTtlMs: 30 });
  const { cookie } = await signup("expiry@example.test", "organizer");
  const created = await call("/api/events", {
    method: "POST",
    body: JSON.stringify({ name: "Short hold", capacity: 1 }),
  }, cookie);
  const held = await call(`/api/events/${created.payload.event.id}/holds`, {
    method: "POST",
    body: JSON.stringify({ seatCount: 1 }),
  }, cookie);
  assert.equal(held.response.status, 201);
  await new Promise((resolve) => setTimeout(resolve, 50));

  const events = await call("/api/events", {}, cookie);
  assert.equal(events.payload.events[0].available, 1);
  assert.equal(events.payload.events[0].active_holds, 0);

  const reservations = await call("/api/me/reservations", {}, cookie);
  assert.equal(reservations.payload.holds[0].status, "expired");
});

test("event creation and hold counts reject invalid limits", async (t) => {
  const { call, signup } = await setup(t);
  const organizer = await signup("limits-organizer@example.test", "organizer");
  const attendee = await signup("limits-attendee@example.test");

  const forbidden = await call("/api/events", {
    method: "POST",
    body: JSON.stringify({ name: "Not allowed", capacity: 1 }),
  }, attendee.cookie);
  assert.equal(forbidden.response.status, 403);

  const excessive = await call("/api/events", {
    method: "POST",
    body: JSON.stringify({ name: "Too many", capacity: 50001 }),
  }, organizer.cookie);
  assert.equal(excessive.response.status, 400);

  const event = await call("/api/events", {
    method: "POST",
    body: JSON.stringify({ name: "One seat", capacity: 1 }),
  }, organizer.cookie);
  for (const seatCount of [0, -1, 1.5, 11]) {
    const invalid = await call(`/api/events/${event.payload.event.id}/holds`, {
      method: "POST",
      body: JSON.stringify({ seatCount }),
    }, attendee.cookie);
    assert.equal(invalid.response.status, 400, `seatCount=${seatCount}`);
  }

  const overflow = await call(`/api/events/${event.payload.event.id}/holds`, {
    method: "POST",
    body: JSON.stringify({ seatCount: 2 }),
  }, attendee.cookie);
  assert.equal(overflow.response.status, 409);

  const nonObject = await call("/api/auth/login", {
    method: "POST",
    body: "null",
  });
  assert.equal(nonObject.response.status, 400);
});
