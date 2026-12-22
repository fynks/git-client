# Functional test results

Tested on 22 December 2026: the original (Bun 1.5.0) and the ScriptC build (0.6.0), both with the bug fixes listed below and as the finished executables they would ship as — not development builds. The Bun build has since been removed from the repository at the author's request; the measurements are from when both were here.

**Both versions pass every test that applies to them.** Twenty-two cases test features only the port has (the exit protocol, the dashboard, trusted hosts, its caching, its request limits) and skip when the suite is pointed at the Bun executable; nothing fails.

| Test suite                            | How it tests                                                                                   | Original (Bun)      | Port (ScriptC)                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------- | -------------------------------- |
| HTTP, security, lifecycle: `bun test` | Starts the executable and uses it over real HTTP, with real Git repositories and local remotes | 118 of 140, 22 skip | 140 of 140                       |
| Browser suite, `bun run test:browser` | Clicks through the React UI in Chromium 158                                                    | 11 of 13⁵           | 13 of 13                         |
| Unit tests, `bun run test:unit`       | Pure functions: Git output parsing, cookies, origins, status parsing                           | not applicable      | 22 of 22                         |
| Dual run, `bun run test:dual`         | Runs the unit tests in Node.js and as native code, then compares the reports                   | not applicable      | 22 of 22, same report both ways  |
| The original's own tests, `bun test`  | Calls the Hono app inside Bun                                                                  | 69 of 69            | cannot run, because it needs Bun |

The HTTP suite treats the program as a black box, so exactly the same tests ran against both executables.

⁵ Two browser cases need a feature the Bun build does not have — the exit protocol and the dashboard — and return early there; the eleven that apply pass.

## Required scenarios

Each scenario passed on both executables.

| Scenario                                      | Test                                                                                                                 |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Empty repository                              | empty repository without commits                                                                                     |
| Clean repository                              | clean repository                                                                                                     |
| Modified, untracked, staged and deleted files | modified, deleted, untracked and staged files; stage a deletion                                                      |
| Partially staged file                         | partially staged file appears in both sections with its own diff                                                     |
| Renamed file                                  | renamed file: staged as a rename, and both halves unstaged together                                                  |
| Binary file                                   | binary files: tracked and untracked                                                                                  |
| Large diff                                    | four tests for the line, byte and file-size limits; memory stays bounded while a huge diff is cut off                |
| First commit                                  | initial commit                                                                                                       |
| Later commit                                  | later commit contains only what is staged                                                                            |
| Missing Git                                   | the server runs and says so                                                                                          |
| Invalid repository                            | a directory that is not a repository; a path that does not exist                                                     |
| Missing remote                                | a repository without a remote; a remote that has disappeared                                                         |
| Unknown default branch on the remote          | push disabled until a fetch resolves it; never guesses `main`                                                        |
| Pull with uncommitted changes                 | pull is blocked by modified, staged and untracked files                                                              |
| Fetch, push, pull                             | 14 tests, including rejected pushes and diverged branches                                                            |
| Clone                                         | file, local path, http, https, git, ssh and SCP-style URLs                                                           |
| Invalid clone URL                             | refused before Git runs; URLs that look like options or commands cannot execute anything                             |
| Concurrent operations                         | parallel stage and unstage never collide; parallel reads; switching repositories waits                               |
| Dashboard                                     | the dashboard describes the server: address, pid, uptime, memory, tabs, limits, and the session it needs             |
| Stopping from the page                        | the page can stop the server: reply, exit code 0, lock removed; refused without the session or from a foreign Origin |
| Repeated launch                               | a second launch opens the first one; simultaneous launches leave one server                                          |
| Browser refresh                               | reloading keeps the session and the repository; the status refreshes on window focus                                 |
| Unauthenticated request                       | every endpoint except health needs the session cookie                                                                |
| Cross-origin change                           | mutations need this server's own Origin                                                                              |
| Malicious path                                | stage and diff cannot reach outside the repository; traversal never leaves the UI folder                             |

Beyond this list, the suite also covers hung Git processes, clients that disconnect, oversized bodies, memory use, shutdown with open connections, stale lock files and leftover processes.

## The cases added for this round

Each of these is a test that would fail on the state before the work, and each runs against the compiled executable.

