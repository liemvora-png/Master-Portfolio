import { authorizationBody, authorizeAdmin } from "../functions/_shared/clerk.js";
import { authorizeWaitlisted } from "../functions/_shared/clerk-waitlist.js";
import { jsonResponse } from "../functions/_shared/content.js";
import { onRequest as adminContent } from "../functions/api/admin/content.js";
import { handleAdminBooking, onRequest as adminPortfolio } from "../functions/api/admin/portfolio.js";
import { onRequest as adminGallery } from "../functions/api/admin/gallery.js";
import { onRequest as adminNews } from "../functions/api/admin/news.js";
import { onRequest as availabilityApi } from "../functions/api/availability.js";
import { onRequest as bookingApi } from "../functions/api/bookings.js";
import { onRequest as photographyEnquiryApi } from "../functions/api/photography-enquiry.js";
import { onRequest as galleryApi } from "../functions/api/gallery.js";
import { onRequest as newsApi } from "../functions/api/news.js";
import { onRequest as publicContent } from "../functions/api/content.js";
import { onRequestPost as waitlistJoin } from "../functions/api/waitlist.js";
import { serveProxyPage } from "../functions/_shared/web-proxy.js";
import { readSiteContent } from "../functions/_shared/site-storage.js";
import { onRequest as servicesApi } from "../functions/api/services.js";

const PAGE_ROUTES = new Map([
  ["/", "home"],
  ["/index.html", "home"],
  ["/projects", "projects"],
  ["/projects.html", "projects"],
  ["/accomplishments", "accomplishments"],
  ["/accomplishments.html", "accomplishments"],
  ["/arrangements", "arrangements"],
  ["/arrangements.html", "arrangements"],
  ["/services", "services"],
  ["/services.html", "services"],
  ["/gallery", "gallery"],
  ["/gallery.html", "gallery"],
  ["/browse", "browse"],
  ["/browse.html", "browse"]
]);

const DEFAULT_CLERK_PUBLISHABLE_KEY = "pk_live_Y2xlcmsubGllbXZvcmEuY2Mk";

// Reviewed baseline for every response this Worker produces (pages, APIs,
// assets). Staged rollout: CSP ships in report-only mode until inline and
// Clerk origins are confirmed against real traffic, then it graduates to
// Content-Security-Policy. 'unsafe-inline' is listed so report-only noise
// maps to the known inline bootstraps instead of hiding them.
const CLERK_ORIGIN = "https://clerk.liemvora.cc";
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "SAMEORIGIN",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
};
const HTML_CSP_REPORT_ONLY = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "frame-src 'self' " + CLERK_ORIGIN,
  "script-src 'self' 'unsafe-inline' " + CLERK_ORIGIN,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' " + CLERK_ORIGIN + " wss://clerk.liemvora.cc",
  "object-src 'none'"
].join("; ");

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  if ((headers.get("Content-Type") || "").includes("text/html")) {
    headers.set("Content-Security-Policy-Report-Only", HTML_CSP_REPORT_ONLY);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function stampTime(value) {
  if (typeof value !== "string" || !value) return null;
  const iso = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

// Server-rendered default for the home stamp: the real last revision
// (last admin edit vs newest notice, whichever is later), so the page is
// never stuck on a loading string when JS is off or slow.
async function issuedStampValue(env) {
  if (!env.DB) return "awaiting programme data";
  let best = null;
  try {
    const site = await readSiteContent(env.DB);
    best = stampTime(site && site.updatedAt);
  } catch {
    best = null;
  }
  try {
    const row = await env.DB.prepare(
      "SELECT published_at FROM news_items WHERE active = 1 ORDER BY published_at DESC LIMIT 1"
    ).first();
    const newest = stampTime(row && row.published_at);
    if (newest !== null && (best === null || newest > best)) best = newest;
  } catch {
    /* news table may be missing; the site stamp still answers */
  }
  if (best === null) return "awaiting programme data";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(best));
}

function notFoundResponse() {
  return new Response("Not found.", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8" }
  });
}

function pageResponse(template, request) {
  return new Response(request.method === "HEAD" ? null : template, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300"
    }
  });
}

function adminPageResponse(template, request) {
  return new Response(request.method === "HEAD" ? null : template, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[ch]);
}

