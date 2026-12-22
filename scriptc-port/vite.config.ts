import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Same settings as the original. scripts/embed-ui.ts then turns dist/ into a
// TypeScript module, because ScriptC has no way to embed files.
export default defineConfig({
  plugins: [react()],
  root: "src/ui",
  build: {
    outDir: "../../dist",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
