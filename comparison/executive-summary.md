# Summary: Bun or ScriptC for Git Client?

**Use the ScriptC executable as the daily driver on the low-resource laptop.** It passes every test that applies to it — 175 of them, most run against the compiled binary — is ten times smaller, uses a quarter of the memory, starts in a third of the time, does fewer Git processes per refresh and is faster at the Git operations that take longest. Pin the version and build it through the CI workflow; that is the condition.

| Implementation     | Pros                                                                                                                                  | Cons                                                                                    | Overall assessment          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------- |
| **Original (Bun)** | One tool for everything, Hono works, builds in 2 seconds, runs on glibc 2.17                                                          | 43 MB file, 25 MiB idle, two Git processes per refresh, no exit when the browser closes | The reference; the fallback |
| **Port (ScriptC)** | 4.1 MB file, 5.7 MiB idle, one Git process per refresh, exits with the last tab, request limits, a dashboard that stops it, 175 tests | Experimental compiler whose runtime pack must be patched, no Hono, builds in 19 s       | **Use this one**            |

- **Function:** 140 HTTP, security and lifecycle tests, 13 browser tests in Chromium, 22 unit tests and a dual run of Node.js against native code — all pass on the shipped executable. The other 22 cases test port-only features and skip against the Bun build; nothing fails.
- **Security:** the same protections as the original plus a host and origin policy derived from configuration, 1 MiB body and 100-header limits, and 10 s / 30 s timeouts. 21 security tests. The new stop endpoint is behind the same cookie and the same Origin check, so a page the user did not open cannot kill the server.
- **Dashboard:** **Server** in the toolbar reports what the program is and what it is using — address, version, pid, uptime, memory, tabs, the open repository and the request limits — and stops it cleanly from the page. `/api/health` announces both features, so the same UI shows no button on the Bun build.
- **Speed:** a status of a 500-file repository takes 2.8 ms instead of 4.3, a commit 8.8 ms instead of 15.2, a push 26.7 ms instead of 30.8. Starting takes 3.9 ms instead of 10.6, and 15.4 ms instead of 55.9 with the program not yet in memory — which is what a spinning disk makes you wait for. Across 44 Git operations it is faster in 37 and slower in none.
- **Disk:** the port runs one `git status` per refresh where the original runs two, asks Git about one path when opening a diff instead of scanning the tree, and skips the status before a commit — 38 of the 44 operations use fewer Git processes.
- **Front end:** React stays. Measured here, 86% of the UI's JavaScript is React itself, but that is 218 kB of a 4.1 MB binary and 67 kB over a loopback socket; a rewrite would buy a 5% smaller file at the price of a second UI to keep in step. The reasoning and the numbers are in [the detailed report](detailed-report.md#react-or-something-smaller).
- **Risk:** ScriptC 0.6.0 calls itself experimental. Two faults were found here that no ScriptC tool reported — a memory leak and unanswered pipelined requests — and both are fixed and covered by tests. The pipelining fix is a patch to the runtime pack, which `bun run build` applies automatically and CI verifies.

What would change this: a ScriptC release that contains the pipelining fix (the patch could then go) or, in the other direction, a fault in the compiled binary that the tests cannot see.

- [Detailed report](detailed-report.md)
- [Test results](functional-test-results.md)
- [How it was measured](benchmark-methodology.md)
- [Installing on EndeavourOS](../scriptc-port/packaging/INSTALL.md)
