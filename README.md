# Seatwise

Seatwise is a small event-booking app built around a real SQLite database. It includes accounts, organiser event creation, live inventory, short-lived holds, booking confirmation, cancellation, and a personal reservation list.

## Run locally

Requirements: Node.js 20 or newer.

```sh
npm install
npm test
npm start
```

Open [http://localhost:3000](http://localhost:3000). By default, the database is stored at `data/bookings.sqlite`; set `DB_PATH` to use another file. SQLite WAL mode and a 10-second busy timeout are enabled.

Create an account and choose **An event organiser** to create events. All signed-in users can browse events, place a hold for 1–10 seats, confirm it, or cancel their own reservations. Holds last two minutes, and the remaining time is shown live in the reservations page. The responsive interface includes clear availability states, accessible keyboard focus, and layouts for mobile screens.

## Correctness model

- **Atomic capacity reservation:** every hold runs in a SQLite `BEGIN IMMEDIATE` transaction. It first expires due holds, then reserves inventory with `UPDATE events SET available = available - ? WHERE id = ? AND available >= ?`. A hold is inserted in the same transaction. SQLite serializes writers, and the affected-row count is checked; an application-only availability check is never used to authorize a reservation.
- **Inventory release:** expiry is lazy and runs transactionally before inventory reads and every inventory mutation. Cancelling an active hold or confirmed booking restores its seats in the same transaction as the status change.
- **Reconciliation:** event availability in browse responses is calculated as `capacity - active holds - confirmed bookings`. The persistent `available` counter used by the conditional update is maintained alongside those state transitions and tested against that calculated total.
- **Idempotency:** confirmation requires an `Idempotency-Key`. `(user_id, key)` is a database primary key and each hold can have at most one booking (`UNIQUE(hold_id)`). Confirmation and the stored key-to-booking mapping are committed atomically. Repeating the same key and hold returns the stored booking; reusing the key for another hold is rejected.
- **Ownership:** hold and booking reads/updates always include the authenticated user ID. Unknown and another user's IDs both return 404.
- **Authentication:** passwords are derived with Node's scrypt; session cookies are HTTP-only, SameSite=Lax, and Secure in production. Only an organiser can create an event.

SQLite is appropriate for this small deployment and provides real on-disk persistence. It allows one writer at a time; the conditional update and immediate transactions keep the inventory correct across simultaneous requests and processes sharing the same database file. For a much larger multi-region service, use PostgreSQL with equivalent transactional constraints.

## Tests

`npm test` exercises simultaneous last-seat claims, availability reconciliation, confirm retries, ownership checks, and lazy hold expiry against temporary on-disk SQLite databases.

## Deploy to Render

The included `render.yaml` provisions a Node web service and mounts a persistent disk at `/var/data`, with `DB_PATH=/var/data/bookings.sqlite`. In Render, create a new Blueprint from this repository and deploy. Render persistent disks require a paid web-service plan; the free plan does not provide durable local disk storage. Verify the deployment at `/health`.

Do not run multiple services with separate disks and expect shared inventory; all app instances must use the same transactional database.

## Important limits

- The maximum event capacity is 50,000 seats; a single hold can reserve at most 10.
- Booking is a reservation, not payment processing.
- The app does not include email verification, password reset, or organiser event editing.
- An actual public deployment, repository URL, and challenge-site submission must be completed from the project owner's accounts.

## Deployment note

The demo runs on Render's free plan. SQLite data resets when the service restarts, redeploys or spins down.
