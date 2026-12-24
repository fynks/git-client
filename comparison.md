# Three builds: Bun AOT, ScriptC server, Blood TUI

The program started as a Bun program, compiled ahead of time with
`bun build --compile --aot --minify`. It became a native executable compiled by
ScriptC, and it is now a terminal client compiled by Blood with the server
layer removed. This document records all three builds: the first comparison was
measured on its own machine and its own day, the second on the machine the port
was built on. The two tables below are **not** numerically comparable with each
other — only within a table.

## The first port: Bun → ScriptC (historical)

Both executables below were rebuilt from source for this measurement, on the
same machine, the same day. Everything except the server layer is identical
between them — the same React UI, the same Git commands, the same endpoints,
the same security rules — so what follows is the cost of the runtime, not of a
different program.

|                                      | Bun AOT build                         | ScriptC server build                            |
| ------------------------------------ | ------------------------------------- | ----------------------------------------------- |
| Compiled with                        | Bun 1.5.0, `--compile --aot --minify` | ScriptC 0.6.0, `--strip --optimization release` |
| Runs on                              | the embedded JavaScriptCore runtime   | nothing but the system libraries                |
| Server layer                         | Hono on `Bun.serve`                   | `node:http` on the system's sockets             |
| Executable                           | 43,288,656 B (41.3 MiB)               | 4,040,464 B (3.9 MiB)                           |
| Links against                        | its own bundled runtime               | `libc`, `libm`, `libpthread`, `libdl`           |
| Startup (`--version`)                | 7.57 ms                               | 1.62 ms                                         |
| Launch to first page                 | 9.89 ms                               | 4.02 ms                                         |
| Resident while idle                  | 24.4 MiB                              | 5.6 MiB                                         |
| Resident after work                  | 37.6 MiB                              | 7.1 MiB                                         |
| `/api/health`, 10 kept-alive clients | 26,039 requests/s                     | 29,871 requests/s                               |
| `status`, 500 changed files          | 12.22 ms                              | 9.53 ms                                         |
| `diff`, 2,000 changed lines          | 6.74 ms                               | 4.78 ms                                         |
| `commit`, 10 staged files            | 5.59 ms                               | 3.74 ms                                         |
| `SIGTERM` to exit                    | 1.57 ms                               | 0.60 ms                                         |

The executable is 10.7× smaller, starting takes 4.7× less time, and a running
server holds 4.4× less memory. The request paths are faster by 1.2× to 1.5×, and
the difference is smaller there because most of that time is Git's own work — both
builds run exactly the same `git` commands, one process per refresh.

### How it was measured

- **Machine:** Debian 12 x64 on a shared virtual machine, Git 2.39.5, Bun 1.5.0,
  ScriptC 0.6.0; no network in any measurement.
- **Builds:** each rebuilt from its own sources with the flags in the table above.
  The Bun build's sources are the commit before ScriptC replaced it.
- **Fixtures:** one repository with 500 files changed in 20 directories (status),
  one with a 2,000-line staged change (diff), and one receiving five commits of ten
  files each (commit). Both binaries were pointed at the same three repositories.
- **Method:** each number is the median of three rounds, and the rounds of the two
  binaries were alternated so a busy minute on the machine cannot favour one of
  them. Startup is 12 launches per round, timed from `spawn` to `exit`. "Launch to
  first page" is `spawn` to a `200` on the launcher URL, so it includes the token
  exchange. Memory is `VmRSS` from `/proc` after three seconds of idling and again
  after all the work. Throughput is ten keep-alive connections for three seconds.
- **What is not claimed:** no cold-disk measurement (that needs a root-owned
  cache drop, and on a spinning disk both builds would be dominated by the disk
  rather than by either runtime), and no claim beyond this machine.

## The second port: server → Blood TUI (current)

The ScriptC build kept the browser and the HTTP server because the UI lived
there. The Blood build removes both: the UI is drawn by Blood's `pkg/tui`
directly in the terminal, mutations call the system `git` as before, and the
HTTP layer, its token/cookie/Origin security and the embedded asset pipeline
are simply gone — a local terminal app needs none of them. What remains of the
old build is the model layer: porcelain parsing, diff parsing, and the Git
subprocess wrapper, ported and extended.

