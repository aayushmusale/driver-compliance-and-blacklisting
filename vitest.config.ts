import fs from "fs";
import os from "os";
import path from "path";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./tests/test-db";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(process.cwd(), "src") } },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    // all files share one database, so run them one after another
    fileParallelism: false,
    testTimeout: 20000,
    env: {
      DATABASE_URL: testDatabaseUrl(),
      DRIVER_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "driver-tests-")), // uploaded test files land here, not in ./data
    },
  },
});
