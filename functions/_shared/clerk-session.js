// Any-user Clerk session verification. authorizeAdmin in clerk.js keeps its
// own admin-only path; this module verifies the same tokens (shared JWKS
// cache lives in clerk.js) for the waitlist gate, accepting either a bearer
// token or the clerk-js `__session` cookie.

import { decodeJwtSegments, getSigningKeys, normalizeIssuer, verifySignature } from "./clerk.js";

const CLOCK_SKEW_SECONDS = 60;

function problem(status, reason, message, observed) {
  const result = { ok: false, status, reason, message };
  if (observed) result.observed = observed;
  return result;
}

export function sessionTokenFromRequest(request) {
  const authorization = request.headers.get("Authorization") || "";
  if (authorization.startsWith("Bearer ")) return authorization.slice(7).trim();

  const cookieHeader = request.headers.get("Cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    // Clerk writes the session cookie as `__session`, prefixed with extra
    // underscores when set from a satellite domain.
    if (/^_+session$/.test(name)) return rest.join("=").trim();
  }
  return "";
}

export async function authorizeClerkSession(request, env) {
  if (typeof env.CLERK_ISSUER !== "string" || !env.CLERK_ISSUER.trim() || env.CLERK_ISSUER.trim().startsWith("REPLACE_")) {
    return problem(503, "not_configured", "Clerk authentication is not configured. Set CLERK_ISSUER and CLERK_JWKS_URL in wrangler.jsonc.");
  }
  if (typeof env.CLERK_JWKS_URL !== "string" || !env.CLERK_JWKS_URL.trim() || env.CLERK_JWKS_URL.trim().startsWith("REPLACE_")) {
    return problem(503, "not_configured", "Clerk authentication is not configured. Set CLERK_ISSUER and CLERK_JWKS_URL in wrangler.jsonc.");
  }

  const token = sessionTokenFromRequest(request);
  if (!token) return problem(401, "missing_token", "Clerk authentication is required.");
  if (token.length > 16384) return problem(401, "malformed_token", "Clerk token is too large.");

  let header;
  let claims;
  let signature;
  let signingInput;
  try {
    ({ header, claims, signature, signingInput } = decodeJwtSegments(token));
  } catch {
    return problem(401, "malformed_token", "Invalid Clerk token.");
  }

  if (header.alg !== "RS256" || !header.kid) {
    return problem(401, "malformed_token", "Clerk token uses an unsupported algorithm.");
  }

  // Signature first, as in authorizeAdmin: diagnostics only describe tokens
  // Clerk actually signed.
  try {
    const keys = await getSigningKeys(env.CLERK_JWKS_URL);
    const result = await verifySignature(header, signature, signingInput, keys);
    if (result === "unknown_key") return problem(401, "unknown_key", "Unknown Clerk signing key.");
    if (result === "bad_signature") return problem(401, "bad_signature", "Invalid Clerk token signature.");
  } catch (error) {
    console.error("Clerk verification failed:", error);
    return problem(401, "verification_failed", "Unable to verify Clerk authentication.");
  }

  const issuer = normalizeIssuer(env.CLERK_ISSUER.trim());
  if (claims.iss !== issuer) {
    return problem(403, "issuer_mismatch",
      `Your Clerk sign-in was issued by ${claims.iss || "an unknown Clerk domain"}, but this site trusts ${issuer}. Sign out and sign in again on this site.`,
      { issuer: claims.iss ?? null });
  }

  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(claims.exp) || claims.exp <= now) {
    return problem(401, "expired", "Your Clerk session token has expired. Reload the page and try again.");
  }
  if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + CLOCK_SKEW_SECONDS)) {
    return problem(401, "not_yet_valid", "Your Clerk session token is not valid yet. Reload the page and try again.");
  }

  return { ok: true, userId: claims.sub };
}
