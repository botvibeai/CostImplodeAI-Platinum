import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const entry = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@ci/core": entry("./packages/core/src/index.ts"),
      "@ci/providers": entry("./packages/providers/src/index.ts"),
      "@ci/cf": entry("./packages/cf/src/index.ts"),
      "@ci/testing": entry("./packages/testing/src/index.ts"),
      "@ci/db": entry("./packages/db/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["packages/*/test/**/*.test.ts", "workers/*/test/**/*.test.ts"],
  },
});
