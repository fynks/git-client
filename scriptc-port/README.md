# Git Client, compiled with ScriptC

The same Git Client as in the parent folder, compiled to a native executable with [ScriptC](https://scriptc.dev) instead of Bun. It has the same features, API, security rules and React UI.

This is an experiment. [`../comparison/`](../comparison/executive-summary.md) compares the two versions and recommends which one to use.

## Requirements

- **To run:** Linux x64 with glibc 2.29 or newer, Git 2.30 or newer, and a browser. Node.js is not needed.
- **To build:** Node.js 26 or newer with npm, and about 1.3 GB of disk space. ScriptC and the linker (zig) are npm packages, so no C compiler is needed.

## Build and run

```sh
cd scriptc-port
npm ci
npm run build
./release/git-client-server
```

This opens the browser. To install it, copy the one file `release/git-client-server` to a folder on your `PATH`; `packaging/` has an optional desktop entry and systemd service.

| Option          | Effect                                        |
| --------------- | --------------------------------------------- |
| `--no-open`     | Do not open the browser                       |
| `--healthcheck` | Check that the program works, then exit       |
| `--version`     | Print the version                             |
| `--dev`         | Turn authentication off. For development only |

| Variable            | Effect                                                     |
| ------------------- | ---------------------------------------------------------- |
| `GIT_CLIENT_PORT`   | Port to use; by default the system picks a free one        |
| `GIT_CLIENT_HOST`   | Address to listen on; `127.0.0.1` by default               |
| `GIT_CLIENT_UI_DIR` | Serve the UI from this folder instead of the built-in copy |

## Commands

| Command                 | What it does                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`           | Run the server from source in Node.js, with Vite for the UI. Nothing is compiled                                                      |
| `npm run check`         | Type check, and ask ScriptC whether everything can be compiled                                                                        |
| `npm test`              | Test the executable over HTTP                                                                                                         |
| `npm run test:dual`     | Run the unit tests in Node.js and as native code, and compare                                                                         |
| `npm run test:original` | Run the same HTTP tests against the Bun executable                                                                                    |
| `npm run coverage`      | Show how much of the code ScriptC compiles statically                                                                                 |
| `npm run build`         | Build the UI, then the executable                                                                                                     |
| `npm run release`       | Install, check, build, test, and pack `release/*.tar.gz` with checksums                                                               |
| `npm run clean`         | Delete everything the build creates                                                                                                   |
| `npm run benchmark`     | Compare the two executables. Takes about 15 minutes, or 2 with `-- --quick`; see [the method](../comparison/benchmark-methodology.md) |

The test files have no `.test` in their names, because `bun test` in the parent folder would run them too.

### Browser tests

These click through the UI in a real Chromium. They are separate because they need a browser:

```sh
npm install --no-save puppeteer-core@26.3.0 @sparticuz/chromium@158.0.1
node --test test/browser/ui.ts
```

On a machine without desktop libraries, put `AWS_LAMBDA_JS_RUNTIME=nodejs22.x` in front of `node`, so that the package unpacks its own. Set `CHROMIUM` to use an installed browser instead.

## How it differs from the original

The UI, the status parser, the preferences and the shared types are copied unchanged. Only what depends on Bun or Hono was replaced:

| Original             | Port                                                                | Why                                        |
| -------------------- | ------------------------------------------------------------------- | ------------------------------------------ |
| Hono and `Bun.serve` | `src/server/http.ts`, about 200 lines on `node:http`                | ScriptC 0.6.0 cannot compile Hono natively |
| `Bun.spawn`          | `node:child_process` in `git.ts`, `index.ts` and `folder-picker.ts` | Bun API                                    |
| `Bun.which`          | `src/server/which.ts`                                               | Bun API                                    |
| `Bun.file`           | `node:fs`                                                           | Bun API                                    |
| `--asset ./dist`     | `scripts/embed-ui.ts` turns the built UI into a TypeScript module   | ScriptC cannot embed files                 |

The executable contains the UI. It is built with `--node-islands=off`, so the build fails rather than running any part in an embedded Node.js.

## Known limitations

- **Several requests at once on one connection:** only the first is answered. This is a fault in ScriptC 0.6.0's HTTP server. Browsers do not send requests this way.
- **Range requests** for UI files return the whole file.
- **Linux x64 only.** `SCRIPTC_TARGET` can name another target, but none has been tried.
- ScriptC leaves compiler processes running after a build to speed up the next one.

The [test results](../comparison/functional-test-results.md) list every difference found.
