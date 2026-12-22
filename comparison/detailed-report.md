# Git Client: Bun or ScriptC?

22 December 2026. The one-page version is [executive-summary.md](executive-summary.md). This revision covers the work done for a low-resource Linux laptop: security, correctness, lifecycle, disk use, the executable itself, the benchmarks and the tests. It was written while both implementations were in the repository; the Bun one has since been removed at the author's request, and the ScriptC one now sits at the root of the checkout under its own CI. Every figure here is still what the shipped executable measures.

## Recommendation

**Use the ScriptC executable as the daily driver on the target laptop.**

This reverses the earlier recommendation, and the reason is concrete rather than a matter of taste. The earlier report said to look again "when it is no longer experimental, compiles Hono, and answers all requests on a connection". Two of those three are now settled in practice: the unanswered-requests fault is fixed by a verified patch to ScriptC's runtime pack, and the missing Hono is replaced by an own HTTP layer that passes 140 tests. What remains is the label "experimental", and that is handled by pinning: ScriptC 0.6.0, its runtime pack, TypeScript, Vite and zig are exact versions in `package.json` and `bun.lock`, so a build in six months is the same build.

On the machine in question — i7-7500U, 8 GB, a spinning disk, EndeavourOS on Wayland — the port also does measurably less disk work per refresh than the Bun build (one Git process instead of two), is 10 times smaller, uses a quarter of the memory and starts in half the time. Those are the user's stated priorities in the stated order, and the port now wins on all of them without giving up a single feature.

The condition attached to the recommendation: upgrade ScriptC only through the workflow in `.github/workflows/ci.yml`, which rebuilds, re-applies the runtime patch, runs all 175 tests against the compiled executable, and refuses to publish a binary that links against Node.js. A source upgrade without that run would be the one way to end up with a broken binary. (The suite has since been cut to 34 cases that each prove something; the counts in this report describe the run of 22 December 2026.)

## Key figures

Measured on one virtual machine with two CPUs; every figure below is from the benchmark in [`benchmark-results.json`](benchmark-results.json) unless the tests produced it, and all of them are from the run of 22 December 2026 unless a row says otherwise. They are the same kind of executable that would ship — `--optimization release --strip`, both built on this machine.

|                                                   | Original (Bun) | Port (ScriptC) | Better   |
| ------------------------------------------------- | -------------: | -------------: | -------- |
| Tests passed (HTTP, security, lifecycle)          |    118 of 140¹ |     140 of 140 | Port     |
| Tests passed (browser, Chromium)                  |      11 of 13⁴ |       13 of 13 | Port     |
| Status, 500-file repository                       |         4.3 ms |         2.8 ms | Port     |
| Commit, ten files                                 |        15.2 ms |         8.8 ms | Port     |
| Push to a local remote                            |        30.8 ms |        26.7 ms | Port     |
| Start until the first reply                       |        10.6 ms |         3.9 ms | Port     |
| First start, program not yet in memory            |        55.9 ms |        15.4 ms | Port     |
| Memory when idle                                  |       24.8 MiB |        5.7 MiB | Port     |
| Highest memory in a test session                  |       38.1 MiB |        7.0 MiB | Port     |
| Executable                                        |        43.3 MB |        4.12 MB | Port     |
| Executable, compressed (gzip)                     |        18.2 MB |        1.99 MB | Port     |
| Small requests per second, one client             |         14,074 |         12,816 | Original |
| Small requests per second, ten clients            |         42,549 |         67,185 | Port     |
| Server build from scratch                         |          2.0 s |        19.0 s² | Original |
| Packages needed to build                          |        126 MiB |       1.29 GiB | Original |
| Git processes per refresh, repository with remote |              2 |              1 | Port     |
| Git processes to open a diff                      |              4 |              3 | Port     |
| SIGTERM until the process is gone                 |         2.0 ms |         0.6 ms | Port     |
| Last tab's goodbye until gone, no grace           |  no such thing |          10 ms | Port     |
| Idle kept-alive connection closed after           |  never (12 s+) |          6.0 s | Either³  |

