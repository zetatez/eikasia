import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/rpc": "http://127.0.0.1:7421",
      "/api": "http://127.0.0.1:7421",
      "/events": "http://127.0.0.1:7421",
      "/web": "http://127.0.0.1:7421",
      "/health": "http://127.0.0.1:7421",
      "/stats": "http://127.0.0.1:7421",
      "/asr": "http://127.0.0.1:7421",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 3000,
  },
});
