// Page viewer for /web (members) and /browse (public). Fetches any https
// page EXCEPT hosts on the owner's blocklist, and turns words instead of an
// address into a web search, returning pages so they render inside the
// iframe: headers that block framing are stripped, a <base> is injected so
// subresources resolve at the source site, and a small script routes link
// clicks back through the proxy. No cookies or auth headers travel in either
// direction — this is a reading proxy, not a browsing session. Script-heavy
// sites may render partially.

const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Framing blockers, upstream cookies, and hop-by-hop plumbing never reach the frame.
// Refresh: is the HTTP twin of the stripped meta-refresh — it would navigate the
// frame past validateTarget. Link/HSTS/report-to/nel describe the upstream host,
// not us, and must not attach to this origin.
const STRIPPED_RESPONSE_HEADERS = new Set([
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
  "set-cookie",
  "clear-site-data",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "content-encoding",
  "refresh",
  "link",
  "strict-transport-security",
  "report-to",
  "nel"
]);

// Nothing the browser could replay back to the source site.
const FORWARD_REQUEST_HEADERS = ["accept-language", "user-agent"];

function escapeAttr(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[ch]);
}

function normalizeHost(host) {
  return String(host || "").trim().toLowerCase().replace(/\.$/, "");
}

// The var is a comma-separated list of blocked domains. An entry blocks
// itself and any subdomain. Unset or empty means nothing extra is blocked.
export function proxyBlocklist(env) {
  if (typeof env.WEB_PROXY_BLOCKLIST !== "string") return [];
  return env.WEB_PROXY_BLOCKLIST.split(",")
    .map((entry) => normalizeHost(entry))
    .filter(Boolean);
}

function hostBlocked(host, blocklist) {
  return blocklist.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

// Members type addresses, not URIs: "wikipedia.org/wiki/Pong" gets the
// https scheme filled in; "//host/path" gets just the scheme. Everything
// still has to pass validateTarget afterwards.
export function normalizeTargetInput(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return `https:${value}`;
  return `https://${value}`;
}

// Words instead of an address search the whole web rather than getting an
// error: the result page is just another https URL and goes through the
// same validation and framing rules as any other page. A query is anything
// with spaces in it, or whose first segment has no dot — a dotless single
// word can never be a public host anyway, so it reads better as a search.
const SEARCH_BASE = "https://www.bing.com/search?q=";

export function asSearchQuery(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith("//")) return null;
  if (/\s/.test(value)) return value;
  const head = value.split(/[/?#]/)[0];
  if (!head.includes(".") && !head.includes(":")) return value;
  return null;
}

// Every URL that leaves the Worker — the request's target and each redirect
// hop — passes this gate: https, no credentials, no ports, no IP literals or
// internal hosts (never negotiable), then not on the blocklist.
function validateTarget(raw, blocklist) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, code: "bad_url" };
  }
  if (url.protocol !== "https:") return { ok: false, code: "https_only", url };
  if (url.username || url.password) return { ok: false, code: "userinfo", url };
  if (url.port && url.port !== "443") return { ok: false, code: "port", url };
  const host = normalizeHost(url.hostname);
  if (!host || host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) {
    return { ok: false, code: "bad_host", url };
  }
  if (!host.includes(".")) return { ok: false, code: "bare_host", url, host };
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, code: "forbidden_host", url, host };
  }
  if (hostBlocked(host, blocklist)) return { ok: false, code: "blocked", url, host };
  return { ok: true, url };
}

async function fetchUpstream(request, startUrl, blocklist) {
  const headers = {};
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  headers.Accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const response = await fetch(url.href, { method: request.method, redirect: "manual", headers });
    if (!REDIRECT_STATUSES.has(response.status)) return { response, finalUrl: url };
    const location = response.headers.get("Location");
    if (!location) return { response, finalUrl: url };
    let next;
    try {
      next = new URL(location, url);
    } catch {
      return { denied: { code: "bad_redirect" } };
    }
    const check = validateTarget(next.href, blocklist);
    if (!check.ok) return { denied: check };
    url = check.url;
  }
  return { denied: { code: "too_many_redirects" } };
}

// Routes link clicks back through the proxy (so framed pages keep framing).
// The base is built server-side as an absolute URL: proxied documents load in
// a sandboxed opaque origin, where location.origin is literally "null" and a
// relative path would resolve against the embedded <base> instead of here.
function frameScript(proxyBase) {
  return '<script>(function(){var p=' + JSON.stringify(proxyBase) + ";" +
    'document.addEventListener("click",function(e){' +
    'var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;' +
    "if(!a)return;var href=a.href;" +
    'if(!href||href.lastIndexOf("javascript:",0)===0)return;' +
    "e.preventDefault();window.location.href=p+encodeURIComponent(href);});" +
    "})();</script>";
}

// Bing wraps result links in a /ck/a redirect: clicking one would bounce
// through a Bing page whose own redirect script takes the frame off-site
// and out of the proxy. The real target sits in the `u` parameter, base64url
// encoded behind an "a1" marker — decode it so result links point straight
// at the page and keep routing through the proxy.
function unwrapBingLinks(html) {
  return html.replace(/href="([^"]*\/ck\/a\?[^"]*(?:[?&]|&amp;)u=a1([A-Za-z0-9_-]+)[^"]*)"/gi, (match, href, b64) => {
    try {
      const canonical = b64.replace(/-/g, "+").replace(/_/g, "/");
      const target = atob(canonical.padEnd(Math.ceil(canonical.length / 4) * 4, "="));
      if (!/^https:\/\//i.test(target)) return match;
      return `href="${escapeAttr(target)}"`;
    } catch {
      return match;
    }
  });
}

