import assert from "node:assert/strict";
import test from "node:test";
import { createWorker } from "../src/worker-handler.js";
import { asSearchQuery } from "../functions/_shared/web-proxy.js";
import { clearWaitlistCache } from "../functions/_shared/clerk-waitlist.js";

const GATE = "<html><body>GATE __WEB_ACCESS_MESSAGE__</body></html>";
const MEMBER = "<html><body>MEMBER ROOM</body></html>";
const BROWSE = "<html><body data-page=\"browse\" data-proxy-base=\"/browse/proxy\">BROWSE ROOM</body></html>";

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
  '<meta http-equiv="refresh" content="0; url=https://elsewhere.test/x">',
  "<title>T</title></head>",
  '<body><a href="/docs/other">other</a><img src="/x.png"></body></html>'
].join("");

const UPSTREAM_BING = [
  '<!doctype html><html><head><title>Q - Bing</title></head><body><ul>',
  '<li class="b_algo"><h2><a target="_blank" href="https://www.bing.com/ck/a?!&amp;&amp;p=deadbeef&amp;ptn=3&amp;u=a1aHR0cHM6Ly90YXJnZXQudGVzdC9wYWdl&amp;ntb=1">Target page</a></h2></li>',
  '<li class="b_algo"><h2><a target="_blank" href="https://www.bing.com/ck/a?!&&p=cafebabe&u=a1Z2FyYmFnZQ&ntb=1">Garbage link</a></h2></li>',
  '</ul></body></html>'
].join("");

const upstreamCalls = [];

globalThis.fetch = async (url) => {
  if (url === JWKS_URL) {
    return new Response(JSON.stringify({ keys: [publicKey] }), { status: 200 });
  }
  upstreamCalls.push(url);
  if (url === "https://any.test/docs/page") {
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
  if (url === "https://any.test/redirect") {
    return new Response(null, { status: 301, headers: { Location: "/docs/page" } });
  }
  if (url === "https://any.test/evil-hop") {
    return new Response(null, { status: 301, headers: { Location: "https://tracker.ads.example.net/x" } });
  }
  if (url === "https://any.test/refreshy") {
    return new Response('<!doctype html><html><head></head><body>ok</body></html>', {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Refresh": "0; url=https://tracker.ads.example.net/phish",
        "Strict-Transport-Security": "max-age=63072000"
      }
    });
  }
  if (url === "https://any.test/plain.txt") {
    return new Response("plain text", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", "X-Frame-Options": "DENY" }
    });
  }
  if (url === "https://www.bing.com/search?q=ck") {
    return new Response(UPSTREAM_BING, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" }
    });
  }
  if (url.startsWith("https://www.bing.com/search?q=")) {
    return new Response(UPSTREAM_HTML, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" }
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
  WEB_PROXY_BLOCKLIST: "ads.example.net, example.net",
  ASSETS: { fetch: async () => new Response("asset", { status: 200 }) }
};

const worker = createWorker({ web: MEMBER, webGate: GATE, browse: BROWSE });

async function proxyRequest(query, env = ENV) {
  return worker.fetch(
    new Request(`https://example.com/web/proxy${query}`, { headers: { Cookie: await adminCookie() } }),
    env,
    {}
  );
}

function resetCalls() {
  upstreamCalls.length = 0;
  clearWaitlistCache();
}

test("scheme-less and scheme-relative addresses are completed and proxied", async () => {
  resetCalls();
  const bare = await proxyRequest("?url=any.test/docs/page");
  assert.equal(bare.status, 200);
  assert.match(await bare.text(), /<base href="https:\/\/any\.test\/docs\/page">/);

  resetCalls();
  const schemeRelative = await proxyRequest("?url=//any.test/docs/page");
  assert.equal(schemeRelative.status, 200);

  resetCalls();
  // A single word can never be a public host: it reads as a search, not an error.
  const singleLabel = await proxyRequest("?url=google");
  assert.equal(singleLabel.status, 200);
  assert.deepEqual(upstreamCalls, ["https://www.bing.com/search?q=google"]);
  assert.match(await singleLabel.text(), /<base href="https:\/\/www\.bing\.com\/search\?q=google">/);
});

test("words instead of an address become a web search", async () => {
  resetCalls();
  for (const input of ["cat%20pictures", "best%20coffee%20in%20tokyo"]) {
    const response = await proxyRequest(`?url=${input}`);
    assert.equal(response.status, 200, input);
  }
  assert.deepEqual(upstreamCalls, [
    "https://www.bing.com/search?q=cat%20pictures",
    "https://www.bing.com/search?q=best%20coffee%20in%20tokyo"
  ]);
});

test("address-shaped input is never mistaken for a search", () => {
  for (const address of ["https://x.test/a", "//x.test", "x.test/path", "127.0.0.1", "localhost:8080"]) {
    assert.equal(asSearchQuery(address), null, address);
  }
  for (const words of ["google", "cat facts", "openai gpt"]) {
    assert.equal(asSearchQuery(words), words);
  }
});

test("Bing result links are unwrapped so clicks stay in the proxy", async () => {
  resetCalls();
  const response = await proxyRequest("?url=ck");
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /href="https:\/\/target\.test\/page"/);
  // A u= value that does not decode to https stays untouched.
  assert.match(body, /href="https:\/\/www\.bing\.com\/ck\/a\?!&&p=cafebabe&u=a1Z2FyYmFnZQ&ntb=1"/);
});

