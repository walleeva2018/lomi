import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.int.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    // Tests share one database; run files serially so TRUNCATEs don't race.
    fileParallelism: false,
  },
});
