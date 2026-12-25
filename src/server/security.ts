// Localhost security: the launcher token, the session cookie, the Host names
// this server answers to, the origins a mutation may come from, and the CSP.
// Every rule comes from configuration; none is derived from the request.
import { randomBytes, timingSafeEqual } from "node:crypto";

export const COOKIE_NAME = "git_client_session";
export const generateToken = (): string => randomBytes(32).toString("hex");

/** Compare two secrets without leaking their prefix through timing.
 *  Byte length is checked after encoding: equal string lengths can still
 *  encode to different numbers of bytes. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const buildCookie = (
  token: string,
  maxAgeSec = 7 * 24 * 60 * 60,
): string =>
  `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header?.split(";") ?? []) {
    const at = part.indexOf("=");
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // Vite inlines a style tag
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
export const isLocalHostName = (name: string): boolean =>
  LOOPBACK.includes(name.toLowerCase());

/** `GIT_CLIENT_TRUSTED_HOSTS=a.example,b.example`; empty by default. */
export const parseHostList = (value: string | undefined): Set<string> =>
  new Set(
    (value ?? "")
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );

export interface HostPolicy {
  /** Bound to loopback: answer only loopback names (defeats DNS rebinding). */
  localOnly: boolean;
  allowedHosts: ReadonlySet<string>;
}

export function hostAccepted(hostname: string, policy: HostPolicy): boolean {
  const name = hostname.toLowerCase();
  if (isLocalHostName(name) || policy.allowedHosts.has(name)) return true;
  // Exposed on purpose and no list restricting it: the operator asked for it.
  return !policy.localOnly && policy.allowedHosts.size === 0;
}

/**
 * A mutation must come from this server's own loopback origin at its own port,
 * or from a trusted name (any port: a proxy may terminate TLS elsewhere). A
 * missing origin is allowed for reads only.
 */
export function originAccepted(
  origin: string | undefined,
  policy: HostPolicy,
  port: number,
  allowMissing: boolean,
): boolean {
  if (!origin) return allowMissing;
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
  // Loopback names must be plain HTTP on this port: this server does not speak
  // TLS, and another port is another server.
  return (
    url.protocol === "http:" && (port === 0 || Number(url.port || 80) === port)
  );
}
