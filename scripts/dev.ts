// Development runner: starts the Vite dev server and the Bun API server
// (which proxies UI requests to Vite). Passes through CLI flags to the server.
import { spawn, type Subprocess } from "bun";

const procs: Subprocess[] = [];

function run(args: string[], env?: Record<string, string>): Subprocess {
  const p = spawn(args, {
    stdout: "inherit",
    stderr: "inherit",
    env: env ? { ...process.env, ...env } : process.env,
  });
  procs.push(p);
  return p;
}

console.log("[dev] starting Vite dev server on http://localhost:5173 …");
run(["bun", "x", "vite"]);

console.log("[dev] starting Git Client server (proxying UI to Vite) …");
run(["bun", "run", "src/server/index.ts", ...process.argv.slice(2)], {
  GIT_CLIENT_VITE_URL: "http://localhost:5173",
});

const shutdown = () => {
  for (const p of procs) {
    try {
      p.kill();
    } catch {
      /* ignore */
    }
  }
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
