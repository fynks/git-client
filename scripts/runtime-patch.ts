// Rebuild one unit of ScriptC's precompiled runtime with the pipelining fix.
//
// ScriptC 0.6.1's HTTP/1 parser stops when the current response has not
// finished, and it is only driven from the socket's read path. Bytes of a
// second request that arrived in the same read are already consumed from the
// kernel, so if the handler answers asynchronously (every route in this app
// does) those bytes are never parsed and the client waits for an answer that
// cannot come: three requests sent in one packet get one answer. Node.js and
// Bun answer all three, and the same source does too as soon as the response
// is synchronous.
//
// The runtime ships as object files, so the fix is: take the matching runtime
// source, compile `scr_http.c` with the same flags ScriptC's own runtime-pack
// build uses, and install the object into the runtime pack, updating the
// hashes the pack records. `npm ci` resets it; `npm run build` applies it
// again. See native/README.md for the patch itself, why it is small, and how
// it was checked.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CACHE, ROOT } from "./paths.ts";

const MODULES = join(ROOT, "node_modules");
/** Package that holds the precompiled runtime for this host. */
const PACK = join(
  MODULES,
  "@scriptc",
  `runtime-${process.platform}-${process.arch}-gnu`,
);
const ZIG_BIN = join(MODULES, `@zigc/${process.platform}-${process.arch}/bin`);

/** The one unit this patches, and the file whose hash it changes. */
const UNIT = "scr_http.c";

/** v0.6.1's `packages/runtime/src/scr_http.c`, byte for byte. */
const EXPECTED_SOURCE_SHA =
  "edd199e86705d8b6bd14f11a0939fda8e44be8106ddd224e33d66e15a5970b5d";

/**
 * The patch. Both halves are exact, and every one of them has to be found
 * exactly once, so a different runtime version fails the build instead of
 * producing a binary that silently behaves differently.
 */
const PATCHES: readonly { find: string; replace: string }[] = [
  {
    find: `static void scr_http_conn_response_finished(struct ScrHttpConn *conn, bool keep_alive);
`,
    replace: `static void scr_http_conn_response_finished(struct ScrHttpConn *conn, bool keep_alive);
static void scr_http_conn_pump(struct ScrHttpConn *conn);
`,
  },
  {
    find: `  if (close) {
    scr_net_sock_end(conn->sock);
  } else {
    /* Node's resOnFinish: an open connection idles for keepAliveTimeout +
     * keepAliveTimeoutBuffer, then the socket times out and is destroyed
     * unless a 'timeout' listener handles it. */
    ScrNetServer *srv = scr_net_sock_server(conn->sock);
    double ms = srv != NULL ? scr_net_server_keep_alive_ms(srv) : 0;
    if (ms > 0) {
      scr_net_sock_set_timeout(conn->sock, ms);
      conn->keep_alive_timer = true;
    }
  }
}
`,
    replace: `  if (close) {
    scr_net_sock_end(conn->sock);
    return;
  }
  /* PIPELINE FIX: the next request's bytes may already sit in this buffer.
   * The pump runs from the socket's read path, and that path consumed these
   * bytes already — the kernel never signals them again — so a response that
   * finishes later (a promise, a timer: every asynchronous handler) would
   * leave them unparsed and the client waits forever. Parse on from here, as
   * Node's parser does when a response finishes. Inside the pump its own loop
   * picks the bytes up, so this is skipped there and depth stays one call. */
  if (conn->len > 0 && !conn->pumping && !conn->client_errored) {
    if (conn->keep_alive_timer) {
      /* a new request restores server.timeout (Node's onParserExecute) */
      conn->keep_alive_timer = false;
      ScrNetServer *ka = scr_net_sock_server(conn->sock);
      scr_net_sock_set_timeout(conn->sock, ka != NULL ? scr_net_server_idle_ms(ka) : 0);
    }
    conn->pumping = true;
    scr_http_conn_pump(conn);
    conn->pumping = false;
    if (conn->res_close_deferred) {
      conn->res_close_deferred = false;
      if (conn->res) scr_http_queue_res_close(conn->res);
    }
    if (scr_exc_pending()) return;
  }
  /* Node's resOnFinish: an open connection idles for keepAliveTimeout +
   * keepAliveTimeoutBuffer, then the socket times out and is destroyed
   * unless a 'timeout' listener handles it. Nothing is armed while a
   * pipelined request is in flight or still in the buffer. */
  if (conn->req == NULL && conn->res == NULL && conn->len == 0) {
    ScrNetServer *srv = scr_net_sock_server(conn->sock);
    double ms = srv != NULL ? scr_net_server_keep_alive_ms(srv) : 0;
    if (ms > 0) {
      scr_net_sock_set_timeout(conn->sock, ms);
      conn->keep_alive_timer = true;
    }
  }
}
`,
  },
  {
    find: `static ScrError *scr_http_req_abort_error(ScrHttpReq *r) {`,
    replace: `static ScrError *scr_http_req_abort_error(const ScrHttpReq *r) {`,
  },
];

