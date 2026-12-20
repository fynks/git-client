import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The UI is built into /dist and embedded into the Bun AOT executable.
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