function rewriteHtml(html, finalUrl, proxyBase) {
  const injection = `<base href="${escapeAttr(finalUrl.href)}">${frameScript(proxyBase)}`;
  let body = html;
  if (/(^|\.)bing\.com$/i.test(finalUrl.hostname)) {
    body = unwrapBingLinks(body);
  }
  // Meta refresh would send the frame straight to the source site.
  body = body.replace(/<meta[^>]+http-equiv=("|')?refresh\1[^>]*>/gi, "");
  const head = body.match(/<head[^>]*>/i);
  if (head) {
    const at = head.index + head[0].length;
    body = body.slice(0, at) + injection + body.slice(at);
  } else {
    // No <head> tag: the parser hoists what we prepend into one.
    body = injection + body;
  }
  return body;
}

function proxyHeaders(upstream) {
  const headers = new Headers();
  for (const [name, value] of upstream.headers.entries()) {
    if (!STRIPPED_RESPONSE_HEADERS.has(name)) headers.set(name, value);
  }
  headers.set("Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex, nofollow, noimageindex");
  headers.set("X-Content-Type-Options", "nosniff");
  // Proxied documents may run their scripts, but never on this origin: the
  // sandbox CSP keeps even a direct top-level hit on the proxy URL away
  // from the site's cookies, DOM, and admin APIs. Match the iframe's
  // sandbox attribute exactly — browsers intersect the two.
  headers.set("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-modals");
  return headers;
}

const DENY_COPY = {
  bad_url: ["That address cannot be read here.", "Use a full https:// address."],
  bad_host: ["That address cannot be read here.", "Direct addresses to servers are not proxied."],
  bare_host: ["That address cannot be read here.", "Type a full domain, like example.com."],
  bad_redirect: ["That site sent a broken redirect.", "Try opening it directly."],
  too_many_redirects: ["That site bounced too many times.", "Try opening it directly."],
  https_only: ["Only https:// addresses can be read here.", "Type the full https:// address."],
  userinfo: ["Addresses with a username or password in them are not proxied.", "Try the plain address."],
  port: ["Only standard https sites are proxied.", "Non-standard ports are not supported."],
  forbidden_host: ["That address is never proxied.", "Local and internal addresses stay off-limits."],
  blocked: [
    "That site is blocked here.",
    "The site owner keeps the blocklist in the Worker's WEB_PROXY_BLOCKLIST variable."
  ]
};

function noticeResponse(code, host) {
  const [headline, detail] = DENY_COPY[code] || DENY_COPY.bad_url;
  const where = host ? `<p class="host">${escapeAttr(host)}</p>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>Liem Vora: Web access</title><style>body{margin:0;padding:2rem 1.5rem;` +
    `background:#fffdf8;color:#242820;font:1.02rem/1.6 "Work Sans",Arial,sans-serif}` +
    `h1{margin:0 0 .5rem;font-size:1.6rem}p{margin:.25rem 0;color:#5f6257}` +
    `.host{font-weight:700}</style></head><body>` +
    `<h1>${escapeAttr(headline)}</h1>${where}<p>${escapeAttr(detail)}</p></body></html>`;
  return new Response(html, {
    status: code === "blocked" ? 403 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow, noimageindex",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

// GET/HEAD /web/proxy?url=https://… — the caller has already gated the
// request. Denials come back as framable HTML so the iframe explains itself.
export async function serveProxyPage(request, env) {
  const blocklist = proxyBlocklist(env);
  const requestUrl = new URL(request.url);
  // The route the page is served at; the frame snippet navigates back here.
  const proxyBase = `${requestUrl.origin}${requestUrl.pathname}?url=`;
  const raw = requestUrl.searchParams.get("url");
  if (!raw) return noticeResponse("bad_url", null);

  const query = asSearchQuery(raw);
  const target = query === null
    ? normalizeTargetInput(raw)
    : `${SEARCH_BASE}${encodeURIComponent(query)}`;
  const check = validateTarget(target, blocklist);
  if (!check.ok) return noticeResponse(check.code, check.host || check.url?.hostname || null);

  let upstream;
  try {
    upstream = await fetchUpstream(request, check.url, blocklist);
  } catch (error) {
    console.error("Web proxy fetch failed:", error);
    return noticeResponse("bad_redirect", check.host);
  }
  if (upstream.denied) {
    return noticeResponse(
      upstream.denied.code,
      upstream.denied.host || upstream.denied.url?.hostname || check.host
    );
  }

  const { response, finalUrl } = upstream;
  const contentType = response.headers.get("Content-Type") || "";
  if (contentType.includes("text/html")) {
    const body = await response.text();
    return new Response(request.method === "HEAD" ? null : rewriteHtml(body, finalUrl, proxyBase), {
      status: response.status,
      headers: proxyHeaders(response)
    });
  }
  return new Response(request.method === "HEAD" ? null : response.body, {
    status: response.status,
    headers: proxyHeaders(response)
  });
}