export interface RuntimePatchReport {
  /** Variant of the unit in the pack, such as "default" or "server-meta". */
  variant: string;
  /** False when the pack already carried this build of the unit. */
  changed: boolean;
  object: string;
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function scriptcVersion(): string {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    devDependencies?: Record<string, string>;
  };
  const version = pkg.devDependencies?.scriptc;
  if (!version) throw new Error("package.json does not pin scriptc");
  return version;
}

/**
 * The runtime's sources for the pinned version: unpacked into .cache on first
 * use, then patched. The tarball is 52 MB, so it is not kept.
 */
function runtimeSources(version: string): string {
  const root = join(CACHE, "scriptc-runtime", `v${version}`);
  const file = join(root, "src", UNIT);
  if (existsSync(file)) return root;
  console.log(`runtime: fetching ScriptC ${version} sources (once, ${root})`);
  mkdirSync(root, { recursive: true });
  const tarball = join(
    mkdtempSync(join(tmpdir(), "scriptc-src-")),
    "src.tar.gz",
  );
  const url = `https://codeload.github.com/vercel-labs/scriptc/tar.gz/refs/tags/v${version}`;
  execFileSync("curl", ["-sSL", "--fail", "-o", tarball, url], {
    stdio: "inherit",
  });
  // Only the runtime's C sources and headers: the rest of the repository is
  // not needed to compile a unit.
  execFileSync(
    "tar",
    [
      "-xzf",
      tarball,
      "-C",
      root,
      "--strip-components=3",
      "--wildcards",
      "*/packages/runtime/src/*",
    ],
    { stdio: "inherit" },
  );
  rmSync(tarball, { force: true });
  if (!existsSync(file))
    throw new Error(`the ScriptC ${version} archive has no ${UNIT}`);
  return root;
}

/** Patch the sources in place, once. Returns false when they were patched. */
function applyPatch(root: string): boolean {
  const file = join(root, "src", UNIT);
  const before = readFileSync(file, "utf8");
  if (before.includes("PIPELINE FIX")) return false;
  if (createHash("sha256").update(before).digest("hex") !== EXPECTED_SOURCE_SHA)
    throw new Error(
      `${file} is not the ${UNIT} this patch was written for. The patch in ` +
        `scripts/runtime-patch.ts needs updating for this ScriptC version.`,
    );
  copyFileSync(file, join(root, "src", `${UNIT}.orig`));
  let text = before;
  for (const patch of PATCHES) {
    const count = text.split(patch.find).length - 1;
    if (count !== 1)
      throw new Error(
        `the patch in scripts/runtime-patch.ts no longer matches ${UNIT}: ` +
          `expected 1 place, found ${count}. Update it for this ScriptC version.`,
      );
    text = text.replace(patch.find, patch.replace);
  }
  writeFileSync(file, text);
  return true;
}

interface Variant {
  id: string;
  defines: string[];
  path: string;
  sha256: string;
  size: number;
}

/** Every variant of the unit in the pack, with its own compile defines. */
function variants(pack: Record<string, unknown>): Variant[] {
  const flavors = pack.flavors as Record<
    string,
    { runtime_units: { source: string; variants: Variant[] }[] }
  >;
  const out: Variant[] = [];
  for (const [flavor, spec] of Object.entries(flavors)) {
    // Only the optimized flavors are linked into release executables.
    if (flavor !== "release") continue;
    for (const unit of spec.runtime_units)
      if (unit.source === UNIT) out.push(...unit.variants);
  }
  return out;
}

/**
 * Compile the patched unit for one variant. The flags mirror
 * `packages/runtime-pack-common/scripts/build.mjs` of the same ScriptC
 * version: the target's glibc floor, the pack's executable macros, the
 * variant's own defines, and the release flavor's debug flags (`-g0`,
 * `-fomit-frame-pointer`) and hardening flags.
 */
