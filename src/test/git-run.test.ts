import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { runGit } from "../server/git";

/** Run a shell script as a child process of git, like a remote helper. */
const viaGit = (script: string, timeoutMs: number) =>
  runGit(tmpdir(), ["-c", `alias.x=!${script}`, "x"], { timeoutMs });

describe("runGit timeouts", () => {
  it("also ends what git started", async () => {
    const started = Date.now();
    const r = await viaGit("echo $$ >&2; sleep 20 & wait", 300);
    expect(r).toMatchObject({ ok: false, cause: "timeout" });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(() => process.kill(Number(r.stderr), 0)).toThrow("ESRCH");
  });

  it("does not wait for a process that outlives git", async () => {
    const started = Date.now();
    const r = await viaGit("echo done; sleep 20 & exit 0", 300);
    expect(r).toMatchObject({ ok: true, stdout: "done\n" });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
