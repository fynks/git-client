import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The browser UI, built by Vite into dist/, which scripts/embed-ui.ts then
// turns into a TypeScript module: ScriptC cannot embed files the way an
// executable needs them, so the assets travel as strings.
//
// The sources live in src/ui, outside this config's root, so a plain
// `import "react"` inside them is resolved through the aliases below rather
// than through Vite's ordinary lookup.
const repo = fileURLToPath(new URL(".", import.meta.url));
const dependencies = fileURLToPath(new URL("./node_modules/", import.meta.url));
export default defineConfig({
  plugins: [react()],
  root: fileURLToPath(new URL("./src/ui", import.meta.url)),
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