The browser UI has no equivalent for frame cost, so the new rows replace the
request rows: what the old build measured as HTTP round trips, the TUI
measures as direct model calls, and the redraw cost is measured per frame.

| | ScriptC server build (same machine, port work) | **Blood TUI (current)** |
| --- | --- | --- |
| Ships a UI | Browser (embedded 2.9 MB assets) | Terminal, no assets |
| Runtime deps | none | none |
| Executable (release) | 3.76 MB (1.89 MB gz) | **1.08 MB (0.50 MB gz)** |
| Startup (`--version`) | 12.4 ms to HTTP listen | **1.05 ms to exec** (median of 60, p95 1.50 ms) |
| Ready to show a 300-file repo | 13.9 ms (listen + first status) | **13.4 ms to first paint, `git status` and diff included** |
| Resident while idle | 5.2 MB | **2.8 MB** |
| Redraw, 400 files listed | n/a (DOM) | **0.39 ms, 0 heap allocations** |
| Redraw, 400 files + 800-line diff | n/a (DOM) | **0.54 ms, 0 heap allocations** |
| Status refresh, 300 files | ~11 ms HTTP + parse | **4.4 ms warm / 5.9 ms cold (direct call)** |
| Diff of one file | ~4 ms HTTP | **3.4 ms (direct call)** |
| Commit, 300-file repo | ~9 ms HTTP | **8.7 ms (direct call)** |
| Stage all / unstage all | ~12 / 4 ms HTTP | **11.7 / 3.4 ms** |
| Cold build | ~14 s + runtime patch | **14.0 s dev / 20.6 s release** |
| Warm rebuild | 2.6 s | **0.1–0.5 s** |
| Auth surface | token + cookie + private-IP gates | **none needed** |

The direct-call rows are where the server hop used to be: the TUI calls the
same Git commands in-process, so the HTTP round trip, JSON encode/decode and
the browser's own work disappear from the measured path. The frame rows are the
new budget: `blood bench` times frame construction in release (`-O3`) — main
frame 0.39 ms, diff frame 0.54 ms, status parsing 0.26 ms, diff parsing
0.25 ms, view-model rebuild 0.03 ms (it runs once per status refresh, not once
per frame) — and `std.perf.heap_allocs()` counts zero allocations across warm
frames at 400 files, and again with an 800-line diff on screen.

### How it was measured

- **Machine:** the shared virtual machine the port was developed on (EndeavourOS
  base, kernel 6.x, Git 2.51, Blood 0.0.22); no network in any measurement.
- **Startup:** 60 launches of the release binary with `--version`, timed from
  `spawn` to `exit`; median and p95 reported.
- **First paint and memory:** the binary runs against a generated 300-file
  repository under a pty; paint time is the first complete frame captured from
  the output stream, memory is `VmRSS` read once the frame loop is steady.
- **Frame cost and allocations:** `blood bench` (release, `-O3`), fixtures built
  in the benchmark file itself (400 files, 800 diff lines); allocations counted
  with `std.perf.heap_allocs()` around 50 frames in a headless harness.
- **Direct calls:** the model functions timed as they are invoked by the app
  (cold = first call in the process, warm = repeated), against the same
  generated 300-file repository.
- **What is not claimed:** the ScriptC rows come from a measurement made during
  the port on the same machine class, not re-run the day of the Blood numbers;
  they carry the older build's overheads as they were, and the historical table
  above stays on its own machine for exactly that reason.

### Why the build replaced the server

The server existed so a browser could show the diffs. That put a runtime tax on
every path: an HTTP hop per action, a token and cookie exchange to open the
page, 2.9 MB of embedded UI assets, and a browser process alongside the client.
The terminal client deletes the whole layer — the executable got 3.5× smaller
and idle memory dropped by half — while keeping the model layer and its tests.
The trade was checked rather than assumed: the Blood build passes 51 tests,
including the porcelain and diff fixtures the server build pinned down, plus
input-routing and end-to-end commit tests the browser UI could not run
headlessly. `blood lint` is clean, and `blood bench` baselines gate the frame
budget.