test("signed-out visitors get the gate inside the proxy route, not the target", async () => {
  resetCalls();
  const response = await worker.fetch(
    new Request("https://example.com/web/proxy?url=https://any.test/docs/page", {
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
  const response = await worker.fetch(
    new Request("https://example.com/web/proxy?url=https://any.test/docs/page", {
      method: "POST",
      headers: { Cookie: await adminCookie() }
    }),
    ENV,
    {}
  );
  assert.equal(response.status, 405);
});

test("a missing address gets a notice, not a fetch", async () => {
  resetCalls();
  const response = await proxyRequest("");
  assert.equal(response.status, 400);
  assert.match(await response.text(), /cannot be read here/);
  assert.equal(upstreamCalls.length, 0);
});

test("blocklisted hosts and their subdomains are refused before any fetch", async () => {
  resetCalls();
  const direct = await proxyRequest("?url=https://example.net/x");
  assert.equal(direct.status, 403);
  assert.match(await direct.text(), /blocked here/);
  const sub = await proxyRequest("?url=https://tracker.ads.example.net/x");
  assert.equal(sub.status, 403);
  assert.equal(upstreamCalls.length, 0);
});

test("http targets are refused", async () => {
  resetCalls();
  const response = await proxyRequest("?url=http://any.test/docs/page");
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Only https/);
  assert.equal(upstreamCalls.length, 0);
});

test("IP-literal and local targets are refused even with an empty blocklist", async () => {
  resetCalls();
  const open = { ...ENV, WEB_PROXY_BLOCKLIST: "" };
  for (const target of ["https://127.0.0.1/docs", "https://localhost/admin", "https://db.internal/x", "https://printer.local/x"]) {
    const response = await proxyRequest(`?url=${target}`, open);
    assert.equal(response.status, 400, target);
  }
  assert.equal(upstreamCalls.length, 0);
});

test("unblocked pages come back framable: blockers gone, base injected, refresh stripped", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://any.test/docs/page");
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Frame-Options"), null);
  // Upstream CSP is gone but the response carries its own sandbox CSP.
  assert.match(response.headers.get("Content-Security-Policy"), /^sandbox allow-scripts allow-forms allow-modals$/);
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(response.headers.get("X-Robots-Tag"), /noindex/);
  assert.match(body, /<base href="https:\/\/any\.test\/docs\/page">/);
  // The snippet carries the absolute proxy URL: the document runs in a
  // sandboxed opaque origin (location.origin === "null") and the injected
  // base would hijack any relative path.
  assert.match(body, /var p="https:\/\/example\.com\/web\/proxy\?url="/);
  assert.doesNotMatch(body, /http-equiv="refresh"/i);
  assert.doesNotMatch(body, /elsewhere\.test/);
});

test("same-site redirects are followed; hops onto blocked hosts are refused", async () => {
  resetCalls();
  const ok = await proxyRequest("?url=https://any.test/redirect");
  const body = await ok.text();
  assert.equal(ok.status, 200);
  assert.match(body, /<base href="https:\/\/any\.test\/docs\/page">/);

  resetCalls();
  const hop = await proxyRequest("?url=https://any.test/evil-hop");
  assert.equal(hop.status, 403);
  assert.match(await hop.text(), /blocked here/);
  assert.deepEqual(upstreamCalls, ["https://any.test/evil-hop"]);
});

test("non-HTML bodies pass through with framing blockers still stripped", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://any.test/plain.txt");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "plain text");
  assert.equal(response.headers.get("X-Frame-Options"), null);
  assert.equal(response.headers.get("Content-Type"), "text/plain; charset=utf-8");
});

test("an empty blocklist leaves everything else readable", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://any.test/docs/page", { ...ENV, WEB_PROXY_BLOCKLIST: "" });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /<base href=/);
});

test("upstream Refresh headers and host headers never reach the frame", async () => {
  resetCalls();
  const response = await proxyRequest("?url=https://any.test/refreshy");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Refresh"), null);
  assert.equal(response.headers.get("Strict-Transport-Security"), null);
  assert.doesNotMatch(await response.text(), /tracker\.ads\.example\.net/);
});

test("the /browse page and /browse/proxy are public, no sign-in needed", async () => {
  resetCalls();
  const page = await worker.fetch(new Request("https://example.com/browse"), ENV, {});
  assert.equal(page.status, 200);
  assert.match(await page.text(), /BROWSE ROOM/);

  resetCalls();
  const proxied = await worker.fetch(
    new Request("https://example.com/browse/proxy?url=https://any.test/docs/page"),
    ENV,
    {}
  );
  assert.equal(proxied.status, 200);
  const body = await proxied.text();
  assert.doesNotMatch(body, /GATE/);
  assert.match(body, /<base href="https:\/\/any\.test\/docs\/page">/);
  // The public page's snippet must route clicks through the public proxy,
  // not the gated member one.
  assert.match(body, /var p="https:\/\/example\.com\/browse\/proxy\?url="/);
});

test("the public proxy still refuses blocklisted hosts and answers GET only", async () => {
  resetCalls();
  const blocked = await worker.fetch(
    new Request("https://example.com/browse/proxy?url=https://example.net/x"),
    ENV,
    {}
  );
  assert.equal(blocked.status, 403);
  assert.match(await blocked.text(), /blocked here/);
  assert.equal(upstreamCalls.length, 0);

  const post = await worker.fetch(
    new Request("https://example.com/browse/proxy?url=https://any.test/docs/page", { method: "POST" }),
    ENV,
    {}
  );
  assert.equal(post.status, 405);
});
