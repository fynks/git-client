// The React UI in a real browser against a compiled executable. Not part of
// `npm test`, because it needs a Chromium; see "Browser test" in README.md.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, suite, test } from "node:test";
import { Repo, remoteAndClone, Server, tempDir } from "../harness.ts";

// Installed on demand and untyped here, so the port does not depend on them.
const load = (name: string): Promise<any> => import(name);

suite("UI in Chromium", () => {
  let browser: any;
  let page: any;
  let server: Server;
  let dir: ReturnType<typeof tempDir>;
  const problems: string[] = [];

  const label = (name: string) => `aria/${name}`;
  const click = (name: string) => page.locator(label(name)).click();
  const fill = (name: string, text: string) =>
    page.locator(label(name)).fill(text);
  const text = () => page.$eval("body", (body: any) => body.innerText);
  /** Wait until the page shows `wanted` (or, with `gone`, no longer does). */
  const see = (wanted: string, gone = false) =>
    page.waitForFunction(
      // Runs in the browser. Evaluated as a function, which the CSP allows.
      (w: string, g: boolean) =>
        (globalThis as any).document.body.innerText.includes(w) !== g,
      { timeout: 5000 },
      wanted,
      gone,
    );
  const enabled = (name: string) =>
    page.$eval(label(name), (button: any) => !button.disabled);

  before(async () => {
    const puppeteer = (await load("puppeteer-core")).default;
    browser = await puppeteer.launch({
      // Not the flags @sparticuz/chromium suggests: they turn web security off,
      // and Chromium then sends no Origin header and ignores the CSP.
      args: ["--no-sandbox", "--disable-gpu"],
      executablePath:
        process.env.CHROMIUM ??
        (await (await load("@sparticuz/chromium")).default.executablePath()),
      headless: "shell",
    });
    page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e: Error) =>
      problems.push(`page error: ${e.message}`),
    );
    page.on("console", (m: any) => {
      if (m.type() === "error") problems.push(`console: ${m.text()}`);
    });
    dir = tempDir();
    server = await Server.boot({ home: join(dir.path, "home") });
  });

  after(async () => {
    await browser?.close();
    await server?.[Symbol.asyncDispose]();
    dir?.[Symbol.dispose]();
  });

  test("the launcher URL opens the welcome screen", async () => {
    await page.goto(`${server.origin}/?token=${server.token}`);
    await see("Open Repository");
    assert.equal(await page.title(), "Git Client");
    const cookies = await page.evaluate(
      () => (globalThis as any).document.cookie,
    );
    assert.equal(cookies, "", "scripts cannot read the session cookie");
  });

  test("open a repository through the folder browser", async () => {
    const { clone } = remoteAndClone(dir.path);
    clone
      .write("notes.txt", "one\ntwo\n")
      .write("logo.png", Buffer.from([1, 0, 2, 0]));
    clone
      .write("huge.txt", "line\n".repeat(5000))
      .write("README.md", "# Example\nchanged\n");
    await click("Open Repository");
    await see(homedir());
    await fill("Manual path", dir.path);
    await page.keyboard.press("Enter");
    await see("Not a Git repository.");
    await click("Open Repository");
    await fill("Manual path", clone.dir);
    await page.locator(".fb-actions .primary").click();
    await see("notes.txt");
    assert.equal(await page.title(), "clone — Git Client");
  });

  test("diffs: text, binary and truncated", async () => {
    await click("README.md, modified");
    await see("+changed");
    await click("logo.png, untracked");
    await see("Binary file changed");
    await click("huge.txt, untracked");
    await see("Diff truncated");
  });

  test("stage, unstage and commit", async () => {
    const repo = new Repo(join(dir.path, "clone"));
    await click("Stage notes.txt");
    await see("Staged notes.txt");
    await click("Stage README.md");
    await see("2 files staged");
    await click("Unstage notes.txt");
    await see("1 file staged");
    await fill("Commit message", "From the browser");
    await click("Commit");
    await see("Committed.");
    assert.equal(repo.subjects()[0], "From the browser");
    assert.deepEqual(repo.porcelain(), [
      "?? huge.txt",
      "?? logo.png",
      "?? notes.txt",
    ]);
  });

  test("pull is disabled while the tree is dirty; push works", async () => {
    assert.equal(await enabled("Pull"), false);
    assert.equal(await enabled("Push"), true);
    await click("Push");
    await see("Pushed.");
    const bare = new Repo(join(dir.path, "remote.git"));
    assert.equal(bare.subjects("main")[0], "From the browser");
  });

  test("the status refreshes when the window regains focus", async () => {
    const other = await browser.newPage();
    await other.goto("about:blank");
    new Repo(join(dir.path, "clone")).write("made-elsewhere.txt", "1");
    assert.doesNotMatch(await text(), /made-elsewhere/);
    await other.close();
    await page.bringToFront();
    // Headless pages always count as focused, so send the event itself.
    await page.evaluate(() =>
      (globalThis as any).dispatchEvent(new Event("focus")),
    );
    await see("made-elsewhere.txt");
  });

  test("fetch and pull on a clean tree", async () => {
    const repo = new Repo(join(dir.path, "clone"));
    repo.git("clean", "--quiet", "--force");
    const seed = new Repo(join(dir.path, "seed"));
    seed.git("pull", "--quiet");
    seed.write("upstream.txt", "1").commit("Upstream").git("push", "--quiet");
    await click("Fetch");
    await see("Fetched.");
    await see("Working tree is clean");
    assert.equal(await enabled("Pull"), true);
    await click("Pull");
    await see("Pulled.");
    assert.ok(existsSync(repo.path("upstream.txt")));
  });

  test("a reload keeps the session and the repository", async () => {
    await page.reload();
    await see("Working tree is clean");
    assert.equal(await page.title(), "clone — Git Client");
  });

  test("clone from the dialog", async () => {
    const target = join(dir.path, "from-dialog");
    await click("Clone Repository");
    await fill("Repository URL", `file://${dir.path}/remote.git`);
    assert.equal(
      await page.$eval(label("Destination directory"), (i: any) => i.value),
      join(dir.path, "remote"),
      "next to the open repository",
    );
    await fill("Destination directory", target);
    await page.locator(".form-actions .primary").click();
    await see("Repository cloned.");
    assert.ok(existsSync(join(target, "README.md")));
    assert.equal(await page.title(), "from-dialog — Git Client");
  });

  test("a second browser without the cookie sees nothing", async () => {
    const context = await browser.createBrowserContext();
    const stranger = await context.newPage();
    const response = await stranger.goto(server.origin);
    assert.equal(response.status(), 401);
    await context.close();
  });

  test("closing the last tab ends the server", async () => {
    // The page announces itself and, when it is unloaded, says goodbye with
    // `navigator.sendBeacon`; the backend may then exit instead of lingering
    // (src/server/lifecycle.ts). A backend without the feature is never
    // contacted, and this test then fails on the exit — so it runs only when
    // the executable advertises it.
    const health = await server.api<{ features?: string[] }>(
      "GET",
      "/api/health",
    );
    if (!health.features?.includes("exit-on-close")) return;
    // Cookies are keyed by host and ignore the port, so the second server's
    // session cookie replaces this one: keep a copy and put it back after.
    const mine = (await page.cookies(server.origin)).find(
      (cookie: any) => cookie.name === "git_client_session",
    );
    const other = await Server.start({
      env: { GIT_CLIENT_EXIT_GRACE_MS: "300" },
    });
    try {
      const [, value = ""] = other.cookie.split("=");
      await page.setCookie({
        name: "git_client_session",
        value,
        url: other.origin,
        httpOnly: true,
        sameSite: "Strict",
      });
      await page.goto(`${other.origin}/`, { waitUntil: "domcontentloaded" });
      await see("Open a repository");
      // Give the page's hello a moment to arrive before it says goodbye.
      await new Promise((r) => setTimeout(r, 300));
      const sent = await page.evaluate(() => {
        const calls: string[] = [];
        const original = navigator.sendBeacon.bind(navigator);
        (navigator as any).sendBeacon = (url: string, data?: any) => {
          calls.push(url);
          return original(url, data);
        };
        window.dispatchEvent(new PageTransitionEvent("pagehide"));
        return calls;
      });
      assert.deepEqual(sent, ["/api/bye"]);
      const exit = await Promise.race([
        other.exit,
        new Promise((r) => setTimeout(() => r(null), 5000)),
      ]);
      assert.ok(exit, "the server exited after its last tab left");
      assert.equal((exit as { code: number | null }).code, 0);
    } finally {
      await other[Symbol.asyncDispose]();
      if (mine) await page.setCookie(mine);
      await page.goto(`${server.origin}/`);
    }
  });

  test("no script errors and no CSP violations", () => {
    // The refused folder above is the one expected failure (422).
    assert.deepEqual(
      problems.filter((p) => !p.includes("status of 422")),
      [],
    );
  });

  // Last, because it ends a server: the one it opens for this test.
  test("the dashboard shows the server and stops it", async () => {
    const health = await server.api<{ features?: string[] }>(
      "GET",
      "/api/health",
    );
    if (!health.features?.includes("server-info")) return;
    await using other = await Server.start();
    const [, value = ""] = other.cookie.split("=");
    // Cookies are keyed by host and ignore the port, so this replaces the
    // session of the server the other tests use.
    await page.setCookie({
      name: "git_client_session",
      value,
      url: other.origin,
      httpOnly: true,
      sameSite: "Strict",
    });
    await page.goto(`${other.origin}/`);
    await see("Open a repository");
    await page.locator('.toolbar button[aria-label="Server"]').click();
    await see("Uptime");
    await see("127.0.0.1");
    await see("resident");
    // Two steps, so a stray click cannot stop the server.
    await page.locator(".server-actions .danger-ghost").click();
    await see("Stop the server?");
    await page.locator(".server-actions .danger").click();
    await see("Server stopped");
    const exit = await Promise.race([
      other.exit,
      new Promise<null>((r) => setTimeout(() => r(null), 5000)),
    ]);
    assert.equal(exit?.code, 0, "the executable exited cleanly");
  });
});
