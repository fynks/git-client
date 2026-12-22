// Runs under Node.js and as a native executable (npm run test:dual).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  classifyGitError,
  gitErrorFrom,
  runGit,
  withRepoLock,
} from "../../src/server/git.ts";

const dir = mkdtempSync(join(tmpdir(), "gcs-unit-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("success, failure and stdin", async () => {
  const init = await runGit(dir, ["init", "--quiet"]);
  assert.equal(init.ok, true);
  const hash = await runGit(dir, ["hash-object", "--stdin"], {
    stdin: "ünï\n",
  });
  // What `git hash-object` prints for these six UTF-8 bytes.
  assert.equal(hash.stdout, "7284e551d25aafee91c5170970603c19d28cc266\n");
  const failed = await runGit(dir, ["rev-parse", "--verify", "nope"]);
  assert.equal(failed.ok, false);
  assert.equal(failed.ok ? "" : failed.cause, "git");
  assert.equal(failed.code, 128);
  assert.match(failed.stderr, /fatal/);
});

test("output is cut at the line and byte budgets", async () => {
  writeFileSync(join(dir, "lines"), "line\n".repeat(100_000));
  const args = ["diff", "--no-index", "--", "/dev/null", "lines"];
  const lines = await runGit(dir, args, { maxLines: 2000 });
  assert.equal(lines.ok ? "" : lines.cause, "truncated");
  assert.equal(lines.stdout.split("\n").length, 2001);
  const bytes = await runGit(dir, args, { maxBytes: 100_000 });
  assert.equal(bytes.ok ? "" : bytes.cause, "truncated");
  assert.equal(bytes.stdout.length, 100_000);
  const exact = await runGit(dir, args, { maxLines: 100_006 });
  assert.equal(exact.ok ? "" : exact.cause, "git", "exactly at the budget");
  const whole = await runGit(dir, args);
  assert.equal(whole.code, 1);
  assert.equal(whole.stdout.split("\n").length, 100_007);
});

test("a timeout kills the process", async () => {
  const started = Date.now();
  const slow = await runGit(dir, ["-c", "alias.nap=!exec sleep 30", "nap"], {
    timeoutMs: 200,
  });
  assert.equal(slow.ok ? "" : slow.cause, "timeout");
  assert.ok(Date.now() - started < 5000);
});

test("a timeout does not wait for what Git leaves behind", async () => {
  const run = (script: string) =>
    runGit(dir, ["-c", `alias.x=!${script}`, "x"], { timeoutMs: 300 });
  const started = Date.now();
  // A helper that Git waits for ends with Git.
  const helper = await run("echo $$; sleep 20 & wait");
  assert.equal(helper.ok ? "" : helper.cause, "timeout");
  assert.throws(() => process.kill(Number(helper.stdout), 0));
  // A process that outlives Git keeps running; the result is what Git said.
  const orphan = await run("echo done; sleep 20 & exit 0");
  assert.equal(orphan.ok, true);
  assert.equal(orphan.stdout, "done\n");
  assert.ok(Date.now() - started < 5000);
});

test("a missing folder is not a missing Git", async () => {
  const run = await runGit(join(dir, "gone"), ["status"]);
  assert.equal(run.ok ? "" : run.cause, "missing-folder");
});

test("a repository lock runs operations in order, also after a failure", async () => {
  const log: string[] = [];
  const step = (name: string, ms: number, fail = false) =>
    withRepoLock("/repo", async () => {
      log.push(`start ${name}`);
      await new Promise((done) => setTimeout(done, ms));
      log.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    });
  const other = withRepoLock("/other", async () => log.push("other"));
  const results = await Promise.allSettled([
    step("a", 30),
    step("b", 10, true),
    step("c", 0),
    other,
  ]);
  assert.equal(
    results.map((r) => r.status).join(),
    "fulfilled,rejected,fulfilled,fulfilled",
  );
  assert.equal(
    log.filter((l) => l !== "other").join(),
    "start a,end a,start b,end b,start c,end c",
  );
});

test("Git's messages become user-facing ones", () => {
  const cases: [string, string][] = [
    ["fatal: not a git repository", "Not a Git repository."],
    [
      "fatal: could not read Username: terminal prompts disabled",
      "Authentication failed.",
    ],
    ["git@host: Permission denied (publickey).", "Authentication failed."],
    [
      " ! [rejected] main -> main (fetch first)",
      "Push rejected: the remote contains newer commits.",
    ],
    [
      "fatal: unable to access 'x': Could not resolve host",
      "Network error: could not reach the remote.",
    ],
    [
      "fatal: There is no tracking information",
      "No upstream branch is configured for this branch.",
    ],
    ["something else\nmore", "Git operation failed (push): something else"],
    [
      "To /r.git\n ! [remote rejected] main -> main (no)",
      "Git operation failed (push): ! [remote rejected] main -> main (no)",
    ],
    ["From /r.git\n", "Git operation failed (push): From /r.git"],
    ["", "Git operation failed (push): unknown error"],
  ];
  for (const [stderr, message] of cases)
    assert.equal(classifyGitError(["push"], stderr, 1), message);
  const timeout = gitErrorFrom("Fetching", ["fetch"], {
    ok: false,
    code: -1,
    cause: "timeout",
    stdout: "",
    stderr: "",
  });
  assert.equal(timeout.message, "Fetching timed out.");
  assert.equal(timeout.code, "timeout");
  assert.ok(timeout instanceof Error);
});