// Denied /web visitors get the gate page (always 200 so the instructions are
// readable); admitted visitors get the member page. Neither is cacheable.
function gatedPageResponse(template, request) {
  return new Response(request.method === "HEAD" ? null : template, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function webGateResponse(templates, env, access, request) {
  const publishableKey = env.CLERK_PUBLISHABLE_KEY || DEFAULT_CLERK_PUBLISHABLE_KEY;
  const message = access.reason === "missing_token"
    ? "Sign in below with the Clerk account you used to join the waitlist."
    : access.message;
  return gatedPageResponse(
    templates.webGate
      .replace("__CLERK_PUBLISHABLE_KEY_ATTR__", escapeHtml(publishableKey))
      .replace("__WEB_ACCESS_MESSAGE__", escapeHtml(message)),
    request
  );
}

export function createWorker(templates) {
  async function dispatch(request, env, context) {
      const { pathname } = new URL(request.url);
      const isAdminPage = pathname === "/admin" || pathname === "/admin.html";

      if (pathname === "/api/content") {
        return publicContent({ request, env, context });
      }

      if (pathname === "/api/admin/content") {
        return adminContent({ request, env, context });
      }

      if (pathname === "/api/services") return servicesApi({ request, env, context });
      if (pathname === "/api/gallery") return galleryApi({ request, env, context });
      if (pathname === "/api/availability") return availabilityApi({ request, env, context });
      if (pathname === "/api/bookings") return bookingApi({ request, env, context });
      if (pathname === "/api/photography-enquiry") return photographyEnquiryApi({ request, env, context });
      if (pathname === "/api/admin/portfolio") return adminPortfolio({ request, env, context });
      if (pathname === "/api/admin/gallery") return adminGallery({ request, env, context });
      if (pathname === "/api/news") return newsApi({ request, env, context });
      if (pathname === "/api/admin/news") return adminNews({ request, env, context });
      if (pathname === "/api/waitlist") {
        if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
        return waitlistJoin({ request, env, context });
      }
      if (pathname.startsWith("/api/admin/bookings/")) {
        return handleAdminBooking(request, env, pathname);
      }

      if (pathname.startsWith("/api/")) return notFoundResponse();

      if (isAdminPage) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return jsonResponse({ error: "Method not allowed." }, 405);
        }
        const publishableKey = env.CLERK_PUBLISHABLE_KEY || DEFAULT_CLERK_PUBLISHABLE_KEY;
        return adminPageResponse(
          templates.admin.replace(
            "__CLERK_PUBLISHABLE_KEY__",
            JSON.stringify(publishableKey)
          ).replace("__CLERK_PUBLISHABLE_KEY_ATTR__", publishableKey),
          request
        );
      }

      if (pathname === "/admin" || pathname.startsWith("/admin/")) {
        const authorization = await authorizeAdmin(request, env);
        if (!authorization.ok) {
          return jsonResponse(authorizationBody(authorization), authorization.status);
        }
        return notFoundResponse();
      }

      // The public page's proxy: same safety floor, no waitlist gate.
      if (pathname === "/browse/proxy") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return jsonResponse({ error: "Method not allowed." }, 405);
        }
        return serveProxyPage(request, env);
      }

      // The proxy is inside the same gate as the member page: an unapproved
      // visitor looking at the frame sees the sign-in gate, not the target.
      if (pathname === "/web/proxy") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return jsonResponse({ error: "Method not allowed." }, 405);
        }
        const access = await authorizeWaitlisted(request, env);
        if (!access.ok) return webGateResponse(templates, env, access, request);
        return serveProxyPage(request, env);
      }

      if (pathname === "/web" || pathname === "/web.html") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return jsonResponse({ error: "Method not allowed." }, 405);
        }
        const access = await authorizeWaitlisted(request, env);
        if (access.ok) return gatedPageResponse(templates.web, request);
        return webGateResponse(templates, env, access, request);
      }

      const page = PAGE_ROUTES.get(pathname);
      if (page) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return jsonResponse({ error: "Method not allowed." }, 405);
        }
        let template = templates[page];
        if (page === "home") {
          template = template.replace("__HOME_ISSUED__", await issuedStampValue(env));
        }
        return pageResponse(template, request);
      }

      if (pathname.startsWith("/gallery-images/")) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return jsonResponse({ error: "Method not allowed." }, 405);
        }
        const filename = pathname.slice("/gallery-images/".length);
        if (!/^[\w-]{36}(?:\.(?:low|medium)\.(?:webp|jpg)|\.(?:jpg|png|webp|avif|gif))$/.test(filename) || !env.GALLERY) {
          return notFoundResponse();
        }
        const object = await env.GALLERY.get(`gallery/${filename}`);
        if (!object) return notFoundResponse();
        return new Response(request.method === "HEAD" ? null : object.body, {
          headers: {
            "Content-Type": object.httpMetadata?.contentType || "application/octet-stream",
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }

    return env.ASSETS.fetch(request);
  }

  return {
    fetch(request, env, context) {
      const { pathname } = new URL(request.url);
      // Proxied pages own their (deliberately stripped) header set; the
      // frame's safety comes from the sandbox attribute, not these headers.
      if (pathname === "/web/proxy" || pathname === "/browse/proxy") {
        return dispatch(request, env, context);
      }
      return dispatch(request, env, context).then(withSecurityHeaders);
    }
  };
}
