import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

// The browser UI, built by Vite into dist/, which scripts/embed-ui.ts then
// turns into a TypeScript module: ScriptC cannot embed files the way an
// executable needs them, so the assets travel as strings.
//
// The sources live in src/ui, outside this config's root, so plain
// `import "preact"` inside them is resolved through the aliases below rather
// than through Vite's ordinary lookup.
const repo = fileURLToPath(new URL(".", import.meta.url));
const dependencies = fileURLToPath(new URL("./node_modules/", import.meta.url));
export default defineConfig({
  plugins: [preact()],
  root: fileURLToPath(new URL("./src/ui", import.meta.url)),
  resolve: {
    // Dev JSX imports preact/jsx-dev-runtime, which exists only as a package
    // export, not as a directory in node_modules.
    alias: [
      {
        find: /^preact\/jsx-dev-runtime$/,
        replacement: `${dependencies}preact/jsx-runtime/dist/jsxRuntime.mjs`,
      },
      // Matches preact, preact/hooks, preact/jsx-runtime and lucide-preact.
      {
        find: /^(preact|lucide-preact)(\/.+)?$/,
        replacement: `${dependencies}$1$2`,
      },
    ],
  },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    // Vite 8 defaults to `baseline-widely-available`, newer than a pinned ES year.
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    strictPort: false,
    // The sources live one level up, outside this project.
    fs: { allow: [repo] },
  },
});
