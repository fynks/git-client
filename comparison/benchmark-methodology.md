# Benchmark method

This describes how the numbers in `benchmark-results.json` and `detailed-report.md` were measured, how to repeat them, and what they cannot tell you.

## What was compared

Both programs are the optimized executables they would ship as. No development server or debug build was involved.

|                      | Original                                         | Port                                                |
| -------------------- | ------------------------------------------------ | --------------------------------------------------- |
| Source               | commit `9512fae`, unchanged                      | `scriptc-port/`                                     |
| Compiler             | Bun 1.5.0                                        | ScriptC 0.6.0, linked with zig 0.17.0               |
| Build                | `bun run build && bun run build:server`          | `npm run build`                                     |
| Options              | the project's own (`--compile --aot --minify …`) | `--optimization release --strip --node-islands=off` |
| Executable (SHA-256) | `199465fb17535c40…`                              | `4da75af1797d860c…`                                 |

The checksums belong to the builds that were measured. The port's code has been reformatted since, which changes its checksum but not what it does.

The UI files inside both are byte for byte the same. Both used the same Git (2.39.5), the same repositories and the same requests.

**Machine:** a cloud virtual machine with Debian 12, kernel 6.1.158, an Intel Xeon at 2.60 GHz with 2 virtual CPUs (one core, two threads), and 3.9 GB of memory.

## Repeat it

Build both executables, then:

```sh
cd scriptc-port
npm run benchmark                       # everything, about 15 minutes
npm run benchmark -- --quick            # a short run, about 2 minutes
npm run benchmark -- --only http,git    # some parts
node benchmark/tables.ts                # print the results as tables
```

Close other programs first. Before each part, the script checks whether other programs are using the CPU, warns if so, and saves the reading as `otherLoad`. Measuring a cold start needs `sudo` without a password; without it, those rows are left out.

## Rules for all parts

- The two executables take turns, and the order switches every time, so any drift of the machine affects both.
- Each round starts fresh server processes.
- Warm-up runs are discarded.
- Tables show medians. `benchmark-results.json` holds every single measurement for startup, Git, memory and builds. HTTP runs produce millions of latencies, so for those it holds a summary of each round.
- For startup, Git and memory, the range after a difference covers 95% of 2,000 bootstrap resamples. If it includes 0, the report says that no difference could be measured.
- For HTTP, a difference counts only if the slowest round of one version beats the fastest round of the other.

## What each part does

| Part           | Runs                                                              | How                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup, warm  | 10 warm-up, 90 measured                                           | From launching the process until `--version` exits, until the server listens, and until its first reply                                                                    |
| Startup, cold  | 1 warm-up, 30 measured                                            | The same after emptying the system's page cache, so the executable is read from disk                                                                                       |
| HTTP           | 3 rounds of 1 second for each request type and 1, 5 or 10 clients | Keep-alive connections from a small raw-socket client. At least 10 warm-up and 30 measured requests per round                                                              |
| Git operations | 3 rounds of 10 warm-up and 30 measured cycles, so 90 samples      | One change goes through status, diff, stage, unstage, commit and push; then two changes from another developer come back through fetch and pull. Remotes are local folders |
| Memory         | 1 session (short run)                                             | Idle, 5,000-file repository, 600 changed files, large diff, 10 clients, idle again                                                                                         |
| Build          | 1 clean build, 1 unchanged, 3 after changing one line (short run) | In copies of both projects. Clean builds start with empty compiler caches                                                                                                  |

**Repositories:** 10, 500 and 5,000 files; 1,000 files with 300 modified and 300 untracked; and one with a 50,000-line change, a 900-line change and a 5 MB binary file.

**Git's time and the app's time.** Git writes a log of when each of its processes starts and ends (`GIT_TRACE2_EVENT`). Git's part is the time in which at least one Git process was running. The rest of the request is the app's part. It includes creating the Git processes, because that depends on the runtime.

**Memory over time.** An endurance run (`--only soak`: 40 seconds without Git, then 40 seconds with Git) exposed the memory leak in an earlier build of the port. It was not repeated in full after the fix. Instead, the port was checked with more than 40,000 mixed requests, during which it stayed at about 5.5 MiB, and with a new test that starts 3,000 Git processes. Requests with a file path of 1 MB raise it to about 47 MiB, where it stays; the original reaches 40 MiB.

**Memory** is resident memory from `/proc/<pid>/smaps_rollup`. It includes the parts of the executable that are in use, which the system can drop and read again.

## Limits

- **Small shared machine.** The test client runs on the same two CPUs as the server. At 5 and 10 clients the client itself is close to its limit, so request rates there show less difference than there may be. CPU time per request does not have this problem.
- **Virtual machine.** Other machines on the same host can disturb single measurements. That is why the report relies on medians and ranges rather than maxima.
- **Cold start** empties the cache of the virtual machine, not of the disk behind it. A real disk may be slower.
- **Localhost only.** Fetch, push and clone used local folders. With a real remote, the network takes most of the time and both versions wait equally long.
- **Tracing.** Writing Git's log adds a little time to every Git process, equally for both versions.
- **Install times** use packages that were already downloaded.
