// Runs under Node.js and as a native executable (npm run test:dual).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCookie,
  COOKIE_NAME,
  CSP,
  generateToken,
  originOk,
  parseCookies,
} from "../../src/server/security.ts";

test("tokens are 32 random bytes in hex", () => {
  const tokens = Array.from({ length: 100 }, generateToken);
  for (const token of tokens) assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(new Set(tokens).size, 100);
});

test("the session cookie is HttpOnly and SameSite=Strict", () => {
  assert.equal(
    buildCookie("abc", 60),
    `${COOKIE_NAME}=abc; HttpOnly; SameSite=Strict; Path=/; Max-Age=60`,
  );
});

test("cookies are parsed, also when they are odd", () => {
  const parsed = parseCookies(" a=1; b = two ;c;=x; d=e=f;; ünï=✓");
  assert.equal(Object.keys(parsed).join(), "a,b,d,ünï");
  assert.equal(parsed.b, "two");
  assert.equal(parsed.d, "e=f");
  assert.equal(parsed["ünï"], "✓");
  assert.equal(Object.keys(parseCookies(null)).length, 0);
  assert.equal(Object.keys(parseCookies("")).length, 0);
});

test("a __proto__ cookie does not become a session", () => {
  assert.equal(parseCookies("__proto__=x")[COOKIE_NAME], undefined);
});

test("the CSP allows only this origin and no framing", () => {
  assert.ok(CSP.includes("default-src 'self'"));
  assert.ok(CSP.includes("script-src 'self';"));
  assert.ok(CSP.includes("frame-ancestors 'none'"));
  assert.ok(!CSP.includes("unsafe-eval"));
});

test("only this server's exact origin is accepted", () => {
  const own = "http://127.0.0.1:4317";
  assert.equal(originOk(own, own, false), true);
  assert.equal(originOk(undefined, own, true), true);
  assert.equal(originOk(undefined, own, false), false);
  for (const origin of [
    "null",
    "http://127.0.0.1",
    "http://127.0.0.1:4318",
    "https://127.0.0.1:4317",
    "http://localhost:4317",
    "http://127.0.0.1:4317.evil.example",
    "http://127.0.0.1:4317/",
    "http://127.0.0.1:4317, http://127.0.0.1:4317",
  ])
    assert.equal(originOk(origin, own, true), false, origin);
});
