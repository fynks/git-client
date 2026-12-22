// The real UI in a real browser against the compiled executable: the end-to-end
// proof that the page, the session, the CSP and the API work together. It needs
// a Chromium, so it is a separate script (`test:browser`).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, suite, test } from "node:test";
import { Repo, Server, tempDir } from "../harness.ts";

// Loaded on demand and untyped, so the suite does not depend on them at build
// time (see "Browser test" in README.md).
const load = (name: string): Promise<any> => import(name);

suite("UI in Chromium", () => {
  let browser: any;
  let page: any;
  let server: Server;
  let dir: ReturnType<typeof tempDir>;
  let repo: Repo;
  const problems: string[] = [];

  const label = (name: string) => `aria/${name}`;
  const click = (name: string) => page.locator(label(name)).click();
  const fill = (name: string, text: string) =>
    page.locator(label(name)).fill(text);
  /** Wait until the page shows `wanted`. */
  const see = (wanted: string) =>
    page.waitForFunction(
      // Evaluated as a function in the page, which the CSP allows.
      (w: string) => (globalThis as any).document.body.innerText.includes(w),
      { timeout: 5000 },
      wanted,
    );

  before(async () => {
    const puppeteer = (await load("puppeteer-core")).default;
    // Prefer a full browser already on the machine (GitHub runners ship Chrome)
    // over extracting the 221 MB serverless Chromium payload. The extracted one
    // is a headless shell, while a full browser uses new headless mode.
    const systemBrowser =
      process.env.CHROMIUM ??
      [
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/opt/google/chrome/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
      ].find((path) => existsSync(path));
    browser = await puppeteer.launch({
      // Not the flags @sparticuz/chromium suggests: those turn web security off,
      // and Chromium would then send no Origin header and ignore the CSP.
      args: ["--no-sandbox", "--disable-gpu"],
      executablePath:
        systemBrowser ??
        (await (await load("@sparticuz/chromium")).default.executablePath()),
      headless: systemBrowser ? true : "shell",
    });
    page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error: Error) =>
      problems.push(`page error: ${error.message}`),
    );
    page.on("console", (message: any) => {
      if (message.type() === "error")
        problems.push(`console: ${message.text()}`);
    });
    dir = tempDir();
    server = await Server.boot({ home: join(dir.path, "home") });
    repo = Repo.init(join(dir.path, "repo"))
      .write("README.md", "# Example\n")
      .write("logo.png", Buffer.from([1, 0, 2, 0]))
      .commit("Initial");
    repo
      .write("README.md", "# Example\nchanged\n")
      .write("logo.png", Buffer.from([9, 0, 9, 0, 9]))
      .write("notes.txt", "one\ntwo\n");
  });

  after(async () => {
    await browser?.close();
    await server?.[Symbol.asyncDispose]();
    dir?.[Symbol.dispose]();
  });

  test("the launcher URL opens the welcome screen and hides the cookie", async () => {
    await page.goto(`${server.origin}/?token=${server.token}`);
    await see("Open Repository");
    assert.equal(await page.title(), "Git Client");
    assert.equal(
      await page.evaluate(() => (globalThis as any).document.cookie),
      "",
    );
  });

  test("a repository opens through the folder browser", async () => {
    await click("Open Repository");
    await see("Choose a folder");
    await fill("Manual path", repo.dir);
    await page.locator(".fb-actions .primary").click();
    await see("notes.txt");
    // The tab title is always "Git Client", never the open repository's name.
    assert.equal(await page.title(), "Git Client");
  });

  test("a diff and a binary file both render", async () => {
    await click("README.md, modified");
    await see("+changed");
    await click("logo.png, modified");
    await see("Binary file changed");
  });

  test("stage and commit from the page", async () => {
    await click("Stage README.md");
    await see("Staged README.md");
    await click("Stage notes.txt");
    await click("Stage logo.png");
    await see("3 files staged");
    await fill("Commit message", "From the browser");
    await click("Commit");
    await see("Committed.");
    assert.equal(
      repo.git("log", "--format=%s", "-1").trim(),
      "From the browser",
    );
    assert.deepEqual(repo.porcelain(), []);
  });

  test("stage all and unstage all work from the section headers", async () => {
    repo
      .write("README.md", "# Example\nchanged\nagain\n")
      .write("extra.txt", "extra\n");
    await page.reload();
    await see("extra.txt");
    await click("Stage all changes");
    await see("2 files staged");
    await click("Unstage all changes");
    await page.waitForFunction(
      () =>
        (globalThis as any).document.querySelector(
          'button[aria-label="Unstage all changes"]',
        )?.disabled === true,
    );
    assert.deepEqual(repo.porcelain().sort(), [" M README.md", "?? extra.txt"]);
  });

  test("the dashboard shows the server and stops it", async () => {
    // Last: it ends a server, and cookies are keyed by host and ignore the
    // port, so this one replaces the session of the server above.
    await using other = await Server.start();
    const [, value = ""] = other.cookie.split("=");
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

  test("no script errors and no CSP violations", () => {
    assert.deepEqual(problems, []);
  });
});
