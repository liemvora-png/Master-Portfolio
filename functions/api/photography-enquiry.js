import { jsonResponse } from "../_shared/content.js";

function emailText(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
  if (!env.BOOKING_EMAIL || !env.BOOKING_EMAIL_TO || !env.BOOKING_EMAIL_FROM) {
    return jsonResponse({ error: "Photography enquiries are temporarily unavailable." }, 503);
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return jsonResponse({ error: "Enter your enquiry details." }, 400);
  }

  const name = typeof input.name === "string" ? input.name.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const session = typeof input.session === "string" ? input.session.trim() : "";
  const timing = typeof input.timing === "string" ? input.timing.trim() : "";
  const message = typeof input.message === "string" ? input.message.trim() : "";
  const sessionTypes = ["Portrait", "Event", "Milestone", "Other"];

  if (!name || name.length > 120 || /[\r\n]/.test(name)) {
    return jsonResponse({ error: "Enter a name of 120 characters or fewer." }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || /[\r\n]/.test(email)) {
    return jsonResponse({ error: "Enter a valid email address." }, 400);
  }
  if (!sessionTypes.includes(session)) {
    return jsonResponse({ error: "Choose a session type." }, 400);
  }
  if (timing.length > 120 || /[\r\n]/.test(timing)) {
    return jsonResponse({ error: "Keep the timing to 120 characters or fewer." }, 400);
  }
  if (!message || message.length > 1000) {
    return jsonResponse({ error: "Tell me about the session in 1,000 characters or fewer." }, 400);
  }

  try {
    await env.BOOKING_EMAIL.send({
      to: env.BOOKING_EMAIL_TO,
      from: env.BOOKING_EMAIL_FROM,
      replyTo: email,
      subject: "New photography enquiry",
      text: [
        "New photography enquiry",
        "",
        `Session type: ${emailText(session)}`,
        `Name: ${emailText(name)}`,
        `Email: ${emailText(email)}`,
        `Timing: ${emailText(timing) || "(not specified)"}`,
        `Message: ${emailText(message)}`
      ].join("\n")
    });
    return jsonResponse({
      message: "Your enquiry has been sent. I’ll reply with availability and next steps."
    }, 201);
  } catch (error) {
    console.error("Failed to send photography enquiry email:", error);
    return jsonResponse({ error: "Could not send your enquiry. Please try again." }, 503);
  }
}
