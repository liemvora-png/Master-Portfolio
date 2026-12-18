const bookingForm = document.querySelector("#booking-form");
const bookingStatus = document.querySelector("#booking-status");
const dateSelect = bookingForm.elements.date;
const timeSelect = bookingForm.elements.time;
const resumeLine = document.querySelector("#booking-resume");
const photographyForm = document.querySelector("#photography-form");
const photographyStatus = document.querySelector("#photography-status");
const priceLabels = { piano: "Piano", viola: "Viola", photography: "Photography" };
let availableByDate = new Map();

function setStatus(target, message, state = "") {
  target.textContent = message;
  target.dataset.state = state;
}

// Server errors land in a live region only; wire them to the controls so
// assistive tech announces which fields the message applies to.
function markFormError(form, status) {
  for (const el of form.elements) {
    if (!el.name) continue;
    el.setAttribute("aria-invalid", "true");
    el.setAttribute("aria-describedby", status.id);
  }
}

function clearFormError(form) {
  for (const el of form.elements) {
    if (el.getAttribute("aria-invalid") === "true") el.removeAttribute("aria-invalid");
    el.removeAttribute("aria-describedby");
  }
}

function localDate() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC"
  }).format(new Date(`${value}T00:00:00Z`));
}

function hydratePrices(services) {
  for (const element of document.querySelectorAll("[data-service-price]")) {
    const id = element.dataset.servicePrice;
    const service = services.find((item) => item.id === id);
    const price = service && typeof service.price === "string" ? service.price.trim() : "";
    if (price) {
      const label = priceLabels[id] || id;
      element.textContent = `${label}: ${price}`;
      element.hidden = false;
    } else {
      element.hidden = true;
    }
  }
}

function showPricesUnavailable() {
  for (const element of document.querySelectorAll("[data-service-price]")) {
    element.hidden = true;
  }
}

function populateTimes() {
  const date = dateSelect.value;
  if (!date) {
    timeSelect.replaceChildren(new Option("Choose a date first", ""));
    timeSelect.disabled = true;
    return;
  }
  const slots = availableByDate.get(date) || [];
  timeSelect.replaceChildren(new Option(
    slots.length ? "Choose an available time" : "No times available",
    ""
  ));
  for (const slot of slots) timeSelect.add(new Option(slot.time, slot.time));
  timeSelect.disabled = slots.length === 0;
}

async function loadOpenDates() {
  const submit = bookingForm.querySelector('[type="submit"]');
  dateSelect.disabled = true;
  timeSelect.disabled = true;
  resumeLine.hidden = true;
  dateSelect.replaceChildren(new Option("Checking available dates…", ""));
  timeSelect.replaceChildren(new Option("Choose a date first", ""));
  try {
    const response = await fetch(`/api/availability?from=${encodeURIComponent(localDate())}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load available dates.");
    const dates = Array.isArray(result.dates) ? result.dates : [];
    availableByDate = new Map(dates.map((entry) => [entry.date, entry.slots || []]));
    if (dates.length === 0) {
      dateSelect.replaceChildren(new Option("No open dates", ""));
      submit.disabled = true;
      resumeLine.textContent = "No lesson times are open right now. Lessons resume once new times are posted.";
      resumeLine.hidden = false;
      return;
    }
    submit.disabled = false;
    dateSelect.replaceChildren(new Option("Choose a date", ""));
    for (const entry of dates) dateSelect.add(new Option(formatDate(entry.date), entry.date));
    dateSelect.disabled = false;
  } catch (error) {
    dateSelect.replaceChildren(new Option("Availability unavailable", ""));
    submit.disabled = true;
    setStatus(bookingStatus, error.message, "error");
    markFormError(bookingForm, bookingStatus);
  }
}

async function submitBooking(event) {
  event.preventDefault();
  const submit = bookingForm.querySelector('[type="submit"]');
  const originalText = submit.textContent;
  submit.textContent = "Sending…";
  submit.disabled = true;
  submit.setAttribute("aria-busy", "true");
  setStatus(bookingStatus, "Sending your request…");
  let succeeded = false;
  try {
    const fields = new FormData(bookingForm);
    const response = await fetch("/api/bookings", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        name: fields.get("name"),
        email: fields.get("email"),
        service: fields.get("service") || "piano",
        date: fields.get("date"),
        time: fields.get("time"),
        note: fields.get("note")
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not send your request.");
    setStatus(bookingStatus, result.message || "Your request is saved as pending. We’ll contact you to confirm.", "success");
    bookingForm.reset();
    clearFormError(bookingForm);
    succeeded = true;
    await loadOpenDates();
  } catch (error) {
    setStatus(bookingStatus, error.message, "error");
    markFormError(bookingForm, bookingStatus);
  } finally {
    submit.textContent = originalText;
    submit.removeAttribute("aria-busy");
    if (!succeeded) submit.disabled = false;
  }
}

async function submitPhotographyEnquiry(event) {
  event.preventDefault();
  const submit = photographyForm.querySelector('[type="submit"]');
  const originalText = submit.textContent;
  submit.textContent = "Sending…";
  submit.disabled = true;
  submit.setAttribute("aria-busy", "true");
  setStatus(photographyStatus, "Sending your enquiry…");
  try {
    const fields = new FormData(photographyForm);
    const response = await fetch("/api/photography-enquiry", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        name: fields.get("name"),
        email: fields.get("email"),
        session: fields.get("session"),
        timing: fields.get("timing"),
        message: fields.get("message")
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not send your enquiry.");
    setStatus(photographyStatus, result.message || "Your enquiry has been sent. We’ll be in touch soon.", "success");
    photographyForm.reset();
    clearFormError(photographyForm);
  } catch (error) {
    setStatus(photographyStatus, error.message, "error");
    markFormError(photographyForm, photographyStatus);
  } finally {
    submit.textContent = originalText;
    submit.removeAttribute("aria-busy");
    submit.disabled = false;
  }
}

dateSelect.addEventListener("change", populateTimes);
bookingForm.addEventListener("submit", submitBooking);
bookingForm.addEventListener("input", () => clearFormError(bookingForm));
if (photographyForm) {
  photographyForm.addEventListener("submit", submitPhotographyEnquiry);
  photographyForm.addEventListener("input", () => clearFormError(photographyForm));
}

loadOpenDates();

fetch("/api/services", { headers: { Accept: "application/json" } })
  .then(async (response) => {
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load services.");
    hydratePrices(Array.isArray(result.services) ? result.services : []);
  })
  .catch(() => {
    showPricesUnavailable();
  });