| What had to be covered                    | Test(s)                                                                                                                                                                                                                                              | Where                           |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Host-header attacks                       | "a foreign name is refused, even with a session and a matching Origin"; "invalid HTTP is refused and the server keeps working" (Host with a port, a user part, a space, `127.0.0.1.evil.example`); "only the loopback interface accepts connections" | `security.ts`, `robustness.ts`  |
| Origin and Host combined                  | "mutations need this server's own Origin"; "the other loopback name is the same origin"; "a trusted proxy name is the origin it forwards"; "any name is accepted when the server is exposed on purpose"                                              | `security.ts`                   |
| Several requests on one connection        | six raw-TCP cases: three and ten in one packet, spaced apart, after an idle period, a body followed by others, and an unauthorised request in a batch                                                                                                | `pipelining.ts`                 |
| Oversized bodies                          | "a body over 1 MiB is refused with 413", "a body just under the limit is read", "the refusal names the limit in JSON", and "bodies above 128 MB are refused"                                                                                         | `limits.ts`, `robustness.ts`    |
| Slow and incomplete requests              | "a head that arrives too slowly is cut off", "too many header fields are refused", "an idle kept-alive connection is closed", "a client that disconnects mid-request is harmless"                                                                    | `limits.ts`, `robustness.ts`    |
| Browser close and reconnect               | "closing the last tab ends the server" (Chromium); "a request in the grace period keeps the server"; "a reload is covered by the grace period"                                                                                                       | `lifecycle.ts`, `browser/ui.ts` |
| Several tabs                              | "the server stays while another tab is open"; "announcing a tab needs the session"                                                                                                                                                                   | `lifecycle.ts`                  |
| Repeated startup                          | "GIT_CLIENT_PORT picks the port; one in use is a clean failure"; "stale and corrupt locks are replaced"; "the last repository is stored under XDG_CONFIG_HOME and reopened"; "a second launch defers to the first"                                   | `lifecycle.ts`                  |
| Memory over thousands of Git operations   | "memory does not grow with the number of Git calls": 3,000 more Git processes, memory may not grow                                                                                                                                                   | `robustness.ts`                 |
| Large static files, streamed              | "a large file is streamed at the client's pace, not buffered" (a 300 MiB file, read slowly); "the UI can be served from GIT_CLIENT_UI_DIR, large files included"                                                                                     | `robustness.ts`, `lifecycle.ts` |
| Hashed assets and `index.html`            | "the page and its assets are served with security headers": the hashed asset is `immutable` for a year, `index.html` is `no-cache`                                                                                                                   | `security.ts`                   |
| Graceful shutdown, no cut-off replies     | "the last tab leaving ends the server and its lock" (exit code 0, lock removed); "a request in the grace period keeps the server"                                                                                                                    | `lifecycle.ts`                  |
| One Git process per refresh, no tree scan | "a refresh on a repository with a remote is one Git process"; "a diff asks Git about that path, not the whole tree"; "a repository without a remote re-reads the remote list"                                                                        | `repository.ts`                 |

## A fault the tests had missed

Until the benchmark kept the port busy for 40 seconds, all its tests passed, yet it had a memory leak. Every Git process it started left 8 KB behind, and after 10,000 requests it used 232 MiB instead of 6.

The cause was a listener on Git's output that referred back to the process. In Node.js and Bun this is ordinary code, and the garbage collector cleans it up. ScriptC never frees such a loop, and none of its tools reported it. The port now drops the reference when the process ends, and a new test covers it. That test fails on the old build, where memory grows by 24 MiB, and passes on both current executables.

## The fault in ScriptC, and its fix

**Until this round, the port answered only the first of several requests sent on one connection.** The same source answers all of them in Node.js, so it was a fault in ScriptC 0.6.0's runtime pack, not in the port's code. Browsers reuse one connection and rarely pipeline, which is why the UI worked.

The fix is a patch to the runtime pack: one forward declaration and a call that restarts the parser when a response finishes, in `scr_http_conn_response_finished`. `scripts/runtime-patch.ts` applies it, verifies the source's SHA-256 before patching and the object's after, installs it into all eight affected variants, and does nothing on a second run. `scripts/build-server.ts` calls it before compiling, so the executable cannot be built without it, and a fresh `bun install` re-applies it (observed today: two variants rebuilt after reinstall).

The native executable now passes all six raw-TCP cases, which is the only evidence that counts. `native/README.md` has the details and how to remove the patch when a later ScriptC release contains the fix.

## Where the port behaves differently

None of these affects the UI. They came from sending unusual requests to both executables and comparing the answers.

**Deliberate hardening**

- **`Origin: https://127.0.0.1:<port>`** is refused: this server speaks plain HTTP, so a page with that origin is not this server. The original accepts it.
- **`Origin: http://localhost:<port>`** is accepted and treated as the same origin as `http://127.0.0.1:<port>`; the original refuses it. Both names reach the same loopback server on that port.
- **`GIT_CLIENT_TRUSTED_HOSTS`** exists only in the port, for a reverse proxy in front of it. The original has no such setting.

**Can matter to other clients**

- **Range requests for UI files:** the port sends the whole file (200); the original sends the requested part (206).
- **Bodies:** the port caps a JSON body at 1 MiB (413 above it); the original reads up to 128 MB.

**Cosmetic**

