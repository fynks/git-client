// The pure rules worth pinning down: how a git failure is explained, how
// porcelain-v2 is read, and who this server answers to. No processes, no I/O.
import assert from "node:assert/strict";
import { test } from "bun:test";
import { classifyGitError } from "../src/server/git.ts";
import {
  jsonField,
  parseStatus,
  usernameFromEnv,
  webUrlForRemote,
} from "../src/server/repo.ts";
import {
  hostAccepted,
  originAccepted,
  parseCookies,
  safeEqual,
} from "../src/server/security.ts";
import { parseDiff } from "../src/ui/parseDiff.ts";

const H = "0".repeat(40);
const parse = (...records: string[]) => parseStatus(records.join("\0") + "\0");
const local = { localOnly: true, allowedHosts: new Set<string>() };
const exposed = { localOnly: false, allowedHosts: new Set<string>() };
const proxied = { localOnly: true, allowedHosts: new Set(["git.example"]) };

// ---------------------------------------------------------------------------
// Explaining a failure
// ---------------------------------------------------------------------------

test("known failures get a plain explanation", () => {
  const cases: [string, string][] = [
    [
      "fatal: not a git repository (or any of the parent directories): .git",
      "Not a Git repository.",
    ],
    ["fatal: Authentication failed for 'https://x/'", "Authentication failed."],
    [
      "! [rejected] main -> main (non-fast-forward)",
      "Push rejected: the remote contains newer commits.",
    ],
    [
      "fatal: unable to access 'https://x/': Could not resolve host: x",
      "Network error: could not reach the remote.",
    ],
    [
      "fatal: no upstream configured for branch 'x'",
      "No upstream branch is configured for this branch.",
    ],
  ];
  for (const [stderr, message] of cases)
    assert.equal(classifyGitError(["pull"], stderr, 1), message);
});

test("an unknown failure keeps git's own reason, never its progress", () => {
  const stderr = [
    "Cloning into 'thing'...",
    "remote: Enumerating objects: 45, done.",
    "Receiving objects: 100% (45/45), done.",
    "error: weird thing happened",
  ].join("\n");
  assert.equal(
    classifyGitError(["clone"], stderr, 128),
    "Git operation failed (clone): error: weird thing happened",
  );
  assert.equal(
    classifyGitError([], "", 128),
    "Git operation failed (git): unknown error",
  );
});

test("remotes become browser URLs when they have a web address", () => {
  const cases: [string, string | undefined][] = [
    ["https://github.com/owner/repo.git", "https://github.com/owner/repo"],
    ["http://host/owner/repo/", "http://host/owner/repo"],
    ["git@github.com:owner/repo.git", "https://github.com/owner/repo"],
    [
      "git@gitlab.example:group/sub/repo.git",
      "https://gitlab.example/group/sub/repo",
    ],
    ["ssh://git@github.com/owner/repo.git", "https://github.com/owner/repo"],
    ["git://github.com/owner/repo.git", "https://github.com/owner/repo"],
    [
      "https://token@github.com/owner/repo.git",
      "https://github.com/owner/repo",
    ],
    ["/tmp/local/repo.git", undefined],
    ["../relative/repo", undefined],
    ["file:///tmp/repo", undefined],
    ["", undefined],
  ];
  for (const [remote, expected] of cases)
    assert.equal(webUrlForRemote(remote), expected, remote);
});

// ---------------------------------------------------------------------------
// porcelain v2
// ---------------------------------------------------------------------------

test("branch headers, upstream, ahead and behind", () => {
  const { branch } = parse(
    `# branch.oid ${H}`,
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +12 -3",
  );
  assert.deepEqual(
    [branch.head, branch.upstream, branch.ahead, branch.behind],
    ["main", "origin/main", 12, 3],
  );
  assert.equal(parse("# branch.head (initial)").branch.unborn, true);
  const detached = parse("# branch.head (detached)").branch;
  assert.deepEqual([detached.detached, detached.head], [true, null]);
});

test("each code maps to its kind and section", () => {
  for (const [code, kind] of [
    ["M", "modified"],
    ["A", "added"],
    ["D", "deleted"],
    ["T", "typechange"],
  ] as const) {
    const { files } = parse(`1 ${code}. N... 1 1 1 ${H} ${H} f`);
    assert.deepEqual([files[0]?.kind, files[0]?.section], [kind, "staged"]);
  }
  // Both halves at once: the same path appears in both sections.
  const both = parse(`1 MM N... 1 1 1 ${H} ${H} f`).files;
  assert.deepEqual(
    both.map((f) => `${f.section}:${f.kind}`),
    ["staged:modified", "unstaged:modified"],
  );
});

test("renames and copies keep the old path and the similarity", () => {
  const { files } = parse(
    `2 R. N... 100644 100644 100644 ${H} ${H} R087 new name.txt`,
    "old name.txt",
    `2 C. N... 1 1 1 ${H} ${H} C100 copy`,
    "source",
  );
  assert.equal(files.length, 2);
  assert.deepEqual(
    [files[0]?.kind, files[0]?.path, files[0]?.oldPath, files[0]?.similarity],
    ["renamed", "new name.txt", "old name.txt", 87],
  );
  assert.deepEqual(
    [files[1]?.kind, files[1]?.path, files[1]?.oldPath],
    ["copied", "copy", "source"],
  );
});

