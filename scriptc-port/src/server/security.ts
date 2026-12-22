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

/** The loopback names: the only ones a local-only server may be called by. */
export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"] as const;

/** Whether a Host name (or URL hostname) is a loopback name. */
export function isLocalHostName(hostname: string): boolean {
  const name = hostname.toLowerCase();
  return (LOOPBACK_HOSTS as readonly string[]).includes(name);
}

/**
 * The Host names this server answers to, derived from its own configuration
 * and nothing the request says. A local server answers only under its
 * loopback names, which is what defeats DNS rebinding. A server that was
 * exposed on purpose (`GIT_CLIENT_HOST` other than loopback) answers under any
 * name unless `GIT_CLIENT_TRUSTED_HOSTS` names the ones it should, which is
 * the setting to use behind a reverse proxy.
 */
export interface HostPolicy {
  /** The server only listens on loopback: refuse every other Host name. */
  localOnly: boolean;
  /** Further names to answer to, from `GIT_CLIENT_TRUSTED_HOSTS`. */
  allowedHosts: ReadonlySet<string>;
}

/** `a.example, b.example` -> {"a.example", "b.example"}. */
export function parseHostList(value: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!value) return out;
  for (const part of value.split(",")) {
    const name = part.trim().toLowerCase();
    if (name) out.add(name);
  }
  return out;
}

/** Whether a Host header may be answered at all. */
export function hostAccepted(hostname: string, policy: HostPolicy): boolean {
  const name = hostname.toLowerCase();
  if (isLocalHostName(name)) return true;
  if (policy.allowedHosts.has(name)) return true;
  // Exposed on purpose and no list to restrict it: the operator asked for it.
  return !policy.localOnly && policy.allowedHosts.size === 0;
}

/**
 * The origins a mutation may come from, derived from the same configuration:
 * this server's own loopback names at its own port, plus the trusted names
 * (any port, because a proxy may terminate TLS on another one).
 */
export function originAccepted(
  origin: string | undefined,
  policy: HostPolicy,
  port: number,
  allowMissing: boolean,
): boolean {
  if (!origin) return allowMissing;
  if (origin === "null") return false; // a sandboxed or file:// document
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const name = url.hostname.toLowerCase();
  if (policy.allowedHosts.has(name)) return true;
  if (!isLocalHostName(name)) return !policy.localOnly;
  // A loopback name must also be this server's own scheme and port: a page at
  // https://127.0.0.1:<port> is not this server, which speaks plain HTTP.
  if (url.protocol !== "http:") return false;
  if (port === 0) return true; // not bound yet: the name was checked above
  const seen = url.port ? Number(url.port) : 80;
  return seen === port;
}

