# Summary: Bun or ScriptC for Git Client?

**Keep the Bun version.** The ScriptC version works, but its advantages do not change daily use, and it depends on an experimental compiler.

| Implementation     | Pros                                                                            | Cons                                                                    | Overall assessment                 |
| ------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------- |
| **Original (Bun)** | One tool for everything, Hono works, builds in 2 seconds, runs on older systems | 43 MB file, 25 MiB of memory                                            | **Use this one**                   |
| **Port (ScriptC)** | 3.9 MB file, 6 MiB of memory, starts in half the time                           | Experimental compiler with an open fault, no Hono, builds in 19 seconds | Works, but not worth switching yet |

- **Function:** both pass all 108 tests, including 17 for security.
- **Speed:** a status takes 5 ms and a commit 15 ms in both, because Git does most of the work.
- **Risk:** while testing, I found a memory leak in the port that no ScriptC tool had reported. It is fixed. One fault in ScriptC's HTTP server remains; browsers do not trigger it.

Look at ScriptC again when it is no longer experimental and can compile Hono.

- [Detailed report](detailed-report.md)
- [Test results](functional-test-results.md)
- [How it was measured](benchmark-methodology.md)
