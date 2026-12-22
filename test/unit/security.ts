// Runs under Node.js and as a native executable (npm run test:dual).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCookie,
  COOKIE_NAME,
  CSP,
  generateToken,
  hostAccepted,
  originAccepted,
  parseHostList,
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

test("only the origins this server answers as are accepted", () => {
  const local = { localOnly: true, allowedHosts: new Set<string>() };
  const port = 4317;
  assert.equal(
    originAccepted("http://127.0.0.1:4317", local, port, false),
    true,
  );
  assert.equal(
    originAccepted("http://localhost:4317", local, port, true),
    true,
  );
  assert.equal(originAccepted(undefined, local, port, true), true);
  assert.equal(originAccepted(undefined, local, port, false), false);
  for (const origin of [
    "null",
    "http://127.0.0.1",
    "http://127.0.0.1:4318",
    "https://127.0.0.1:4317",
    "http://127.0.0.1:4317.evil.example",
    "http://127.0.0.1:4317, http://127.0.0.1:4317",
    "file:///etc/passwd",
    "chrome-extension://abcdef",
  ])
    assert.equal(originAccepted(origin, local, port, true), false, origin);
  // A trusted proxy name is accepted on whatever port it terminates TLS, and
  // an exposed server (not local-only) does not pin the port.
  // A trailing slash is the same origin; the header never carries one, but
  // parsing it that way loses nothing.
  assert.equal(
    originAccepted("http://127.0.0.1:4317/", local, port, true),
    true,
  );
  const proxied = {
    localOnly: true,
    allowedHosts: parseHostList("Git.Example"),
  };
  assert.equal(
    originAccepted("https://git.example", proxied, port, false),
    true,
  );
  assert.equal(
    originAccepted("https://other.example", proxied, port, false),
    false,
  );
  const exposed = { localOnly: false, allowedHosts: new Set<string>() };
  assert.equal(
    originAccepted("http://10.0.0.5:8080", exposed, port, false),
    true,
  );
});

test("the Host names a request may use come from configuration", () => {
  const local = { localOnly: true, allowedHosts: new Set<string>() };
  assert.equal(hostAccepted("127.0.0.1", local), true);
  assert.equal(hostAccepted("LOCALHOST", local), true);
  assert.equal(hostAccepted("[::1]", local), true);
  for (const name of ["evil.example", "127.0.0.1.evil.example", "", "0.0.0.0"])
    assert.equal(hostAccepted(name, local), false, name);
  const proxied = {
    localOnly: true,
    allowedHosts: parseHostList("git.example"),
  };
  assert.equal(hostAccepted("git.example", proxied), true);
  assert.equal(hostAccepted("other.example", proxied), false);
  // Exposed on purpose: any name, unless a list says which ones.
  const exposed = { localOnly: false, allowedHosts: new Set<string>() };
  assert.equal(hostAccepted("anything.example", exposed), true);
  assert.equal(
    hostAccepted("anything.example", {
      localOnly: false,
      allowedHosts: parseHostList("git.example"),
    }),
    false,
  );
  assert.deepEqual(
    [...parseHostList(" a.EXAMPLE , b.example,, ")],
    ["a.example", "b.example"],
  );
});
