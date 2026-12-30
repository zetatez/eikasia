import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    // Reuse the jsdom environment within a worker instead of creating one per
    // file; tests reset their own DOM/global state in setup/afterEach hooks.
    isolate: false,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
});