- A malformed Host header gives 400 instead of 403.
- Bare line feeds instead of CR LF give 400 instead of 505.
- After a DELETE body without a length, the port closes the connection or answers 400; the original answers 404.
- The port keeps the connection open after refusing `OPTIONS *`, after an HTTP/1.0 request that asks for keep-alive, and when a client sends only blank lines; the original closes it.
- HEAD replies carry no `content-length`.
- Charset is spelt `charset=utf-8`; the original writes `charset=UTF-8`.
- In the folder list, names that start with an emoji come last instead of first.
- If the port number is taken, the error text differs.

## Bugs found in both versions, now fixed

The port had inherited these from the original. Both versions got the same fixes, and tests that fail without them.

| Before                                                                                                        | Now                                                                                   |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A pull with diverged branches failed with `From <remote>`                                                     | The message says that the branch has diverged                                         |
| When Git timed out, the app went on waiting for Git's helper processes: a 5 s limit took 11 s                 | The helpers end together with Git                                                     |
| A file could not be unstaged before the first commit                                                          | It can                                                                                |
| A remote added in a terminal went unnoticed until the repository was opened again                             | The next refresh shows it                                                             |
| A failed clone showed `Cloning into '…'...`                                                                   | It shows the reason Git gives                                                         |
| After the open folder was deleted, staging a file reported "Git is not installed."                            | "The folder no longer exists."                                                        |
| A repository that belongs to another user was "Not a Git repository."                                         | The message names the owner as the reason, and Git's `safe.directory` setting         |
| A long diff was cut after 1,300 to 1,850 lines, although the note promises 2,000                              | It is cut after exactly 2,000                                                         |
| The folder and clone dialogs started at `/`                                                                   | They start in the home folder, or for a clone next to the open repository             |
| UI files with a hash in their name were sent as `no-cache`                                                    | The browser may keep them                                                             |
| A request for a foreign host name passed if it had a valid cookie, also a change with that name as its Origin | It is refused (403), except with `--dev` or when `GIT_CLIENT_HOST` is another address |
| The README said that every `/api/*` call needs the cookie                                                     | It names the exception, `/api/health`                                                 |

Three more were only in the original: a JSON body of `null` and the path `/%00` caused error 500, and a start on a port in use left a lock file behind.

## What was not tested

- **A real desktop.** Opening the browser and the native folder dialogs ran against stand-in `xdg-open`, `kdialog` and `zenity` programs.
- **Real remote servers.** Clone, fetch, pull and push used local servers for http, https and git, and an `ssh` stand-in that runs the remote side on the same machine.
- **Other systems.** Everything ran on one Debian 12 x64 virtual machine with Git 2.39.5, not on the EndeavourOS laptop this build targets.
- **Days of use.** The longest session was 40,000 mixed requests in one run; a week of daily use was not simulated.

## Run the tests

```sh
bun install --frozen-lockfile
bun run build
bun run test           # the rules, then the executable over real HTTP
bun run test:browser   # the real UI in Chromium
```

These are the commands of the tree as it is now: the suite was later cut to what earns its place (see below), so `test:ui`, `test:unit` and `test:dual` no longer exist. The counts in the table describe the run of 22 December 2026, before that cut.

Bun runs the build scripts and the tests; it is never the runtime of the server.

## Tests that were removed

The suite is meant to prove behaviour, not to be long. Three cases were deleted because another test already covered what they claimed: "ten requests in one packet get ten answers" (the same parser loop as the three-request case), "a batch after an idle connection is answered" (the same keep-alive reuse as the test that spaces requests out), and a unit test of a partially staged file (covered end to end against a real repository, with its diff, in the HTTP suite). Nothing was removed to make a number look better: the count went from 139 to 140 because three dashboard and shutdown cases were added and three were dropped.

## The suite after the simplification

The suite was then cut to the cases that prove something a change could plausibly break, in three files instead of twelve:

|            | Before                                          | After                               |
| ---------- | ----------------------------------------------- | ----------------------------------- |
| Test files | 12 (plus a harness and a dual-run script)       | 3 (plus a harness)                  |
| Test lines | 3,991                                           | 1,063                               |
| Cases      | 175 (140 HTTP, 13 browser, 22 unit, 22 dual)    | 34 (28 in `test`, 6 in the browser) |
| Runtime    | about 35 s for HTTP, 22 s for the dual run      | 0.7 s and 2 s                       |
| CI         | 17 steps, Node.js 26 installed for the dual run | 11 steps, Bun only                  |

The 22 dual-run cases went with the dual run itself: the same rules are covered by `test/unit.ts`, and running them a second time in Node.js proved the compiler, not the program. The 13 React render cases went because the browser suite renders the same components for real. The remaining browser cases are the six that need a browser to mean anything: the launcher exchange, opening a repository through the dialog, a text and a binary diff, stage and commit, the dashboard stopping the server, and no console or CSP errors along the way.
