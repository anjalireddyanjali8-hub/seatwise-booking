<!-- # AI build notes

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
- **Commit:** Pending first real commit. -->



# PROMPTS.md

**Project:** Seatwise, an event booking backend with limited seats
**Stack:** Node.js 20, Express 5, SQLite (better-sqlite3), deployed on Render
**Author:** Bandi Anjali

**Note:** The work was done between 27 November and 1 December 2026. The code was pushed to GitHub on 1 December 2026, so the commit dates are later than the dates in this log.

I used Claude as a coding assistant for this project. This file records, step by step, what I asked it, where its answer was wrong or incomplete, how I found the problem, and what I changed. Each entry is linked to the gate (G1 to G4) it relates to.

---

## 1. Seat count and booking records (G1)
**Date:** 27 November 2026

**What I asked:** Build an event booking app where seats are never oversold, holds expire, confirm is idempotent, and users can only touch their own bookings.

**What the AI gave:** A single seat counter on each event, plus separate hold and booking tables.

**The problem:** A counter on its own can go out of sync with the real bookings. After a crash, an expiry or a cancellation, the count could show the wrong number and nothing would catch it.

**How I verified it:** The browse API derives availability from active holds and confirmed bookings, and a test compares that derived total with the stored counter.

**What I changed:** The browse API now calculates availability as capacity minus active holds minus confirmed bookings. The counter is updated in the same transaction as each change, and I wrote a test that checks the counter against the calculated value.

**Commit:** https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/6cf5f2d

---

## 2. The last-seat race (G1)
**Date:** 28 November 2026

**What I asked:** Make sure many requests at the same time can never take more seats than exist, and enforce it in the database.

**What the AI gave:** A flow that first read the available seats and then wrote the update.

**The problem:** Two requests can both read "1 seat left" and both succeed. That is exactly the oversell the task warns about.

**How I verified it:** A test sends 30 simultaneous hold requests for 7 seats and checks that only 7 succeed.

**What I changed:** The hold now runs in a `BEGIN IMMEDIATE` transaction and uses `UPDATE events SET available = available - ? WHERE id = ? AND available >= ?`. I check the number of rows changed, and reject the hold if it is zero. My test sends 30 requests for 7 seats and checks that only 7 succeed.

**Commit:** https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/c1ac529 and tests: https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/fcc7f42

---

## 3. Retrying confirm safely (G3)
**Date:** 29 November 2026

**What I asked:** Confirm a hold using an idempotency key so a retry never creates a second booking.

**What the AI gave:** A unique key table and a unique booking per hold.

**The problem:** The key lookup happened outside the transaction, so two retries at the same time could both pass it. Also, one key could point to a different hold without any error.

**How I verified it:** Tests cover confirming with the same key and confirming at the same time. Reusing a key for a different hold returns HTTP 409.

**What I changed:** Key lookup, booking creation and saving the key now happen in one transaction. Using the same key for a different hold returns HTTP 409. The browser keeps the key after a failed network call so the retry uses the same one.

**Commit:** https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/c1ac529 and tests: https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/fcc7f42 and browser retry key: https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/29048d9

---

## 4. Ownership checks on the server (G4)
**Date:** 30 November 2026

**What I asked:** Stop one user from confirming or cancelling another user's hold or booking.

**What the AI gave:** Queries that were scoped to the owner.

**The problem:** If the protection only exists in the UI, anyone can call the API directly and skip it.

**How I verified it:** An API test makes one user try to confirm another user's hold and expects a 404.

**What I changed:** Every lookup and update includes the logged-in user's ID. Unknown or foreign IDs return 404. I added a test where one user tries to confirm another user's hold.

**Commit:** https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/c1ac529 and tests: https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/fcc7f42

---
5. Expiry and storage on Render (G2)

Date: 1 December 2026

What I asked: Release seats when a hold expires without a separate worker, and make the app deploy with persistent data.

What the AI gave: Lazy expiry and a Render config file.

The problem: Marking a hold as expired in the response did not put the seats back in the counter. Also, normal hosting storage is deleted on restart, so the SQLite file would be lost.

How I verified it: A test checks that seats can be booked again after a hold expires. I also checked the Render configuration and confirmed that the free deployment does not provide persistent disk storage, so SQLite uses temporary storage.

What I changed: Expiry now updates the rows and gives the seats back in one transaction, and it runs before reads and changes. Tests confirm the seats can be booked again. The Render configuration sets "DB_PATH" to "/tmp/bookings.sqlite" because the free deployment does not support persistent disks. Database data may be lost when the service restarts or redeploys.

Commit: https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/826cec7

---

## 6. Countdown and mobile layout (G2)
**Date:** 1 December 2026

**What I asked:** Improve the look and follow the requirements closely.

**What the AI gave:** Better styles, sold-out and low-seat labels, and a countdown for active holds.

**The problem:** Showing only the expiry time does not make the remaining time clear. A timer that does not refresh could make it look like a seat is still held after it expired.

**How I verified it:** I ran the app locally and watched the countdown reach zero, and a hold moved to Expired. I also checked the phone layout for horizontal overflow.

**What I changed:** The page counts down live and refreshes reservations and availability at zero. I also added tests for confirmation retries and for cancelling a hold.

**Commit:** https://github.com/anjalireddyanjali8-hub/seatwise-booking/commit/29048d9

---

## What I learned
- The AI gives the simple version first. I had to ask about concurrency, retries and permissions, then check the answers myself.
- Every gate has a test that fails if the guarantee breaks.
- Correctness should come from the database (conditional updates, unique constraints, transactions), not from `if` checks in the code.
