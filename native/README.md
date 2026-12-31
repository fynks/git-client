# The runtime patch: pipelined requests

ScriptC 0.6.1 ships its own HTTP/1.1 server. It answers only the first of
several requests that arrived together on one connection when the handler
replies asynchronously — which is every route in this app. Node.js and Bun
answer all of them, and so does the same source in ScriptC as soon as a
response is synchronous. The 0.6.1 release notes do not mention the defect,
and an unpatched 0.6.1 build still fails the pipelining test below.

## Why it happens

`packages/runtime/src/scr_http.c` parses only from the socket's read path
(`scr_http_conn_data` → `scr_http_conn_pump`). The pump stops as soon as a
response has not finished:

```c
/* a previous exchange must be COMPLETE before the next parses */
if (conn->res != NULL && !conn->res->finished) return;
```

Requests that arrived in the same `read(2)` are already in `conn->buf`, so the
kernel never signals them again. When the handler answers later (a promise, a
timer), nothing parses the rest of the buffer and the client waits for an
answer that cannot come: three requests in one packet, one answer.

## The fix

Two additions, about 30 lines, in `scripts/runtime-patch.ts`:

1. A forward declaration of `scr_http_conn_pump`.
2. At the end of `scr_http_conn_response_finished`, when the connection stays
   open: if bytes are still buffered and no pump is running, parse them now —
   exactly what Node's parser does when a response finishes. The keep-alive
   idle timer is restored to `server.timeout` first (as Node's
   `onParserExecute` does) and is armed afterwards only when nothing is in
   flight. Inside a running pump the pump's own loop picks the bytes up, so
   the resume is skipped there and recursion stays one call deep.

## How it is applied

The runtime ships as object files, so `npm run build` (and `build:server`)
recompiles the one unit and installs it:

```sh
npm run patch:runtime     # what build:server does first, on its own
```

`scripts/runtime-patch.ts`:

- downloads ScriptC's own sources for the pinned version once into
  `.cache/scriptc-runtime/` (52 MB tarball, unpacked to 19 MB, not in git);
- checks the file's SHA-256 against the one it was written for, and refuses to
  patch anything else, so a different ScriptC version fails loudly instead of
  silently behaving differently;
- compiles `scr_http.c` for every variant of the pack with the same flags
  ScriptC's runtime build uses (glibc 2.34 target, the pack's executable
  macros, each variant's defines, `-O2`, `-g0 -fomit-frame-pointer`, the two
  hardening flags), with the zig that `@zigc/cli` installs, then removes the
  `.eh_frame` unwind table the release pack strips from every runtime unit
  (with `objcopy` when the host has it);
- installs each object and updates the hashes in `runtime-pack.json`, so the
  pack stays consistent with its own integrity cache.

`npm ci` restores the untouched pack; the next build patches it again. Nothing
is patched at run time, and the executable has no dependency on this folder.

## How it was checked

- `bun run test` has a pipelining case (`test/server.ts`): it writes three
  keep-alive requests in one packet and waits for three answers, so a build
  without the patch fails the suite. The case was confirmed to fail on an
  unpatched 0.6.1 build (only 1 of 3 answered) and pass on the patched one.
- the browser suite (`bun run test:browser`) drives the real UI in Chromium,
  which keeps its connections alive and puts many requests on each one: if the
  patch were missing, the page would stall on its second request.
- `curl --http1.1` with several URLs on one connection, as curl pipelines them:
  `curl --http1.1 -s -o /dev/null -w '%{http_code} ' URL URL URL` answers all
  three, not just the first.

### If the compiler refuses the pack

`bun install` can restore `runtime-pack.json` on its own while the patched
object files stay in place, and ScriptC then stops with
`runtime pack artifact hash mismatch`. The patch treats the manifest as part of
its state, so `bun run patch:runtime` finds the disagreement and rewrites it;
no rebuild of the objects is needed, and the next build succeeds.

## Removing it

Delete the two blocks and rebuild, or restore the pack with `npm ci`. No
application code depends on the patch; it only changes the runtime's HTTP
parser. Report it upstream: the same defect is visible to any ScriptC program
whose request handler is asynchronous, so it is worth an issue on
`vercel-labs/scriptc` rather than a permanent local patch.
