import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const coreEntry = fileURLToPath(
  new URL("./packages/core/src/index.ts", import.meta.url),
);
const providersEntry = fileURLToPath(
  new URL("./packages/providers/src/index.ts", import.meta.url),
);

export default defineConfig({
  resolve: {
    alias: {
      "@ci/core": coreEntry,
      "@ci/providers": providersEntry,
    },
  },
  test: {
    environment: "node",
    include: ["packages/*/test/**/*.test.ts", "workers/*/test/**/*.test.ts"],
  },
});
