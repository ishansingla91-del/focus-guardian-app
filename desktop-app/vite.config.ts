import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: resolve(currentDir, "ui"),

  server: {
    port: 5173,
    strictPort: true,
    host: "127.0.0.1"
  },

  build: {
    outDir: resolve(currentDir, "dist"),
    emptyOutDir: true,
    sourcemap: true
  },

  resolve: {
    alias: {
      "@": resolve(currentDir, "ui")
    }
  }
});
