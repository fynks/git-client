import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The UI is the original project's, built unchanged: one copy of the React and
// Vite sources serves both backends, so a UI change can never drift between
// them. Only the entry and the output differ — dist/ here, which
// scripts/embed-ui.ts turns into a TypeScript module because ScriptC cannot
// embed files.
const repo = fileURLToPath(new URL("..", import.meta.url));
// The UI lives outside this folder, so a plain `import "react"` inside it would
// be looked up in the parent project's node_modules — which a fresh checkout of
// this folder does not have. These aliases make the UI's three dependencies
// resolve to this project's own copies, at the same pinned versions, so
// `bun install && bun run build` works here on its own.
const dependencies = fileURLToPath(new URL("./node_modules/", import.meta.url));
export default defineConfig({
  plugins: [react()],
  root: fileURLToPath(new URL("../src/ui", import.meta.url)),
  resolve: {
    // Matches react, react/jsx-runtime, react-dom/client and lucide-react.
    alias: [
      {
        find: /^(react|react-dom|lucide-react)(\/.+)?$/,
        replacement: `${dependencies}$1$2`,
      },
    ],
  },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    strictPort: false,
    // The sources live one level up, outside this project.
    fs: { allow: [repo] },
  },
});
