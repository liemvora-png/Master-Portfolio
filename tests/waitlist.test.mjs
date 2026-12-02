import assert from "node:assert/strict";
import test from "node:test";
import { authorizeWaitlisted, clearWaitlistCache } from "../functions/_shared/clerk-waitlist.js";
import { onRequestPost as waitlistJoin } from "../functions/api/waitlist.js";

const ISSUER = "https://clerk.example.com";
const JWKS_URL = "https://clerk.example.com/.well-known/jwks.json";
const CLERK_API = "https://api.clerk.com/v1";
const JOIN_URL = `${CLERK_API}/waitlist_entries`;
const BASE_ENV = {
  CLERK_ISSUER: ISSUER,
  CLERK_JWKS_URL: JWKS_URL,
  CLERK_ADMIN_USER_ID: "user_admin",
  CLERK_SECRET_KEY: "sk_test"
};

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

const keyPair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"]
);
const publicKey = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
publicKey.kid = "test-key";

const users = {
  user_admin: { primary_email_address: { email_address: "admin@example.com" } },
  user_invited: { primary_email_address: { email_address: "alice@example.com" } },
  user_completed: { primary_email_address: { email_address: "erin@example.com" } },
  user_pending: { primary_email_address: { email_address: "carol@example.com" } },
  user_rejected: { primary_email_address: { email_address: "dave@example.com" } },
  user_nobody: { primary_email_address: { email_address: "mallory@example.com" } },
  user_noemail: { primary_email_address: null, email_addresses: [] }
};

const entries = {
  "alice@example.com": [{ id: "wl_1", email_address: "alice@example.com", status: "invited" }],
  "erin@example.com": [{ id: "wl_4", email_address: "erin@example.com", status: "completed" }],
  "carol@example.com": [{ id: "wl_2", email_address: "carol@example.com", status: "pending" }],
  "dave@example.com": [{ id: "wl_3", email_address: "dave@example.com", status: "rejected" }]
};

// Mutable per-test knobs for the fake Clerk API.
let failingUserIds = new Set();
let failingEmails = new Set();
let apiCalls = [];
let joinResponse = null;
let joinBodies = [];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

// One offline backend for both the JWKS verification and the fake Clerk
// Backend API, mirroring access.test.mjs's approach.
globalThis.fetch = async (url, options) => {
  if (url === JWKS_URL) return json({ keys: [publicKey] });

  apiCalls.push(url);
  if (!url.startsWith(CLERK_API)) throw new Error(`Unexpected fetch of ${url}`);

  if (url.startsWith(`${CLERK_API}/users/`)) {
    const id = decodeURIComponent(url.slice(`${CLERK_API}/users/`.length));
    if (failingUserIds.has(id)) return json({ error: "boom" }, 500);
    return users[id] ? json(users[id]) : json({}, 404);
  }

  if (url.startsWith(`${CLERK_API}/waitlist_entries?query=`)) {
    const email = new URL(url).searchParams.get("query");
    if (failingEmails.has(email)) return json({ error: "boom" }, 500);
    const data = entries[email.toLowerCase()] || [];
    return json({ data, total_count: data.length });
  }

  if (url === JOIN_URL && options?.method === "POST") {
    joinBodies.push(JSON.parse(options.body));
    return joinResponse;
  }

  throw new Error(`Unexpected ${options?.method || "GET"} of ${url}`);
};

async function signedToken(sub, overrides = {}) {
  const header = encode({ alg: "RS256", kid: publicKey.kid });
  const payload = encode({ iss: ISSUER, sub, exp: Math.floor(Date.now() / 1000) + 60, ...overrides });
  const signingInput = `${header}.${payload}`;
  const signed = Buffer.from(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(signingInput)
  )).toString("base64url");
  return `${signingInput}.${signed}`;
}

async function sessionRequest(sub, cookieName = "__session") {
  return new Request("https://example.com/web", {
    headers: { Cookie: `${cookieName}=${await signedToken(sub)}` }
  });
}

function resetApi() {
  failingUserIds = new Set();
  failingEmails = new Set();
  apiCalls = [];
  joinResponse = null;
  joinBodies = [];
  clearWaitlistCache();
}

test("waitlist gate requires the Clerk secret key", async () => {
  resetApi();
  const result = await authorizeWaitlisted(new Request("https://example.com/web"), { ...BASE_ENV, CLERK_SECRET_KEY: "" });
  assert.equal(result.status, 503);
  assert.equal(result.reason, "not_configured");
  assert.match(result.message, /wrangler secret put CLERK_SECRET_KEY/);
});

