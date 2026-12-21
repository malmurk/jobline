import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { mutate } from "./tests/mutations.ts";

export default defineConfig({
  plugins: [mutate(process.env.MUTATE)],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    // The cache would hand back the code with its protection still in place.
    fsModuleCache: !process.env.MUTATE,
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/helpers/postgres.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    maxWorkers: 4,
  },
});
