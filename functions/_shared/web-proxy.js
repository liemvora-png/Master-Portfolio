// Members-only page viewer for /web. Fetches an allowlisted https page and
// returns it so it can render inside the members iframe: headers that block
// framing are stripped, a <base> is injected so subresources resolve at the
// source site, and a small script routes link clicks back through the proxy.
// No cookies or auth headers travel in either direction — this is a reading
// proxy, not a browsing session. Script-heavy sites may render partially.

const DEFAULT_ALLOWLIST = ["wikipedia.org", "example.com", "news.ycombinator.com"];
const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Framing blockers, upstream cookies, and hop-by-hop plumbing never reach the frame.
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
  "content-encoding"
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
  return String(host || "").toLowerCase().replace(/\.$/, "");
}

// The var is a comma-separated list of domains. An entry matches itself and
// any subdomain. An explicitly empty var disables proxying entirely; an
// unset var falls back to the built-in starter list.
export function proxyAllowlist(env) {
  if (typeof env.WEB_PROXY_ALLOWLIST !== "string") return DEFAULT_ALLOWLIST.slice();
  return env.WEB_PROXY_ALLOWLIST.split(",")
    .map((entry) => normalizeHost(entry))
    .filter(Boolean);
}

function hostAllowed(host, allowlist) {
  return allowlist.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

// Every URL that leaves the Worker — the request's target and each redirect
// hop — passes this gate: https, no credentials, no ports, no IP literals,
// allowlisted domain.
function validateTarget(raw, allowlist) {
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
  if (!hostAllowed(host, allowlist)) return { ok: false, code: "not_allowlisted", url, host };
  return { ok: true, url };
}

async function fetchUpstream(request, startUrl, allowlist) {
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
    const check = validateTarget(next.href, allowlist);
    if (!check.ok) return { denied: check };
    url = check.url;
  }
  return { denied: { code: "too_many_redirects" } };
}

// Routes link clicks back through the proxy (so framed pages keep framing)
// and prevents popup navigation. Subresources resolve via the injected base,
// so the proxy path must be built from location.origin — the document's own
// origin, unaffected by that base tag.
const FRAME_SCRIPT =
  '<script>(function(){var p=location.origin+"/web/proxy?url=";' +
  'document.addEventListener("click",function(e){' +
  'var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;' +
  "if(!a)return;var href=a.href;" +
  'if(!href||href.lastIndexOf("javascript:",0)===0)return;' +
  "e.preventDefault();window.location.href=p+encodeURIComponent(href);});" +
  "})();</script>";

function rewriteHtml(html, finalUrl) {
  const injection = `<base href="${escapeAttr(finalUrl.href)}">${FRAME_SCRIPT}`;
  // Meta refresh would send the frame straight to the source site.
  let body = html.replace(/<meta[^>]+http-equiv=("|')?refresh\1[^>]*>/gi, "");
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
  return headers;
}

const DENY_COPY = {
  bad_url: ["That address cannot be read here.", "Use a full https:// address."],
  bad_host: ["That address cannot be read here.", "Direct addresses to servers are not proxied."],
  bad_redirect: ["That site sent a broken redirect.", "Try opening it directly."],
  too_many_redirects: ["That site bounced too many times.", "Try opening it directly."],
  https_only: ["Only https:// addresses can be read here.", "Type the full https:// address."],
  userinfo: ["Addresses with a username or password in them are not proxied.", "Try the plain address."],
  port: ["Only standard https sites are proxied.", "Non-standard ports are not supported."],
  not_allowlisted: [
    "That site is not on the members allowlist.",
    "The allowlist is set by the site owner in the Worker's WEB_PROXY_ALLOWLIST variable."
  ]
};

function noticeResponse(code, host, allowlist) {
  const [headline, detail] = DENY_COPY[code] || DENY_COPY.bad_url;
  const allowed = allowlist.length
    ? `<p class="hint">On the list: ${allowlist.map(escapeAttr).join(", ")}</p>`
    : "";
  const where = host ? `<p class="host">${escapeAttr(host)}</p>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>Liem Vora: Web access</title><style>body{margin:0;padding:2rem 1.5rem;` +
    `background:#fffdf8;color:#242820;font:1.02rem/1.6 "Work Sans",Arial,sans-serif}` +
    `h1{margin:0 0 .5rem;font-size:1.6rem}p{margin:.25rem 0;color:#5f6257}` +
    `.host{font-weight:700}.hint{font-size:.72rem}</style></head><body>` +
    `<h1>${escapeAttr(headline)}</h1>${where}<p>${escapeAttr(detail)}</p>${allowed}</body></html>`;
  return new Response(html, {
    status: code === "not_allowlisted" ? 403 : 400,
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
  const allowlist = proxyAllowlist(env);
  const raw = new URL(request.url).searchParams.get("url");
  if (!raw) return noticeResponse("bad_url", null, allowlist);

  const check = validateTarget(raw, allowlist);
  if (!check.ok) return noticeResponse(check.code, check.host || check.url?.hostname || null, allowlist);

  let upstream;
  try {
    upstream = await fetchUpstream(request, check.url, allowlist);
  } catch (error) {
    console.error("Web proxy fetch failed:", error);
    return noticeResponse("bad_redirect", check.host, allowlist);
  }
  if (upstream.denied) {
    return noticeResponse(
      upstream.denied.code,
      upstream.denied.host || upstream.denied.url?.hostname || check.host,
      allowlist
    );
  }

  const { response, finalUrl } = upstream;
  const contentType = response.headers.get("Content-Type") || "";
  if (contentType.includes("text/html")) {
    const body = await response.text();
    return new Response(request.method === "HEAD" ? null : rewriteHtml(body, finalUrl), {
      status: response.status,
      headers: proxyHeaders(response)
    });
  }
  return new Response(request.method === "HEAD" ? null : response.body, {
    status: response.status,
    headers: proxyHeaders(response)
  });
}
