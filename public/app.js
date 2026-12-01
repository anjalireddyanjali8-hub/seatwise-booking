const authView = document.getElementById("authView");
const appView = document.getElementById("appView");
const authForm = document.getElementById("authForm");
const toast = document.getElementById("toast");
let user = null;
let authMode = "login";
let toastTimer;
let reservationTimer;

async function request(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (response.status === 204) return null;
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Something went wrong.");
  return payload;
}

function notify(message, error = false) {
  toast.textContent = message;
  toast.classList.toggle("error", error);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3300);
}

function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  document.getElementById("loginTab").classList.toggle("active", !signup);
  document.getElementById("signupTab").classList.toggle("active", signup);
  document.getElementById("nameField").hidden = !signup;
  document.getElementById("roleField").hidden = !signup;
  document.getElementById("authOverline").textContent = signup ? "A PLACE FOR EVERYONE" : "WELCOME BACK";
  document.getElementById("authHeading").innerHTML = signup ? "Come on in.<br>There’s room." : "Your next<br>great moment.";
  document.getElementById("authIntro").textContent = signup
    ? "Create your account and find something worth showing up for."
    : "Sign in to find your people, and your place.";
  document.getElementById("authSubmit").innerHTML = signup ? "Create account <span>↗</span>" : "Sign in <span>↗</span>";
  document.getElementById("authPassword").autocomplete = signup ? "new-password" : "current-password";
  document.getElementById("authPassword").minLength = signup ? 10 : 1;
}

function showApp(nextUser) {
  user = nextUser;
  authView.hidden = true;
  appView.hidden = false;
  document.getElementById("userName").textContent = user.name;
  document.getElementById("userRole").textContent = user.role;
  document.getElementById("avatar").textContent = user.name.trim().charAt(0).toUpperCase();
  document.getElementById("organizerPanel").hidden = user.role !== "organizer";
  loadEvents();
}

function showAuth() {
  appView.hidden = true;
  authView.hidden = false;
}

function safeText(value) {
  return String(value)
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

async function loadEvents() {
  try {
    const { events } = await request("/api/events");
    const grid = document.getElementById("eventGrid");
    document.getElementById("eventTotal").textContent = events.filter((event) => event.available > 0).length;
    document.getElementById("emptyEvents").hidden = events.length !== 0;
    grid.innerHTML = events.map((event, index) => {
      const percent = event.capacity ? Math.max(0, Math.min(100, event.available / event.capacity * 100)) : 0;
      const available = event.available;
      const stamp = String(index + 1).padStart(2, "0");
      const symbol = ["✳", "⌁", "◌", "✦", "↗", "◒"][index % 6];
      const availabilityLabel = available === 0 ? "SOLD OUT" : available <= Math.max(2, event.capacity * 0.1) ? "FEW LEFT" : "OPEN";
      return `<article class="event-card">
        <div class="event-art art-${index % 6}"><span class="event-number">${stamp}</span><span class="event-symbol">${symbol}</span></div>
        <div class="event-body">
          <div class="event-meta"><span class="organiser">Hosted by ${safeText(event.organiser)}</span><span class="availability-tag ${available === 0 ? "sold-out" : availabilityLabel === "FEW LEFT" ? "few-left" : ""}">${availabilityLabel}</span></div>
          <h3 title="${safeText(event.name)}">${safeText(event.name)}</h3>
          <div class="availability"><span>${available} of ${event.capacity} seats left</span><strong>${available > 0 ? "Available" : "Sold out"}</strong></div>
          <div class="availability-track"><span style="width:${percent}%"></span></div>
          <div class="hold-controls">
            <input class="seat-count" aria-label="Number of seats" type="number" min="1" max="10" value="1" ${available < 1 ? "disabled" : ""}>
            <button class="button button-dark hold-button" data-event-id="${safeText(event.id)}" ${available < 1 ? "disabled" : ""}>Hold seats <span>↗</span></button>
          </div>
        </div>
      </article>`;
    }).join("");
    grid.querySelectorAll(".hold-button").forEach((button) => {
      button.addEventListener("click", () => placeHold(button));
    });
  } catch (error) {
    notify(error.message, true);
  }
}

async function placeHold(button) {
  const amount = Number(button.parentElement.querySelector(".seat-count").value);
  button.disabled = true;
  try {
    const { hold } = await request(`/api/events/${encodeURIComponent(button.dataset.eventId)}/holds`, {
      method: "POST",
      body: JSON.stringify({ seatCount: amount }),
    });
    notify(`Your ${hold.seat_count} seat${hold.seat_count === 1 ? " is" : "s are"} held for 2 minutes.`);
    await Promise.all([loadEvents(), loadReservations()]);
  } catch (error) {
    notify(error.message, true);
    button.disabled = false;
  }
}

async function loadReservations() {
  try {
    const { holds, bookings } = await request("/api/me/reservations");
    const reservations = [
      ...holds.map((hold) => ({ ...hold, kind: "hold" })),
      ...bookings.map((booking) => ({ ...booking, kind: "booking" })),
    ].sort((a, b) => b.created_at - a.created_at);
    const list = document.getElementById("reservationList");
    const activeCount = reservations.filter((item) => item.status === "active" || item.status === "confirmed").length;
    document.getElementById("reservationCount").textContent = activeCount;
    document.getElementById("emptyReservations").hidden = reservations.length !== 0;
    list.innerHTML = reservations.map((item) => {
      const isHold = item.kind === "hold";
      const isActive = item.status === "active";
      const canCancel = isActive || (item.kind === "booking" && item.status === "confirmed");
      return `<article class="reservation-card">
        <div class="reservation-main">
          <div class="reservation-art">${isHold ? "⌁" : "✳"}</div>
          <div class="reservation-copy"><h3>${safeText(item.event_name)}</h3><p>${item.seat_count} seat${item.seat_count === 1 ? "" : "s"} · ${isActive ? `<span class="hold-countdown" data-expires-at="${item.expires_at}"></span>` : isHold ? "Hold" : "Booking"}</p></div>
        </div>
        <div class="reservation-actions">
          <span class="status-pill ${item.status}">${safeText(item.status)}</span>
          ${isActive ? `<button class="small-button confirm-button" data-hold-id="${safeText(item.id)}">Confirm booking</button>` : ""}
          ${canCancel ? `<button class="small-button cancel-button" data-kind="${item.kind}" data-id="${safeText(item.id)}">Cancel</button>` : ""}
        </div>
      </article>`;
    }).join("");
    list.querySelectorAll(".confirm-button").forEach((button) => {
      button.addEventListener("click", () => confirmHold(button));
    });
    list.querySelectorAll(".cancel-button").forEach((button) => {
      button.addEventListener("click", () => cancelReservation(button));
    });
    clearInterval(reservationTimer);
    if (list.querySelector(".hold-countdown")) {
      reservationTimer = setInterval(updateHoldCountdowns, 1000);
      updateHoldCountdowns();
    }
  } catch (error) {
    notify(error.message, true);
  }
}

function updateHoldCountdowns() {
  const countdowns = document.querySelectorAll(".hold-countdown");
  let expired = false;
  for (const countdown of countdowns) {
    const remaining = Number(countdown.dataset.expiresAt) - Date.now();
    if (remaining <= 0) {
      countdown.textContent = "Hold expired";
      countdown.classList.add("expired");
      expired = true;
      continue;
    }
    const seconds = Math.ceil(remaining / 1000);
    const minutes = Math.floor(seconds / 60);
    const remainder = String(seconds % 60).padStart(2, "0");
    countdown.textContent = `Hold · expires in ${minutes}:${remainder}`;
    countdown.classList.toggle("urgent", remaining <= 30000);
  }
  if (expired) {
    clearInterval(reservationTimer);
    Promise.all([loadEvents(), loadReservations()]);
  }
}

async function confirmHold(button) {
  const holdId = button.dataset.holdId;
  const storageKey = `seatwise-idem-${holdId}`;
  let idempotencyKey = localStorage.getItem(storageKey);
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID();
    localStorage.setItem(storageKey, idempotencyKey);
  }
  button.disabled = true;
  try {
    const { booking, replayed } = await request(`/api/holds/${encodeURIComponent(holdId)}/confirm`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
    });
    localStorage.removeItem(storageKey);
    const seats = `${booking.seat_count} seat${booking.seat_count === 1 ? "" : "s"}`;
    notify(replayed ? "Your confirmed booking was retrieved." : `Booked — ${seats} ${booking.seat_count === 1 ? "is" : "are"} yours.`);
    await Promise.all([loadEvents(), loadReservations()]);
  } catch (error) {
    notify(error.message, true);
    button.disabled = false;
  }
}

