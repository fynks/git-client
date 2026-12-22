# Summary: Bun or ScriptC for Git Client?

**Use the ScriptC executable as the daily driver on the low-resource laptop.** It passes every test that applies to it — 174 of them, run against the compiled binary — is ten times smaller, uses a quarter of the memory, starts in half the time and does half the disk work per refresh. Pin the version and build it through the CI workflow; that is the condition.

| Implementation     | Pros                                                                                                       | Cons                                                                                     | Overall assessment       |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------ |
| **Original (Bun)** | One tool for everything, Hono works, builds in 2 seconds, runs on glibc 2.17                                | 43 MB file, 25 MiB idle, two Git processes per refresh, no exit when the browser closes   | The reference; the fallback |
| **Port (ScriptC)** | 4 MB file, 6 MiB idle, one Git process per refresh, exits with the last tab, request limits, 174 tests       | Experimental compiler whose runtime pack must be patched, no Hono, builds in 19 s         | **Use this one**         |

- **Function:** 139 HTTP, security and lifecycle tests, 12 browser tests in Chromium, 23 unit tests and a dual run of Node.js against native code — all pass on the shipped executable. The other 19 cases test port-only features and skip against the Bun build; nothing fails.
- **Security:** the same protections as the original plus a host and origin policy derived from configuration, 1 MiB body and 100-header limits, and 10 s / 30 s timeouts. 21 security tests.
- **Speed:** a status takes 5 ms and a commit 15 ms in both, because Git does the work. The port starts in 5.3 ms instead of 10.9 ms, and 16.9 ms instead of 58.7 ms with the program not yet in memory — which is what a spinning disk makes you wait for.
- **Disk:** the port runs one `git status` per refresh where the original runs two, and asks Git about one path when opening a diff instead of scanning the tree.
- **Risk:** ScriptC 0.6.0 calls itself experimental. Two faults were found here that no ScriptC tool reported — a memory leak and unanswered pipelined requests — and both are fixed and covered by tests. The pipelining fix is a patch to the runtime pack, which `bun run build` applies automatically and CI verifies.

What would change this: a ScriptC release that contains the pipelining fix (the patch could then go) or, in the other direction, a fault in the compiled binary that the tests cannot see.

- [Detailed report](detailed-report.md)
- [Test results](functional-test-results.md)
- [How it was measured](benchmark-methodology.md)
- [Installing on EndeavourOS](../scriptc-port/packaging/INSTALL.md)