test("unmerged, untracked and ignored entries", () => {
  const { files } = parse(
    `u UU N... 1 1 1 1 ${H} ${H} ${H} conflict file`,
    "? untracked",
    "! ignored",
  );
  assert.deepEqual(
    files.map((f) => `${f.section}:${f.kind}:${f.path}`),
    ["unstaged:unmerged:conflict file", "unstaged:untracked:untracked"],
  );
});

test("paths survive byte for byte", () => {
  const paths = [
    "a  b",
    " lead",
    "trail ",
    "tab\there",
    "new\nline",
    "-dash",
    "ünï/日本語",
    "🎉.txt",
    '"quoted"',
    "back\\slash",
  ];
  for (const path of paths) {
    assert.equal(parse(`? ${path}`).files[0]?.path, path);
    assert.equal(
      parse(`1 M. N... 1 1 1 ${H} ${H} ${path}`).files[0]?.path,
      path,
    );
  }
});

test("an empty status has nothing to report", () => {
  const parsed = parseStatus("");
  assert.deepEqual(
    [parsed.files.length, parsed.stagedCount, parsed.unstagedCount],
    [0, 0, 0],
  );
});

// ---------------------------------------------------------------------------
// Who the server runs as
// ---------------------------------------------------------------------------

test("the signed-in name comes from USER, then LOGNAME, then the home folder", () => {
  assert.equal(usernameFromEnv({ USER: "ada" }, "/home/ada"), "ada");
  assert.equal(
    usernameFromEnv({ USER: "  ", LOGNAME: "ada" }, "/home/ada"),
    "ada",
  );
  assert.equal(usernameFromEnv({}, "/home/ada"), "ada");
  assert.equal(usernameFromEnv({}, "/"), "user");
});

// ---------------------------------------------------------------------------
// Who this server answers to
// ---------------------------------------------------------------------------

test("cookies are read by name", () => {
  assert.deepEqual(parseCookies("a=1; git_client_session=xyz; b=2"), {
    a: "1",
    git_client_session: "xyz",
    b: "2",
  });
  assert.deepEqual(parseCookies(null), {});
});

test("a loopback server answers loopback names only", () => {
  for (const host of ["127.0.0.1", "localhost", "LOCALHOST", "[::1]"])
    assert.equal(hostAccepted(host, local), true, host);
  // The rebinding defence: a name that resolves to loopback is still refused.
  assert.equal(hostAccepted("evil.example", local), false);
  assert.equal(hostAccepted("git.example", proxied), true);
  // Exposed on purpose with no list restricting it: any name will do.
  assert.equal(hostAccepted("anything.example", exposed), true);
});

test("a mutation must come from this server's own origin", () => {
  assert.equal(
    originAccepted("http://127.0.0.1:5000", local, 5000, false),
    true,
  );
  assert.equal(
    originAccepted("http://localhost:5000", local, 5000, true),
    true,
  );
  assert.equal(originAccepted(undefined, local, 5000, false), false);
  assert.equal(originAccepted(undefined, local, 5000, true), true);
  for (const origin of [
    "http://127.0.0.1:6000", // another port is another server
    "https://127.0.0.1:5000", // this one does not speak TLS
    "https://evil.example",
    "null",
    "not a url",
  ])
    assert.equal(originAccepted(origin, local, 5000, true), false, origin);
  // A trusted name is a reverse proxy: only it may use another port or TLS.
  assert.equal(
    originAccepted("https://git.example", proxied, 5000, true),
    true,
  );
});

test("token comparisons are exact and do not throw on mismatch", () => {
  const token = "a".repeat(64);
  assert.equal(safeEqual(token, token), true);
  assert.equal(safeEqual(token, "b".repeat(64)), false);
  assert.equal(safeEqual(token, ""), false);
  assert.equal(safeEqual("", ""), true);
  // Equal string lengths with unequal UTF-8 byte lengths must not throw.
  assert.equal(safeEqual("€", "a"), false);
});

// ---------------------------------------------------------------------------
// Trusting parsed data without unchecked casts
// ---------------------------------------------------------------------------

test("jsonField reads only own properties of objects", () => {
  assert.equal(jsonField(JSON.parse('{"pid":42}'), "pid"), 42);
  assert.equal(jsonField(JSON.parse("null"), "pid"), undefined);
  assert.equal(jsonField(JSON.parse("[1,2]"), "pid"), undefined);
  assert.equal(jsonField(JSON.parse('{"pid":null}'), "pid"), null);
  // An inherited property is not a lock's own field.
  assert.equal(jsonField(Object.create({ pid: 7 }), "pid"), undefined);
});

// ---------------------------------------------------------------------------
// Unified diff display
// ---------------------------------------------------------------------------

test("diff headers are read only before the first hunk", () => {
  const rows = parseDiff(
    [
      "diff --git a/f.txt b/f.txt",
      "--- a/f.txt",
      "+++ b/f.txt",
      "@@ -1,2 +1,2 @@",
      " context",
      "-++removed line",
      "+++added line",
      "\\ No newline at end of file",
    ].join("\n"),
  );
  assert.deepEqual(
    rows.map((r) => [r.type, r.oldNo, r.newNo]),
    [
      ["header", null, null],
      ["header", null, null],
      ["header", null, null],
      ["hunk", null, null],
      ["context", 1, 1],
      ["del", 2, null],
      ["add", null, 2],
      ["header", null, null],
    ],
  );
  assert.equal(rows[6]?.text, "+++added line");
});