async function cancelReservation(button) {
  button.disabled = true;
  try {
    const endpoint = button.dataset.kind === "hold" ? "holds" : "bookings";
    await request(`/api/${endpoint}/${encodeURIComponent(button.dataset.id)}`, { method: "DELETE" });
    notify(button.dataset.kind === "hold" ? "Hold cancelled. Those seats are back on the calendar." : "Booking cancelled. Those seats are available again.");
    await Promise.all([loadEvents(), loadReservations()]);
  } catch (error) {
    notify(error.message, true);
    button.disabled = false;
  }
}

function switchView(name) {
  const eventsSelected = name === "events";
  document.getElementById("eventsView").hidden = !eventsSelected;
  document.getElementById("reservationsView").hidden = eventsSelected;
  document.querySelectorAll(".nav-link").forEach((link) => link.classList.toggle("active", link.dataset.view === name));
  if (eventsSelected) loadEvents();
  else loadReservations();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.getElementById("loginTab").addEventListener("click", () => setAuthMode("login"));
document.getElementById("signupTab").addEventListener("click", () => setAuthMode("signup"));
authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(authForm);
  const payload = Object.fromEntries(form.entries());
  const endpoint = authMode === "signup" ? "/api/auth/signup" : "/api/auth/login";
  const button = document.getElementById("authSubmit");
  button.disabled = true;
  try {
    const response = await request(endpoint, { method: "POST", body: JSON.stringify(payload) });
    showApp(response.user);
  } catch (error) {
    notify(error.message, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("eventForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  try {
    await request("/api/events", {
      method: "POST",
      body: JSON.stringify({ name: form.get("name"), capacity: Number(form.get("capacity")) }),
    });
    formElement.reset();
    notify("Your event is live. Let the good times gather.");
    await loadEvents();
  } catch (error) {
    notify(error.message, true);
  }
});

document.querySelectorAll("[data-view]").forEach((button) => {
  button.addEventListener("click", () => switchView(button.dataset.view));
});

document.getElementById("logoutButton").addEventListener("click", async () => {
  try {
    await request("/api/auth/logout", { method: "POST" });
    user = null;
    showAuth();
    notify("You’re signed out. See you soon.");
  } catch (error) {
    notify(error.message, true);
  }
});

request("/api/me")
  .then(({ user: currentUser }) => showApp(currentUser))
  .catch((error) => {
    if (!error.message.toLowerCase().includes("sign in")) notify(error.message, true);
    showAuth();
  });
