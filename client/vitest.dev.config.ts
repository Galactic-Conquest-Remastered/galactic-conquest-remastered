// Dev config: runs the full-flow harness (src/dev/*.dev.ts) under vitest so TS and @shared resolve.
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "src/shared"),
      "@content": path.resolve(__dirname, "../content"),
    },
  },
  test: { include: ["src/dev/**/*.dev.ts"], environment: "node", testTimeout: 86_400_000 },
});
