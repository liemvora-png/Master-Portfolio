// Waitlist gate for /web. A visitor is admitted when their Clerk session
// belongs to an account whose Clerk waitlist entry is approved (status
// "invited" or "completed"). Site admins skip the waitlist check. The Clerk
// Backend API is called with CLERK_SECRET_KEY (wrangler secret, never a var).

import { adminUserIds } from "./clerk.js";
import { authorizeClerkSession } from "./clerk-session.js";

const CLERK_API = "https://api.clerk.com/v1";
const ALLOW_CACHE_MS = 60_000;
const DENY_CACHE_MS = 15_000;
const APPROVED_STATUSES = new Set(["invited", "completed"]);

// Per-isolate decisions: allow longer than deny so an approval in the Clerk
// dashboard takes effect quickly, and a fresh join cannot be cached deny
// forever. Clerk API failures are never cached.
const decisions = new Map();

function problem(status, reason, message) {
  return { ok: false, status, reason, message };
}

async function clerkGet(url, secretKey) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${secretKey}`, Accept: "application/json" }
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Clerk API responded with ${response.status}.`);
  return response.json();
}

async function primaryEmail(userId, secretKey) {
  const user = await clerkGet(`${CLERK_API}/users/${encodeURIComponent(userId)}`, secretKey);
  if (!user) return null;
  const direct = user.primary_email_address?.email_address;
  if (typeof direct === "string" && direct) return direct;
  const fallback = (user.email_addresses || []).find((entry) => entry && entry.email_address);
  return fallback ? fallback.email_address : null;
}

async function waitlistStatus(email, secretKey) {
  const body = await clerkGet(
    `${CLERK_API}/waitlist_entries?query=${encodeURIComponent(email)}`,
    secretKey
  );
  const entries = Array.isArray(body?.data) ? body.data : [];
  const entry = entries.find((item) => typeof item?.email_address === "string"
    && item.email_address.toLowerCase() === email.toLowerCase());
  return entry ? entry.status : null;
}

export async function authorizeWaitlisted(request, env) {
  if (typeof env.CLERK_SECRET_KEY !== "string" || !env.CLERK_SECRET_KEY.trim()) {
    return problem(503, "not_configured",
      "Waitlist access is not configured. Set the CLERK_SECRET_KEY secret with `wrangler secret put CLERK_SECRET_KEY`.");
  }

  const session = await authorizeClerkSession(request, env);
  if (!session.ok) return session;

  if (adminUserIds(env).includes(session.userId)) {
    return { ok: true, userId: session.userId, email: null };
  }

  const cacheKey = session.userId;
  const cached = decisions.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result.ok ? { ok: true, userId: session.userId, email: cached.result.email } : cached.result;
  }

  let result;
  try {
    const email = await primaryEmail(session.userId, env.CLERK_SECRET_KEY);
    if (!email) {
      result = problem(403, "no_email", "Your Clerk account has no email address, so the waitlist list cannot be checked.");
    } else {
      const status = await waitlistStatus(email, env.CLERK_SECRET_KEY);
      if (status === null) {
        result = problem(403, "not_on_waitlist", "This account is not on the waitlist. Join below and you will be emailed when access opens.");
      } else if (APPROVED_STATUSES.has(status)) {
        result = { ok: true, email, status };
      } else if (status === "pending") {
        result = problem(403, "waitlist_pending", "You are on the waitlist, still queued. Access opens once your entry is approved.");
      } else {
        result = problem(403, "waitlist_rejected", "This waitlist request was not accepted. Talk to the site owner if this looks wrong.");
      }
    }
  } catch (error) {
    console.error("Clerk waitlist lookup failed:", error);
    return problem(502, "waitlist_api_error", "The waitlist list is unreachable right now. Try again in a moment.");
  }

  const ttl = result.ok ? ALLOW_CACHE_MS : DENY_CACHE_MS;
  decisions.set(cacheKey, { result, expiresAt: Date.now() + ttl });
  if (result.ok) return { ok: true, userId: session.userId, email: result.email };
  return result;
}

export function clearWaitlistCache() {
  decisions.clear();
}
