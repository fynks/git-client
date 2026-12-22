# Git Client: Bun or ScriptC?

22 December 2026. The one-page version is [executive-summary.md](executive-summary.md).

## Recommendation

**Keep the Bun version.**

The ScriptC version works and passes the same tests. It is 11 times smaller and uses about a quarter of the memory. But in daily use you would not notice a difference: Git does most of the work, and it takes equally long in both.

In exchange, you would depend on an experimental compiler. It cannot compile Hono, builds take longer, and it caused a memory leak that no tool reported.

## Key figures

|                                        | Original (Bun) | Port (ScriptC) | Better           |
| -------------------------------------- | -------------: | -------------: | ---------------- |
| Tests passed                           |     108 of 108 |     108 of 108 | Same             |
| Status, 500-file repository            |         5.3 ms |         4.9 ms | Same in practice |
| Stage a file                           |         7.5 ms |         7.2 ms | Same in practice |
| Commit                                 |        15.5 ms |        15.2 ms | Same in practice |
| Push to a local remote                 |        29.4 ms |        29.5 ms | Same             |
| Start until the first reply            |        10.9 ms |         5.3 ms | Port             |
| First start, program not yet in memory |        58.7 ms |        16.9 ms | Port             |
| Memory when idle                       |       24.9 MiB |        5.6 MiB | Port             |
| Highest memory in a test session       |       37.0 MiB |        6.7 MiB | Port             |
| Executable                             |        43.3 MB |         3.9 MB | Port             |
| Executable, compressed                 |        18.7 MB |         2.0 MB | Port             |
| Small requests per second, one client  |         20,068 |         12,716 | Original         |
| Server build from scratch              |          2.0 s |         19.0 s | Original         |
| Server build after changing one line   |          1.2 s |          2.7 s | Original         |
| Packages needed to build               |         133 MB |       1,235 MB | Original         |

Across 44 combinations of repository and Git operation, the port was measurably faster in 12, by 2 to 7%, and never measurably slower. In milliseconds that is at most 2.4, and usually less than 0.5.

All numbers come from one small virtual machine with two CPUs. Memory and build figures are from a single short run. [How it was measured](benchmark-methodology.md)

## What was built

Both versions have the same features, API, security rules and React UI. The UI files in both executables are byte for byte the same.

- **Kept unchanged:** the UI, the status parser, the preferences and the shared types.
- **Adapted:** the other seven server files, mainly where they used Bun's own functions.
- **New:** a 216-line HTTP layer instead of Hono, a program lookup, and a script that puts the UI into the executable.

The port is a real native program. All 967 statements compile to machine code, it contains no Node.js, and it runs on a system without Node.js. Node.js is only needed to build it.

## Problems with ScriptC

| Problem                                                                                                            | Status                                           |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Hono cannot be compiled natively. With the check switched off it compiles, but the server then fails when it runs  | Solved: replaced by an own HTTP layer            |
| Memory leak: every Git process left 8 KB behind, and no ScriptC tool reported it                                   | Solved: fixed in the port and covered by a test  |
| If several requests arrive at once on one connection, only the first is answered. The same source works in Node.js | **Open.** Browsers do not send requests this way |
| Some standard functions are missing, such as piping a file into a reply and parts of ES2026                        | Solved: written differently                      |
| Linking needs clang, which was not available                                                                       | Solved: uses zig, which npm installs             |
| The executable needs glibc 2.29 (2019); the original needs 2.17                                                    | Remains                                          |
| ScriptC's tool for comparing native code with Node.js fails with Node.js 26                                        | Solved: replaced by an own script                |

## Comparison by category

Each explanation starts with its kind of evidence. _Measured_ and _Observed_ are facts from this machine; _Judgement_ is my assessment.

