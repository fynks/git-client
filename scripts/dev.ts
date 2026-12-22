// Development: the server runs from source on Node.js and proxies the UI to
// Vite, so nothing has to be compiled. Arguments go to the server.
import { spawn } from "node:child_process";
import { createServer } from "vite";
import { ENTRY } from "./paths.ts";

const vite = await createServer();
await vite.listen();
const [viteUrl] = vite.resolvedUrls?.local ?? [];
if (!viteUrl) throw new Error("Vite did not report its URL.");

const server = spawn(process.execPath, [ENTRY, ...process.argv.slice(2)], {
  env: { ...process.env, GIT_CLIENT_VITE_URL: viteUrl },
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.kill(signal));
server.on("exit", async (code) => {
  await vite.close();
  process.exit(code ?? 1);
});
