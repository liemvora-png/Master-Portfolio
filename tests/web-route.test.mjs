import assert from "node:assert/strict";
import test from "node:test";
import { createWorker } from "../src/worker-handler.js";
import { clearWaitlistCache } from "../functions/_shared/clerk-waitlist.js";

// The templates worker.js imports as .html text; here the same shapes are
// plain strings so the routing can be exercised in plain node.
const GATE = [
  "<html><body>GATE",
  '<script data-clerk-publishable-key="__CLERK_PUBLISHABLE_KEY_ATTR__"></script>',
  '<p id="web-access-status">__WEB_ACCESS_MESSAGE__</p></body></html>'
].join("");
const MEMBER = "<html><body>MEMBER ROOM</body></html>";

const ISSUER = "https://clerk.example.com";
const JWKS_URL = "https://clerk.example.com/.well-known/jwks.json";

const keyPair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"]
);
const publicKey = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
publicKey.kid = "test-key";

globalThis.fetch = async (url) => {
  if (url === JWKS_URL) {
    return new Response(JSON.stringify({ keys: [publicKey] }), { status: 200 });
  }
  throw new Error(`Unexpected fetch of ${url}`);
};

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function adminCookie() {
  const header = encode({ alg: "RS256", kid: publicKey.kid });
  const payload = encode({ iss: ISSUER, sub: "user_admin", exp: Math.floor(Date.now() / 1000) + 60 });
  const signingInput = `${header}.${payload}`;
  const signed = Buffer.from(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(signingInput)
  )).toString("base64url");
  return `__session=${signingInput}.${signed}`;
}

const ENV = {
  CLERK_ISSUER: ISSUER,
  CLERK_JWKS_URL: JWKS_URL,
  CLERK_ADMIN_USER_ID: "user_admin",
  CLERK_SECRET_KEY: "sk_test",
  CLERK_PUBLISHABLE_KEY: "pk_test_key",
  ASSETS: {
    fetch: async () => new Response("asset", { status: 200 })
  }
};

const worker = createWorker({ web: MEMBER, webGate: GATE });

function getWeb(headers) {
  return worker.fetch(new Request("https://example.com/web", { headers }), ENV, {});
}

test("signed-out visitors get the gate page, not the member page", async () => {
  clearWaitlistCache();
  const response = await getWeb(new Headers({ Cookie: "nothing=1" }));
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.match(body, /GATE/);
  assert.doesNotMatch(body, /MEMBER ROOM/);
  assert.match(body, /Sign in below with the Clerk account/);
  assert.match(body, /data-clerk-publishable-key="pk_test_key"/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("admins with a session cookie get the member page", async () => {
  clearWaitlistCache();
  const response = await getWeb(new Headers({ Cookie: await adminCookie() }));
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.equal(body, MEMBER);
});

test("gate messages are HTML-escaped", async () => {
  clearWaitlistCache();
  // A forged-but-Clerk-signed issuer claim is reflected in the issuer
  // mismatch message, so the gate must escape it, never echo live markup.
  const header = encode({ alg: "RS256", kid: publicKey.kid });
  const payload = encode({ iss: "<svg onload=alert(1)>", sub: "user_x", exp: Math.floor(Date.now() / 1000) + 60 });
  const signingInput = `${header}.${payload}`;
  const signed = Buffer.from(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(signingInput)
  )).toString("base64url");
  const response = await getWeb(new Headers({ Cookie: `__session=${signingInput}.${signed}` }));
  const body = await response.text();
  assert.match(body, /GATE/);
  assert.match(body, /&lt;svg onload=alert\(1\)&gt;/);
  assert.doesNotMatch(body, /<svg onload/);
});

test("non-GET methods on gated surfaces answer 405", async () => {
  const put = await worker.fetch(new Request("https://example.com/web", { method: "PUT" }), ENV, {});
  assert.equal(put.status, 405);
  const getJoin = await worker.fetch(new Request("https://example.com/api/waitlist"), ENV, {});
  assert.equal(getJoin.status, 405);
});
