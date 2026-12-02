import assert from "node:assert/strict";
import test from "node:test";
import { createWorker } from "../src/worker-handler.js";
import { clearWaitlistCache } from "../functions/_shared/clerk-waitlist.js";

const GATE = "<html><body>GATE __WEB_ACCESS_MESSAGE__</body></html>";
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

const UPSTREAM_HTML = [
  '<!doctype html><html><head><meta charset="utf-8">',
  '<meta http-equiv="refresh" content="0; url=https://evil.test/x">',
  "<title>T</title></head>",
  '<body><a href="/wiki/Other">other</a><img src="/x.png"></body></html>'
].join("");

const upstreamCalls = [];

globalThis.fetch = async (url) => {
  if (url === JWKS_URL) {
    return new Response(JSON.stringify({ keys: [publicKey] }), { status: 200 });
  }
  upstreamCalls.push(url);
  if (url === "https://en.wikipedia.org/wiki/Test") {
    return new Response(UPSTREAM_HTML, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "frame-ancestors 'none'",
        "Set-Cookie": "sid=secret; Path=/",
        "Cache-Control": "public, max-age=3600"
      }
    });
  }
  if (url === "https://en.wikipedia.org/wiki/Redirected") {
    return new Response(null, { status: 301, headers: { Location: "/wiki/Test" } });
  }
  if (url === "https://en.wikipedia.org/wiki/Offlist") {
    return new Response(null, { status: 301, headers: { Location: "https://evil.test/x" } });
  }
  if (url === "https://en.wikipedia.org/plain.txt") {
    return new Response("plain text", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", "X-Frame-Options": "DENY" }
    });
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
  ASSETS: { fetch: async () => new Response("asset", { status: 200 }) }
};

const worker = createWorker({ web: MEMBER, webGate: GATE });

async function proxyRequest(query, options = {}) {
  const url = `https://example.com/web/proxy${query}`;
  const response = await worker.fetch(
    new Request(url, { headers: { Cookie: await adminCookie() }, ...options }),
    ENV,
    {}
  );
  return response;
}

function resetCalls() {
  upstreamCalls.length = 0;
  clearWaitlistCache();
}

test("signed-out visitors get the gate inside the proxy route, not the target", async () => {
  resetCalls();
  const response = await worker.fetch(
    new Request("https://example.com/web/proxy?url=https://en.wikipedia.org/wiki/Test", {
      headers: { Cookie: "nothing=1" }
    }),
    ENV,
    {}
  );
  const body = await response.text();
  assert.match(body, /GATE/);
  assert.equal(upstreamCalls.length, 0);
});

test("proxy only answers GET and HEAD", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://en.wikipedia.org/wiki/Test", { method: "POST" });
  assert.equal(response.status, 405);
});

test("a missing address gets a notice, not a fetch", async () => {
  resetCalls();
  const response = await proxyRequest("");
  assert.equal(response.status, 400);
  assert.match(await response.text(), /cannot be read here/);
  assert.equal(upstreamCalls.length, 0);
});

test("off-allowlist hosts are refused before any fetch", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://evil.test/x");
  assert.equal(response.status, 403);
  assert.match(await response.text(), /not on the members allowlist/);
  assert.equal(upstreamCalls.length, 0);
});

test("http targets are refused", async () => {
  resetCalls();
  const response = await proxyRequest("?url=http://en.wikipedia.org/wiki/Test");
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Only https/);
  assert.equal(upstreamCalls.length, 0);
});

test("IP-literal targets are refused", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://127.0.0.1/wiki");
  assert.equal(response.status, 400);
  assert.equal(upstreamCalls.length, 0);
});

test("allowlisted pages come back framable: blockers gone, base injected, refresh stripped", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://en.wikipedia.org/wiki/Test");
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Frame-Options"), null);
  assert.equal(response.headers.get("Content-Security-Policy"), null);
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(response.headers.get("X-Robots-Tag"), /noindex/);
  assert.match(body, /<base href="https:\/\/en\.wikipedia\.org\/wiki\/Test">/);
  // The snippet must build its proxy URL from location.origin: the injected
  // base tag would otherwise hijack a relative "/web/proxy" path upstream.
  assert.match(body, /location\.origin\+"\/web\/proxy\?url="/);
  // The meta refresh would otherwise fire the frame straight to evil.example.com.
  assert.doesNotMatch(body, /http-equiv="refresh"/i);
  assert.doesNotMatch(body, /evil\.test/);
});

test("same-site redirects are re-checked and followed inside the allowlist", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://en.wikipedia.org/wiki/Redirected");
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.match(body, /<base href="https:\/\/en\.wikipedia\.org\/wiki\/Test">/);
  assert.deepEqual(upstreamCalls, [
    "https://en.wikipedia.org/wiki/Redirected",
    "https://en.wikipedia.org/wiki/Test"
  ]);
});

test("redirects onto an off-allowlist host are refused at the hop", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://en.wikipedia.org/wiki/Offlist");
  assert.equal(response.status, 403);
  assert.match(await response.text(), /not on the members allowlist/);
  assert.deepEqual(upstreamCalls, ["https://en.wikipedia.org/wiki/Offlist"]);
});

test("non-HTML bodies pass through with framing blockers still stripped", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://en.wikipedia.org/plain.txt");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "plain text");
  assert.equal(response.headers.get("X-Frame-Options"), null);
  assert.equal(response.headers.get("Content-Type"), "text/plain; charset=utf-8");
});

test("an explicitly empty allowlist switches the viewer off", async () => {
  resetCalls();
  const response = await worker.fetch(
    new Request("https://example.com/web/proxy?url=https://en.wikipedia.org/wiki/Test", {
      headers: { Cookie: await adminCookie() }
    }),
    { ...ENV, WEB_PROXY_ALLOWLIST: "" },
    {}
  );
  assert.equal(response.status, 403);
  assert.equal(upstreamCalls.length, 0);
});
