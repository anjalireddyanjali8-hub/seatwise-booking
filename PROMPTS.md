# AI build notes

These are notes from building the project in this workspace, not a claim that a GitHub history or deployment already exists. Add the real commit URL after each corresponding commit when you push the work.

## 2026-11-30 — Plan the booking state model

- **Asked:** Build an event booking app and focus on the no-oversell, expiry, idempotency, ownership, and reconciliation guarantees.
- **Produced:** A seat counter on each event plus separate hold and booking records.
- **What needed care:** A counter alone can drift away from the booking ledger. The browse API now derives live availability from active holds and confirmed bookings, while the seat counter is updated in the same SQLite transaction and tested against that derived total.
- **What I changed:** Added SQLite schema, transactional inventory code, and a concurrency test.
- **Commit:** Pending first real commit.

## 2026-11-30 — Make the last-seat race a database decision

- **Asked:** Ensure many simultaneous requests cannot claim more seats than exist.
- **Produced:** A reservation flow that could have been implemented as a read-then-write check.
- **What was wrong:** A read-then-write availability check is unsafe; two requests could both observe the last seat.
- **What I changed:** The hold flow reserves with `UPDATE events SET available = available - ? WHERE id = ? AND available >= ?` inside a `BEGIN IMMEDIATE` transaction and checks the affected-row count. A test races 30 requests for seven seats.
- **Commit:** Pending first real commit.

## 2026-11-30 — Make confirmation safe to retry

- **Asked:** Confirm a hold with an idempotency key so network retries cannot create another booking.
- **Produced:** A unique idempotency mapping and a unique booking-per-hold constraint.
- **What needed care:** Looking up the key outside the transaction would leave a race between retries. Also, a key must not silently point to a different hold.
- **What I changed:** Lookup, booking creation, and key persistence all happen in one immediate transaction; keys reused for a different hold get HTTP 409. The browser retains the key through a failed network response.
- **Commit:** Pending first real commit.

## 2026-11-30 — Enforce ownership on the server

- **Asked:** Prevent one attendee from confirming or cancelling another attendee's reservation.
- **Produced:** Owner-scoped hold and booking queries.
- **What needed care:** Hiding another person's action in the interface would not be an authorization check.
- **What I changed:** Every hold/booking lookup and mutation scopes by the authenticated user ID; an unknown or foreign ID returns 404. Added an API test for confirming another user's hold.
- **Commit:** Pending first real commit.

## 2026-11-30 — Release expired seats and verify deployment storage

- **Asked:** Expire holds without a separate worker and make the app deploy with persistent data.
- **Produced:** Lazy expiration plus a Render blueprint.
- **What needed care:** Merely treating an old hold as expired in a response would not restore the inventory counter. Ephemeral hosting storage would also lose the database after restart.
- **What I changed:** Lazy expiry marks rows and restores seats in one immediate transaction before reads/mutations; tests verify seats become bookable again. Render config mounts a persistent disk for the SQLite file.
- **Commit:** Pending first real commit.

## 2026-11-30 — Polish the attendee experience

- **Asked:** Make the project look more professional and follow the supplied requirements closely.
- **Produced:** Refined the dashboard styles, clearer sold-out/low-seat labels, focus states, and a live countdown for active holds.
- **What needed care:** Showing only an expiry clock time does not make the remaining hold TTL obvious. A static timer could also suggest a seat is still held after the deadline.
- **What I changed:** The reservations page now counts down the remaining hold time and refreshes reservations and inventory when it reaches zero. I checked the phone layout for horizontal overflow and added server tests for concurrent confirmation and hold cancellation/release.
- **Commit:** Pending first real commit.
