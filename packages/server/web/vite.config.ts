import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
  },
  server: {
    port: 47911,
    proxy: {
      "/api": {
        target: process.env.LIVEBOARD_API_TARGET ?? "http://127.0.0.1:47910",
        changeOrigin: true,
      },
    },
  },
});