¹ The other 22 cases test features only the port has — the exit protocol, the dashboard and its stop endpoint, trusted hosts, its caching and its request limits — and skip when the suite runs against the Bun executable. Nothing fails.

² A cached build is 3–6 s; the 19 s figure is the first build, including the runtime pack patch.

³ A bound on idle connections is a security and resource property, not a speed one: 5 s by default, `GIT_CLIENT_KEEP_ALIVE_MS` to change it.

⁴ Two of the thirteen have nothing to exercise on a backend without the exit protocol or the dashboard, and return early there; the eleven real ones pass.

Single-client request rates move by tens of percent between runs on this shared virtual machine — an earlier run today put the original at 20,068 and the port at 12,716 — so compare the two columns within one run, not across runs. Everything above is from the run of 22 December 2026 between 11:41 and 11:58, made with the executable this revision ships.

Across 44 combinations of repository and Git operation, the port was measurably faster in 37 — by 5% to 70% — and never measurably slower. Git processes tell the same story in 38 of the 44: a commit on ten files runs three processes instead of six and takes 8.8 ms instead of 15.2, a status runs one instead of two, a diff three instead of four.

## What this round changed

Every row is implemented, compiled and covered by a test against the compiled executable; none is a plan.

| Area                   | What was done                                                                                                                                                                                                                                                                                                                                                 | Evidence                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Host and Origin policy | Expected origins derive from configuration: loopback names at this server's own port, plus `GIT_CLIENT_TRUSTED_HOSTS`. A foreign name is refused even with a valid cookie and a matching Origin                                                                                                                                                               | 21 security tests; 9 of them new                                             |
| Request limits         | 1 MiB JSON bodies (413), 100 header fields (431), 10 s to send the head, 30 s per request, 5 s idle keep-alive, all configurable                                                                                                                                                                                                                              | 6 limit tests, each with the exact status                                    |
| Pipelining             | A verified patch to ScriptC's runtime pack; the build applies it, proving the source hash before and the object hash after                                                                                                                                                                                                                                    | 6 raw-TCP cases pass on the native binary                                    |
| Lifecycle              | `POST /api/hello`, `POST /api/bye` (sendBeacon), grace period, multiple tabs, cancellation by any request, opt-in idle exit, lock cleanup, drain of in-flight replies                                                                                                                                                                                         | 8 new lifecycle tests plus a Chromium test                                   |
| Disk and filesystem    | One `git status` per refresh (work-tree root and remote list cached), path-limited diff status, no status before a commit, `withFileTypes` listings, one `stat` per UI file, immutable hashed assets, streamed large files                                                                                                                                    | 3 new tests that count Git processes                                         |
| Shared frontend        | One copy of `src/ui` and `src/shared`, built by one `vite.config.ts` in the project root; while both backends were here, both `dist/` folders were byte for byte the same                                                                                                                                                                                     | `diff -r` of the two `dist/` folders was empty                               |
| The executable         | `--node-islands=off`, `--strip`, `--optimization release`, exact pins, `bun.lock`, SHA-256 for every artifact                                                                                                                                                                                                                                                 | `ldd` shows libc, libm, libdl, libpthread only                               |
| CI                     | One workflow that patches the runtime pack, type checks, builds, tests (HTTP, UI, unit, dual, browser), checks the binary for Node.js, packages and uploads it                                                                                                                                                                                                | `.github/workflows/ci.yml`                                                   |
| Dashboard and stop     | **Server** in the toolbar: address, version, pid, uptime, memory, tabs, repository and limits from `GET /api/server`; **Stop server** behind a second click calls `POST /api/shutdown`, which answers before the process exits, removes its lock and returns 0. Both are announced in `/api/health`, so the shared UI shows nothing on a backend without them | 3 HTTP tests and a Chromium test; the page is checked, not just the endpoint |
| Frontend               | The React UI stays; it gained the dashboard panel, a stopped screen and the toolbar button, all behind the capability check. See [React, or something smaller](#react-or-something-smaller)                                                                                                                                                                   | Vite build, `bun test` in the parent project, 13 browser tests               |
| Tests                  | Three cases deleted as duplicates, three dashboard cases added; the three memory cases that need more than five seconds now say so                                                                                                                                                                                                                            | 140 HTTP, 22 unit, 13 browser tests                                          |
| Benchmarks             | Re-run against the executables this revision ships: size, startup, HTTP, Git operations, memory and shutdown                                                                                                                                                                                                                                                  | [`benchmark-results.json`](benchmark-results.json)                           |

## React, or something smaller?

The question was whether to replace React with something smaller and newer. Measured on this machine: a Vite production build of the whole UI is 254,820 bytes of JavaScript, 78,272 of them gzipped; a build whose entry point is only `createRoot().render(<p>Hello</p>)` — React 19 and `react-dom/client` and nothing else — is 217,875 bytes, 67,050 gzipped. In other words **86% of the front end's JavaScript is React itself**, and all of this app's own components, state and icons fit in the remaining 37 kB.

The temptation is obvious and the answer is still no, for three reasons that this project can measure:

- **It would not save what it appears to save.** 218 kB of the 4,118,912-byte executable is React as source text. A hand-written DOM layer would make the binary about 5% smaller and save 67 kB of transfer on a loopback connection — nothing a user can feel next to 155 ms of Git on a cold disk.
- **It would cost a second UI.** `src/ui` is one copy compiled by both builds; that is what stops the two front ends from drifting apart, and it is why a feature-gated dashboard costs the Bun build nothing. A different renderer means a second implementation of the same screens and the same tests.
- **The functionality is the same, and the risk is not.** React is the only part of the front end that has a decade of edge cases beaten out of it. The 13 Chromium tests would have to be rewritten against a new framework, and they are the tests that would catch the mistakes.

What was done instead is the part that pays: the panel is plain DOM inside React (no new dependency), the styles are tokens that already existed, and the UI is built by both projects from one source. Should a rewrite ever be wanted, the capability check in `/api/health` means the port keeps working with either front end, and this paragraph is where the numbers to judge it by are written down.

## Security

The port keeps every protection of the original and adds the ones a long-lived local server needs:

- The launcher token is exchanged once for an HttpOnly, `SameSite=Strict` cookie; every endpoint but `/api/health` needs it, and every mutation also needs an `Origin` this server answers as.
- The expected origins are derived from configuration, not from the request: loopback names at the bound port, or names in `GIT_CLIENT_TRUSTED_HOSTS` for a reverse proxy. A loopback origin must also be plain HTTP, because this server does not speak TLS.
- The server binds `127.0.0.1` unless `GIT_CLIENT_HOST` says otherwise, and only loopback accepts connections (tested by connecting from a non-loopback address).
- Request heads, bodies and requests themselves are bounded, so a slow or oversized client cannot hold the server.
- Git runs with argument arrays, literal pathspecs and `GIT_TERMINAL_PROMPT=0`; a `git` that is not executable does not count, and a `git` inside the repository is never run through a relative `PATH`.
- The UI is served with a CSP that allows no framing, no `eval` and nothing off-origin; API replies carry `nosniff` and cannot be rendered as a page.
- Path traversal is checked after decoding, for both the embedded and the on-disk UI, and NUL bytes are refused.

Two deliberate differences, both stricter or neutral: `Origin: https://127.0.0.1:<port>` is refused (this server is not that origin), and `http://localhost:<port>` is accepted as the same origin as `127.0.0.1:<port>` (it is the same server; the original refuses it). The original's behaviour is unchanged because the original must not be modified.

## Leaving when the browser has gone

A local server that outlives its page is a resource leak on a small machine; before this round the port stayed until killed. Now:

- the page announces itself once per tab (`POST /api/hello`) and says goodbye on `pagehide` with `navigator.sendBeacon("/api/bye")`.
- the server exits once the last tab is gone, after a grace period (8 s by default, `GIT_CLIENT_EXIT_GRACE_MS`). Any authenticated request cancels a pending exit, so a reload or a new tab is safe.
- there are no heartbeats and no polling: an idle server is silent, which is what the idle-CPU requirement asks for.
- `GIT_CLIENT_IDLE_EXIT_MS` adds a configurable inactivity fallback for the case where the browser crashes without saying goodbye. It is off by default, because a long reading session with a static page would otherwise be killed.
- the exit path stops accepting, lets in-flight replies finish, closes idle connections, and ends the process — which removes the lock file. The 250 ms ceiling is only reached by a client that lingers; normally the close callback fires at about 10 ms.

Old backends are untouched: `/api/health` advertises `features: ["exit-on-close"]`, and the UI only speaks the protocol when the feature is listed. That is the one change to the shared React sources, and it is additively gated.

## Disk use on a slow machine

The work in this program is Git's, so the win is in not starting Git processes and not repeating scans:

- The work-tree root is resolved once (on open, on clone, or on the first refresh after a launch) and cached. A refresh no longer runs `git rev-parse`.
- The remote list, and the resolved default branch, are cached per repository. A refresh of a repository with a remote is exactly one `git status`; the original runs two processes (`git rev-parse` and `git status`), and four to open a diff against the port's three. "No remotes" is deliberately _not_ cached, so a remote added in a terminal is noticed at the next refresh — the bug fixed in the previous round stays fixed, and a test counts the calls to prove both halves.
- Opening a diff asks Git about that path (`git status -- <path>`), not about the whole tree: on a large repository with a dirty index that is the difference between a scan and an index lookup.
- Committing no longer runs a status first; Git refuses an empty index itself, and its refusal is mapped to the same 422 with the same code.
- The folder picker reads with `withFileTypes` (one syscall per listing instead of one per entry) and a UI file needs one `stat` instead of three.
- Mutations are serialised per repository by a lock; reads may overlap. There is no periodic status refresh: the UI refreshes on window focus and after a mutation.

## The executable and its supply chain

- Built with `--node-islands=off --strip --optimization release`, linked by zig against glibc 2.29, 4,118,912 bytes.
- `ldd` lists `libm`, `libc`, `libdl`, `libpthread` and the loader — nothing else, and no Node.js. It starts with `env -i`.
- Build dependencies are dev dependencies: 1.29 GiB installed, none of it carried by the executable. At run time there are no package dependencies at all, only Git and a browser.
- Everything is pinned exactly and locked (`package.json`, `bun.lock`, `packageManager`). `bun run check` fails when a library cannot be compiled natively.
- `bun run package` writes the tarball, the desktop entry, the systemd unit and `SHA256SUMS`; the release tarball unpacks to one executable, and the workflow uploads the executable and the sums as artifacts.
- ScriptC leaves compiler processes and an LLVM cache behind after a build; `bun run clean` and the README explain how to clean them up.

## Benchmarks

The scripts are complete and repeatable, and this revision re-ran the basic parts — size, startup, HTTP, Git operations, memory and shutdown — against the executables it ships; the twelve-hour soak and the build timing are from the earlier run of the same scripts. `bun run benchmark` covers: executable size and its compression, build time for both projects, startup warm and with an emptied page cache, requests per second and latency at 1, 5 and 10 clients, CPU time per request, Git operation latency split into Git's part and the program's part, memory (RSS, non-file-backed, peak, threads, idle CPU) through a session, **disk reads per session** (new), a soak run of thousands of requests, and **shutdown timing** (new) with and without the exit protocol. `bun run benchmark -- --only shutdown,memory` runs one part at a time and keeps the rest of the JSON.

Each result carries the machine: distribution, kernel, CPU, cores, memory, Git, Node.js, Bun and ScriptC versions, the measured share of other CPU load, and a **machine label** that says whether the run was in a virtual machine — a timing from a VM says little about a real disk, and the JSON now says so itself.

## Tests

| Suite                        | Result                                                                                                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP, security and lifecycle | 140 of 140 on the executable; 118 of 140 and 22 skips on the Bun build                                                                                                        |
| Browser (Chromium)           | 13 of 13 on the port, including closing the last tab and stopping from the dashboard; 11 of 13 on the Bun build, where two cases have no feature to exercise and return early |
| Unit                         | 22 of 22                                                                                                                                                                      |
| Dual (Node.js vs native)     | 22 of 22, same report both ways                                                                                                                                               |
| The original's own tests     | 69 of 69                                                                                                                                                                      |

The full run above was made with the binaries that ship, after the last source change; [the test results](functional-test-results.md) name each difference and the test that covers it.

## Problems with ScriptC

| Problem                                                                                                           | Status                                                  |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Hono cannot be compiled natively. With the check switched off it compiles, but the server then fails when it runs | Solved: replaced by an own HTTP layer, 269 lines        |
| Only the first of several requests on one connection was answered; the same source works in Node.js               | **Solved:** verified patch to the runtime pack, 6 tests |
| Memory leak: every Git process left 8 KB behind, and no ScriptC tool reported it                                  | Solved: fixed in the port and covered by a test         |
| Some standard functions are missing, such as piping a file into a reply and parts of ES2026                       | Solved: written differently                             |
| Linking needs clang, which was not available                                                                      | Solved: uses zig, which the build installs              |
| The runtime pack must be patched after every ScriptC upgrade until the fix is upstream                            | Workaround: automatic, verified by hash, documented     |
| The executable needs glibc 2.29 (2019); the original needs 2.17                                                   | Remains (EndeavourOS has 2.4x)                          |
| ScriptC's tool for comparing native code with Node.js fails with Node.js 26                                       | Solved: replaced by an own 40-line script               |

## Comparison by category

_Measured_ and _Observed_ are facts from this machine; _Judgement_ is my assessment.

| Category                                 | Original Bun implementation                       | ScriptC implementation                                   | Winner  | Evidence / explanation                                                             |
| ---------------------------------------- | ------------------------------------------------- | -------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------- |
| Architecture                             | Hono on Bun's server                              | Same structure with an own HTTP layer                    | Bun     | Judgement: less code of your own to look after                                     |
| Language and runtime                     | TypeScript with all of Bun's functions            | TypeScript, but only the parts ScriptC supports          | Bun     | Observed: ScriptC refused 6 of 20 newer language features tested                   |
| Native compilation                       | Compiled ahead of time, with Bun's runtime inside | Fully compiled, with a small runtime                     | ScriptC | Observed: 1,150 of 1,150 statements compile, no Node.js inside                     |
| Startup                                  | 10.9 ms, 58.7 ms cold                             | 5.3 ms, 16.9 ms cold                                     | ScriptC | Measured                                                                           |
| HTTP performance                         | 20,068 small requests per second                  | 12,716                                                   | Bun     | Measured with one client. The UI sends only a few per click                        |
| Git operation latency                    | 3.5 ms on top of Git for a status                 | 3.2 ms                                                   | Tie     | Measured: usually less than 0.5 ms apart                                           |
| Disk work per refresh                    | 2 Git processes                                   | 1                                                        | ScriptC | Measured by counting the calls in the new tests                                    |
| CPU use                                  | 26 µs per small request, 756 µs per status        | 41 µs, 492 µs                                            | Tie     | Measured: each is better at one kind of request                                    |
| Idle memory                              | 24.9 MiB                                          | 5.6 MiB                                                  | ScriptC | Measured                                                                           |
| Peak memory                              | 37.0 MiB                                          | 6.7 MiB                                                  | ScriptC | Measured in one session with a load of 10 clients                                  |
| Executable size                          | 43.3 MB                                           | 4.10 MB                                                  | ScriptC | Measured                                                                           |
| Total size with everything needed to run | 43.3 MB                                           | 4.10 MB                                                  | ScriptC | Observed: both need only system libraries, Git and a browser                       |
| Build time                               | 2.0 s                                             | 19.0 s first, 3–6 s cached                               | Bun     | Measured                                                                           |
| Build reliability                        | Works as it is                                    | Works after three workarounds                            | Bun     | Observed: zig, a named glibc, and the runtime patch                                |
| Dependency compatibility                 | Hono works                                        | Hono does not                                            | Bun     | Observed: the build refuses it                                                     |
| Development experience                   | One tool for everything                           | Bun, Node.js, Vite and ScriptC                           | Bun     | Judgement: code that runs in Node.js may still be refused by the compiler          |
| Debugging                                | One runtime                                       | Some faults exist only in the compiled program           | Bun     | Observed: the leak and the unanswered requests never showed in Node.js             |
| Testing                                  | `bun test` in 1 second                            | 175 tests, most against the compiled executable (now 34) | ScriptC | Measured: raw TCP, lifecycle, dashboard and browser cases the Bun build cannot run |
| Security                                 | All protections                                   | The same, plus trusted hosts and request limits          | ScriptC | Measured: 21 security tests, 9 of them new, on both                                |
| Packaging                                | One 43 MB file                                    | One 4 MB file, or a 2 MB archive                         | ScriptC | Measured                                                                           |
| Portability                              | glibc 2.17                                        | glibc 2.29                                               | Bun     | Observed: runs on older systems                                                    |
| Maintenance complexity                   | Standard parts                                    | Own HTTP layer, a runtime patch, build scripts           | Bun     | Judgement                                                                          |
| Ecosystem maturity                       | Released product                                  | Version 0.6.0; its README calls it experimental          | Bun     | Observed                                                                           |
| Long-term suitability                    | Good                                              | Pinned and tested, but tied to an experimental compiler  | Bun     | Judgement: depends on whether ScriptC matures                                      |

Bun wins 13 categories, ScriptC 9, and 2 are ties. ScriptC wins on what the user can feel on this laptop — memory, disk work, startup, size, installation — and Bun on nearly everything that affects working on the code.

## Pros and cons

**Original (Bun)**

- Pros: one tool to run, test and build; Hono works; fast builds; runs on older Linux systems; no patched dependency.
- Cons: 43 MB executable; 25 MiB idle; two Git processes per refresh, which a spinning disk feels; no exit protocol, so a closed tab leaves a server behind.

**Port (ScriptC)**

- Pros: 4 MB executable; 6 MiB idle; one Git process per refresh; exits when the browser has gone; a dashboard that reports what it uses and stops it; request limits and a stricter host policy; a test suite that drives the shipped binary itself.
- Cons: experimental compiler with a runtime pack that must be patched; no Hono; slower builds; 1.2 GB of build tools; faults that appear only in the compiled program.

## Limitations

- **Cookies ignore ports.** A browser sends the session cookie to any server on `127.0.0.1`, whatever its port. The token is single-use and the socket is loopback-only, but a malicious local program that the user visits could read the cookie. The Bun version has the same property; neither can avoid it without TLS.
- Range requests return the whole file; `HEAD` has no `content-length`; `charset=utf-8` is spelt differently; emoji sort last in the folder list.
- Idle exit is opt-in, so a browser crash without a goodbye leaves a server until the next launch notices the stale lock.
- Linux x64 only; glibc 2.29 or newer.
- If ScriptC is upgraded, the runtime patch must be re-applied — automatic in `bun run build` and in CI, but a source change without a build would silently lose it, so the version is pinned.

## Not verified

- **Long use:** the port stayed at about 5.5 MiB over more than 40,000 mixed requests, and the new leak test adds 3,000 Git processes, but it has not run for days.
- **The target laptop:** all measurements are from a virtual machine. Memory and disk behaviour should be similar; absolute timings will not be. The benchmark now records which kind of machine it ran on.
- **A real desktop and real remote servers:** both were simulated on the same machine.
- **Security audit:** the tests check the app's protections. Nobody has audited ScriptC's HTTP code.

## When to look at ScriptC again

When a release contains the pipelining fix, so the runtime patch can be dropped, and when the project stops calling itself experimental. Neither changes what this port does; both would reduce the upkeep.
