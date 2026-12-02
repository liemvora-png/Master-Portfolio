// Public waitlist join: posts an email to Clerk's waitlist entries API.
// Clerk dedupes on email, so joining twice is safe and returns the entry.
import { jsonResponse } from "../_shared/content.js";

const CLERK_API = "https://api.clerk.com/v1/waitlist_entries";
const EMAIL_MAX = 254;
// Deliberately loose: real rejection is Clerk's job, this only stops junk.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function onRequestPost({ request, env }) {
  if (typeof env.CLERK_SECRET_KEY !== "string" || !env.CLERK_SECRET_KEY.trim()) {
    return jsonResponse({ error: "The waitlist is not available right now." }, 503);
  }

  let email = "";
  try {
    const body = await request.json();
    email = typeof body?.email === "string" ? body.email.trim() : "";
  } catch {
    return jsonResponse({ error: "Send a JSON body with an email field." }, 400);
  }

  if (!email || email.length > EMAIL_MAX || !EMAIL_SHAPE.test(email)) {
    return jsonResponse({ error: "Enter a valid email address." }, 400);
  }

  try {
    const response = await fetch(CLERK_API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.CLERK_SECRET_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ email_address: email, notify: false })
    });

    if (response.status === 422) {
      // Clerk rejects with 422 when the address already belongs to a user or
      // the instance refuses new waitlist entries. Answer with the same shape
      // as a fresh join so the endpoint cannot be used to test whether an
      // address is already a Clerk user.
      await response.json().catch(() => null);
      return jsonResponse({ ok: true });
    }
    if (!response.ok) {
      console.error(`Clerk waitlist create failed with ${response.status}.`);
      return jsonResponse({ error: "The waitlist is unavailable right now. Try again later." }, 502);
    }

    const body = await response.json().catch(() => null);
    const status = body?.waitlist_entry?.status || body?.status || "pending";
    return jsonResponse({ ok: true, status });
  } catch (error) {
    console.error("Clerk waitlist create failed:", error);
    return jsonResponse({ error: "The waitlist is unavailable right now. Try again later." }, 502);
  }
}