| Category                                 | Original Bun implementation                       | ScriptC implementation                          | Winner  | Evidence / explanation                                                    |
| ---------------------------------------- | ------------------------------------------------- | ----------------------------------------------- | ------- | ------------------------------------------------------------------------- |
| Architecture                             | Hono on Bun's server                              | Same structure with an own HTTP layer           | Bun     | Judgement: less code of your own to look after                            |
| Language and runtime                     | TypeScript with all of Bun's functions            | TypeScript, but only the parts ScriptC supports | Bun     | Observed: ScriptC refused 6 of 20 newer language features tested          |
| Native compilation                       | Compiled ahead of time, with Bun's runtime inside | Fully compiled, with a small runtime            | ScriptC | Observed: 967 of 967 statements compiled, no Node.js inside               |
| Startup                                  | 10.9 ms, 58.7 ms cold                             | 5.3 ms, 16.9 ms cold                            | ScriptC | Measured, but too short to notice either way                              |
| HTTP performance                         | 20,068 small requests per second                  | 12,716                                          | Bun     | Measured with one client. The UI sends only a few per click               |
| Git operation overhead                   | 3.5 ms on top of Git for a status                 | 3.2 ms                                          | Tie     | Measured: usually less than 0.5 ms apart                                  |
| CPU use                                  | 26 µs per small request, 756 µs per status        | 41 µs, 492 µs                                   | Tie     | Measured: each is better at one kind of request                           |
| Idle memory                              | 24.9 MiB                                          | 5.6 MiB                                         | ScriptC | Measured                                                                  |
| Peak memory                              | 37.0 MiB                                          | 6.7 MiB                                         | ScriptC | Measured in one session with a load of 10 clients                         |
| Executable size                          | 43.3 MB                                           | 3.9 MB                                          | ScriptC | Measured                                                                  |
| Total size with everything needed to run | 43.3 MB                                           | 3.9 MB                                          | ScriptC | Observed: both need only system libraries, Git and a browser              |
| Build time                               | 2.0 s                                             | 19.0 s                                          | Bun     | Measured from scratch; 1.2 s and 2.7 s after a small change               |
| Build reliability                        | Works as it is                                    | Works after two workarounds                     | Bun     | Observed: another linker and a named glibc version were needed            |
| Dependency compatibility                 | Hono works                                        | Hono does not                                   | Bun     | Observed: the build refuses it                                            |
| Development experience                   | One tool for everything                           | Node.js, npm, Vite and ScriptC                  | Bun     | Judgement: code that runs in Node.js may still be refused by the compiler |
| Debugging                                | One runtime                                       | Some faults exist only in the compiled program  | Bun     | Observed: the leak and the unanswered requests never showed in Node.js    |
| Testing                                  | `bun test` in 1 second                            | Tests in Node.js and as native code             | Tie     | Measured: the HTTP tests work for both                                    |
| Security                                 | All protections                                   | The same protections                            | Tie     | Measured: the same 17 security tests pass on both                         |
| Packaging                                | One 43 MB file                                    | One 3.9 MB file, or a 1.9 MB archive            | ScriptC | Measured                                                                  |
| Portability                              | glibc 2.17                                        | glibc 2.29                                      | Bun     | Observed: runs on older systems                                           |
| Maintenance complexity                   | Standard parts                                    | Own HTTP layer, build scripts and workarounds   | Bun     | Judgement                                                                 |
| Ecosystem maturity                       | Released product                                  | Version 0.6.0; its README calls it experimental | Bun     | Observed                                                                  |
| Long-term suitability                    | Good                                              | Uncertain                                       | Bun     | Judgement: depends on whether ScriptC matures                             |

Bun wins 12 categories, ScriptC 7, and 4 are ties. ScriptC wins on size, memory and startup; Bun wins on nearly everything that affects working on the code.

## Pros and cons

**Original (Bun)**

- Pros: one tool to run, test and build; Hono works; fast builds; runs on older Linux systems.
- Cons: 43 MB executable; about four times the memory of the port.

**Port (ScriptC)**

- Pros: 3.9 MB executable; 6 MiB of memory; starts in half the time.
- Cons: experimental compiler with an open fault; no Hono; slower builds; 1.2 GB of build tools; faults that appear only in the compiled program.

## Not verified

- **Long use:** after the fix, the port stayed at about 5.5 MiB over more than 40,000 mixed requests, but it has not run for days.
- **A real desktop and real remote servers:** both were simulated on the same machine.
- **Other Linux systems:** only Debian 12 was used.
- **Debuggers:** not tried for either executable.
- **Security audit:** the tests check the app's protections. Nobody has audited ScriptC's HTTP code for this report.

## When to look at ScriptC again

When it is no longer called experimental, compiles Hono, and answers all requests on a connection. If Git Client ever has to run on very small machines, its size and memory use would count for more.
