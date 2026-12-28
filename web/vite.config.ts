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
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (
            id.includes("/react-dom/") ||
            id.includes("/react/") ||
            id.includes("/scheduler/")
          ) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
});
