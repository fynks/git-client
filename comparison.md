# Bun AOT build vs. this build

The program started as a Bun program, compiled ahead of time with
`bun build --compile --aot --minify`. It is now a native executable compiled by
ScriptC, and this is the only comparison document in the repository: both
executables, the same machine, the same method, the same day.

Both were rebuilt from source for this measurement. Everything except the server
layer is identical between them — the same Preact UI, the same Git commands, the
same endpoints, the same security rules — so what follows is the cost of the
runtime, not of a different program.

|                                      | Bun AOT build                         | This build                                      |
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

The ScriptC column was measured with ScriptC 0.6.0, the pinned version on that
day. The repository now pins 0.6.1, which builds to about 4.2 MB with the same
flags; nothing else in the table was re-measured.

## How it was measured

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

## Why the ScriptC build replaced the Bun one

The Bun build's size and memory are its runtime: 43 MB of executable and 24 MiB
resident for a program whose own work is a handful of Git calls. On a slow disk
that matters twice over — the executable is read from disk at every launch, and
the runtime is faulted in before the first reply — which is the machine this
program is for.

What did not decide it: the request paths, where the two are close. Both run Git
synchronously and pay Git's cost, so the runtime shows up mostly in startup,
memory and the shape of an idle process.

The trade was checked rather than assumed: the ScriptC build passes the same
functional suite, with the same security rules (launcher token exchanged for an
HttpOnly session cookie, Host and Origin checks, CSP, path traversal refusal) and
the same features (exit-on-close, the dashboard and its shutdown, push and pull
guards, diff caps, the folder dialog and its browser fallback). It links against
nothing but `libc`, `libm`, `libpthread` and `libdl`, and `ci.yml` fails the build
if a Node.js library ever appears in `ldd`.

Two additions close the gap the Bun runtime used to fill. ScriptC 0.6.0 and
0.6.1 both answer only the first of several requests arriving on one connection,
so `scripts/runtime-patch.ts` patches its runtime pack before every build, verifying
the source hash before and the object hash after; `native/README.md` explains the
patch and how to remove it when a later ScriptC release contains the fix. And the
UI is embedded into the executable at build time, because ScriptC cannot embed
files the way `--asset` does.