test("waitlist gate rejects visitors without a Clerk session", async () => {
  resetApi();
  const anonymous = await authorizeWaitlisted(new Request("https://example.com/web"), BASE_ENV);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.reason, "missing_token");

  const forged = new Request("https://example.com/web", { headers: { Cookie: "__session=not.a.token" } });
  assert.equal((await authorizeWaitlisted(forged, BASE_ENV)).reason, "malformed_token");
});

test("site admins pass the gate without a waitlist lookup", async () => {
  resetApi();
  const result = await authorizeWaitlisted(await sessionRequest("user_admin"), BASE_ENV);
  assert.equal(result.ok, true);
  assert.deepEqual(apiCalls, []);
});

test("invited and completed waitlist entries pass the gate", async () => {
  resetApi();
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_invited"), BASE_ENV)).ok, true);
  resetApi();
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_completed"), BASE_ENV)).ok, true);
});

test("pending entries are queued, not admitted", async () => {
  resetApi();
  const result = await authorizeWaitlisted(await sessionRequest("user_pending"), BASE_ENV);
  assert.equal(result.status, 403);
  assert.equal(result.reason, "waitlist_pending");
});

test("rejected and absent emails are denied", async () => {
  resetApi();
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_rejected"), BASE_ENV)).reason, "waitlist_rejected");
  resetApi();
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_nobody"), BASE_ENV)).reason, "not_on_waitlist");
});

test("accounts without an email are denied", async () => {
  resetApi();
  const result = await authorizeWaitlisted(await sessionRequest("user_noemail"), BASE_ENV);
  assert.equal(result.status, 403);
  assert.equal(result.reason, "no_email");
});

test("Clerk API failures fail closed and are not cached", async () => {
  resetApi();
  failingUserIds = new Set(["user_invited"]);
  const down = await authorizeWaitlisted(await sessionRequest("user_invited"), BASE_ENV);
  assert.equal(down.status, 502);
  assert.equal(down.reason, "waitlist_api_error");

  failingUserIds = new Set();
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_invited"), BASE_ENV)).ok, true);
});

test("decisions are cached per account", async () => {
  resetApi();
  const env = BASE_ENV;
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_completed"), env)).ok, true);
  const firstCallCount = apiCalls.length;
  assert.equal(firstCallCount, 2);
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_completed"), env)).ok, true);
  assert.equal(apiCalls.length, firstCallCount);
});

test("session cookies with satellite-domain underscore prefixes are accepted", async () => {
  resetApi();
  assert.equal((await authorizeWaitlisted(await sessionRequest("user_invited", "___session"), BASE_ENV)).ok, true);
  const otherCookie = new Request("https://example.com/web", { headers: { Cookie: "other=1" } });
  assert.equal((await authorizeWaitlisted(otherCookie, BASE_ENV)).reason, "missing_token");
});

test("join endpoint validates the email before calling Clerk", async () => {
  resetApi();
  for (const body of [{ email: "" }, { email: "no-at-sign" }, { email: "a@b" }, { email: 42 }, {}]) {
    const response = await waitlistJoin({ request: new Request("https://example.com/api/waitlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }), env: BASE_ENV });
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
  assert.deepEqual(apiCalls, []);

  const notConfigured = await waitlistJoin({ request: new Request("https://example.com/api/waitlist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "new@example.com" })
  }), env: { CLERK_SECRET_KEY: "" } });
  assert.equal(notConfigured.status, 503);
});

test("join endpoint creates a waitlist entry through Clerk", async () => {
  resetApi();
  joinResponse = json({ waitlist_entry: { id: "wl_9", email_address: "new@example.com", status: "pending" } });
  const response = await waitlistJoin({ request: new Request("https://example.com/api/waitlist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: " new@example.com " })
  }), env: BASE_ENV });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, status: "pending" });
  assert.deepEqual(apiCalls, [JOIN_URL]);
  // The endpoint must never ask Clerk to email the address on join: the
  // public endpoint would otherwise mail any address a caller names.
  assert.deepEqual(joinBodies, [{ email_address: "new@example.com", notify: false }]);
});

test("join endpoint gives one answer for rejoin and rejection, never an oracle", async () => {
  resetApi();
  joinResponse = json({ errors: [{ long_message: "The email address is already in use." }] }, 422);
  const rejected = await waitlistJoin({ request: new Request("https://example.com/api/waitlist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "taken@example.com" })
  }), env: BASE_ENV });
  assert.equal(rejected.status, 200);
  assert.deepEqual(await rejected.json(), { ok: true });

  resetApi();
  joinResponse = json({ error: "boom" }, 500);
  const down = await waitlistJoin({ request: new Request("https://example.com/api/waitlist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "new@example.com" })
  }), env: BASE_ENV });
  assert.equal(down.status, 502);
});