function compile(
  root: string,
  variant: Variant,
  output: string,
  macros: string[],
): void {
  const args = [
    "cc",
    "-target",
    "x86_64-linux-gnu.2.34",
    "-ffunction-sections",
    "-fdata-sections",
    "-fno-sanitize=undefined",
    "-std=c11",
    "-pthread",
    "-fno-math-errno",
    "-fno-strict-aliasing",
    "-Wno-deprecated-declarations",
    "-I",
    join(root, "src"),
    "-D_GNU_SOURCE",
    ...macros.map((macro) => `-D${macro}`),
    "-O2",
    // The release flavor's debug flags: no debug payload, no frame pointers.
    "-g0",
    "-fomit-frame-pointer",
    "-fstack-clash-protection",
    "-ftrivial-auto-var-init=zero",
    "-ftrivial-auto-var-init-max-size=64",
    ...variant.defines.map((define) => `-D${define}`),
    // Workers units hold the runtime's thread-locals in the executable.
    ...(variant.defines.includes("SCR_WORKERS")
      ? ["-ftls-model=initial-exec"]
      : []),
    "-c",
    join(root, "src", UNIT),
    "-o",
    output,
  ];
  execFileSync(join(ZIG_BIN, "zig"), args, { stdio: "inherit" });
  stripUnwindTables(output);
}

/**
 * The release pack drops `.eh_frame`/`.eh_frame_hdr` from every runtime unit
 * (`stripUnwindTables` in `packages/runtime-pack-common/scripts/build.mjs`):
 * Zig emits the table even under `-fno-asynchronous-unwind-tables`, and the
 * compiler strips it with objcopy afterwards. One unit that keeps its table
 * puts ~130 KiB of unwind data and its own frames into the executable's
 * backtraces. objcopy is not part of the toolchain this build otherwise
 * needs, so it is used when the host has it and the unit is linked without
 * the strip when it does not: the object is correct either way.
 */
function stripUnwindTables(object: string): void {
  try {
    execFileSync(
      "objcopy",
      ["--remove-section=.eh_frame", "--remove-section=.eh_frame_hdr", object],
      { stdio: "ignore" },
    );
  } catch {
    // no objcopy on this host: the unwind tables stay
  }
}

/** What this patch installed last time: variant id -> sha256 of the object. */
function readInstalled(root: string): Record<string, string> {
  const file = join(root, "installed.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * Make the installed runtime pack carry the fixed unit. Idempotent: a pack
 * that is already patched is left alone, which keeps builds fast.
 */
export function patchRuntime(): RuntimePatchReport[] {
  const version = scriptcVersion();
  const packFile = join(PACK, "runtime-pack.json");
  if (!existsSync(packFile))
    throw new Error(
      `${PACK} is missing. Run \`npm ci\` first (the patch only supports ` +
        `linux-x64-gnu).`,
    );
  const pack = JSON.parse(readFileSync(packFile, "utf8")) as Record<
    string,
    unknown
  >;
  const macros = (pack.macros as { executable: string[] }).executable;
  const root = runtimeSources(version);
  applyPatch(root);
  const installed = readInstalled(root);
  const source = join(root, "src", UNIT);
  const reports: RuntimePatchReport[] = [];
  let changed = false;
  for (const variant of variants(pack)) {
    const object = join(PACK, variant.path);
    const built = join(root, `${UNIT}.${variant.id}.o`);
    const report: RuntimePatchReport = {
      variant: variant.id,
      changed: false,
      object,
    };
    reports.push(report);
    // The pack already carries the build this patch made, so there is nothing
    // to compile. `rename` (below) replaces the directory entry rather than
    // writing through it, which keeps Bun's hard-linked install cache pristine.
    if (!existsSync(object) || sha256(object) !== installed[variant.id]) {
      if (
        !existsSync(built) ||
        statSync(built).mtimeMs < statSync(source).mtimeMs
      )
        compile(root, variant, built, macros);
      const hash = sha256(built);
      if (existsSync(object) && hash === sha256(object)) {
        // Installed already, but by hand or before the record existed.
        installed[variant.id] = hash;
      } else {
        mkdirSync(join(object, ".."), { recursive: true });
        renameSync(built, object);
        installed[variant.id] = hash;
        report.changed = true;
      }
    }
    // The manifest must declare what is on disk. A later `bun install` can
    // restore runtime-pack.json on its own while the patched objects stay, and
    // the compiler then refuses to link the pack.
    const size = statSync(object).size;
    const hash = sha256(object);
    if (variant.sha256 !== hash || variant.size !== size) {
      variant.sha256 = hash;
      variant.size = size;
      changed = true;
    }
  }
  writeFileSync(
    join(root, "installed.json"),
    `${JSON.stringify(installed, null, 2)}\n`,
  );
  if (changed) {
    writeFileSync(packFile, `${JSON.stringify(pack, null, 2)}\n`);
    // The pack's own integrity cache records the shipped files; the next
    // ScriptC run recreates it from the hashes above.
    rmSync(join(PACK, "runtime-pack.verified.json"), { force: true });
  }
  return reports;
}

if (import.meta.main) {
  const reports = patchRuntime();
  for (const report of reports)
    console.log(
      `runtime: ${report.variant} ${report.changed ? "rebuilt with the pipelining fix" : "already carries the fix"}`,
    );
}
