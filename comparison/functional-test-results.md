# Functional test results

Tested on 22 December 2026: the original at commit `9512fae` (Bun 1.5.0) and the port in `scriptc-port/` (ScriptC 0.6.0). Both were tested as the finished executables they would ship as.

**Both versions pass every test. No test was skipped.**

| Test suite                           | How it tests                                                                                   | Original (Bun) | Port (ScriptC)                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- | -------------- | -------------------------------- |
| HTTP suite, `npm test`               | Starts the executable and uses it over real HTTP, with real Git repositories and local remotes | 108 of 108     | 108 of 108                       |
| Browser suite, `test/browser/ui.ts`  | Clicks through the React UI in Chromium 158                                                    | 11 of 11       | 11 of 11                         |
| Dual-run, `npm run test:dual`        | Runs the port's unit tests in Node.js and as native code, then compares the reports            | not applicable | 20 of 20, same report both ways  |
| The original's own tests, `bun test` | Calls the Hono app inside Bun                                                                  | 58 of 58       | cannot run, because it needs Bun |

The HTTP suite treats the program as a black box, so exactly the same tests ran against both executables.

## Required scenarios

Each scenario passed on both executables.

| Scenario                                      | Test                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Empty repository                              | empty repository without commits                                                                      |
| Clean repository                              | clean repository                                                                                      |
| Modified, untracked, staged and deleted files | modified, deleted, untracked and staged files; stage a deletion                                       |
| Partially staged file                         | partially staged file appears in both sections with its own diff                                      |
| Renamed file                                  | renamed file: staged as a rename, and both halves unstaged together                                   |
| Binary file                                   | binary files: tracked and untracked                                                                   |
| Large diff                                    | four tests for the line, byte and file-size limits; memory stays bounded while a huge diff is cut off |
| First commit                                  | initial commit                                                                                        |
| Later commit                                  | later commit contains only what is staged                                                             |
| Missing Git                                   | the server runs and says so                                                                           |
| Invalid repository                            | a directory that is not a repository; a path that does not exist                                      |
| Missing remote                                | a repository without a remote; a remote that has disappeared                                          |
| Unknown default branch on the remote          | push disabled until a fetch resolves it; never guesses `main`                                         |
| Pull with uncommitted changes                 | pull is blocked by modified, staged and untracked files                                               |
| Fetch, push, pull                             | 14 tests, including rejected pushes and diverged branches                                             |
| Clone                                         | file, local path, http, https, git, ssh and SCP-style URLs                                            |
| Invalid clone URL                             | refused before Git runs; URLs that look like options or commands cannot execute anything              |
| Concurrent operations                         | parallel stage and unstage never collide; parallel reads; switching repositories waits                |
| Repeated launch                               | a second launch opens the first one; simultaneous launches leave one server                           |
| Browser refresh                               | reloading keeps the session and the repository; the status refreshes on window focus                  |
| Unauthenticated request                       | every endpoint except health needs the session cookie                                                 |
| Cross-origin change                           | mutations need this server's own Origin                                                               |
| Malicious path                                | stage and diff cannot reach outside the repository; traversal never leaves the UI folder              |

Beyond this list, the suite also covers hung Git processes, clients that disconnect, bodies above 128 MB, memory use, shutdown with open connections, stale lock files and leftover processes.

## A fault that the tests had missed

Until the benchmark kept the port busy for 40 seconds, all its tests passed, yet it had a memory leak. Every Git process it started left 8 KB behind, and after 10,000 requests it used 232 MiB instead of 6.

The cause was a listener on Git's output that referred back to the process. In Node.js and Bun this is ordinary code, and the garbage collector cleans it up. ScriptC never frees such a loop, and none of its tools reported it. The port now drops the reference when the process ends, and a new test covers it. That test fails on the old build, where memory grows by 24 MiB, and passes on both current executables.

## Where the port behaves differently

None of these affects the UI. They came from sending unusual requests to both executables and comparing the answers.

**Can matter to other clients**

- **Several requests sent at once on one connection:** the port answers only the first; the original answers all. This is a fault in ScriptC 0.6.0's HTTP server, not in the port's code: the same source answers all of them in Node.js. Browsers do not send requests this way.
- **Range requests for UI files:** the port sends the whole file (200); the original sends the requested part (206).

**Cosmetic**

- `/%00` returns the start page instead of error 500, a malformed Host header gives 400 instead of 200, and a JSON body of `null` gives 422 instead of 500.
- Bare line feeds instead of CR LF give 400 instead of 505.
- After a DELETE body without a length, the port closes the connection or answers 400; the original answers 404.
- The port keeps the connection open after refusing `OPTIONS *`, after an HTTP/1.0 request that asks for keep-alive, and when a client sends only blank lines; the original closes it.
- HEAD replies also carry `content-length`, and replies carry `Connection: keep-alive`.
- In the folder list, names that start with an emoji come last instead of first.
- If the port number is taken, the error text differs, and the port leaves no lock file behind (the original does).

## Problems found in both versions

The port keeps these on purpose, because it is meant to behave like the original. They are worth fixing in the original:

- **Diverged branches:** with Git 2.39.5, a pull that cannot fast-forward shows `Git operation failed (pull): From <remote>` instead of the intended message, because the code does not recognise Git's wording. The pull is still correctly refused.
- **Deleted repository:** staging a file after the open repository was deleted reports "Git is not installed."
- **README:** it says every `/api/*` call needs the cookie, but `/api/health` does not.
- **Caching:** UI files with a hash in their name are sent as `no-cache`. The rule expects `.<hash>.`, but Vite writes `index-<hash>.js`.
- **Host header:** there is no list of allowed hosts. A request whose Host and Origin both name another site passes if it has a valid cookie.

## What was not tested

- **A real desktop.** Opening the browser and the native folder dialogs ran against stand-in `xdg-open`, `kdialog` and `zenity` programs.
- **Real remote servers.** Clone, fetch, pull and push used local servers for http, https and git, and an `ssh` stand-in that runs the remote side on the same machine.
- **Other systems.** Everything ran on one Debian 12 x64 virtual machine with Git 2.39.5.

## Run the tests

```sh
cd scriptc-port
npm ci
npm run build
npm test                # the port
npm run test:dual       # unit tests in Node.js and native
npm run test:original   # the original; build it first with
                        # `bun run build && bun run build:server` in the repository root
```

The browser suite needs Chromium and is described in `scriptc-port/README.md`.
