// Localhost security: token, cookie, origin checks, CSP.
// This is a local app, but localhost is not private: we authenticate every API
// call and reject cross-origin mutating requests.
import { randomBytes } from "node:crypto";

export const COOKIE_NAME = "git_client_session";
const TOKEN_BYTES = 32;

export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString("hex");
}

export function buildCookie(
  token: string,
  maxAgeSec = 60 * 60 * 24 * 7,
): string {
  return [
    `${COOKIE_NAME}=${token}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${maxAgeSec}`,
  ].join("; ");
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * Whether a URL names this machine. A server that only listens locally cannot
 * be reached under any other name, except through a foreign site whose DNS
 * points here (DNS rebinding). Null stands for a malformed Host header.
 */
export function isLocal(url: URL | null): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(url?.hostname ?? "");
}

/** Expected origin for this server (http://127.0.0.1:<port>). */
export function expectedOrigin(request: Request): string {
  return new URL(request.url).origin;
}

/**
 * For same-origin navigations the browser often omits Origin (allowMissing);
 * for mutating requests it must be present and equal our own origin. A missing
 * Origin on a mutation is rejected, since the launcher/browser always sends it.
 */
export function originOk(request: Request, allowMissing = true): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return allowMissing;
  return origin === expectedOrigin(request);
}
