import "dotenv/config";
import { defineConfig } from "prisma/config";

// `generate` (run from postinstall on every deploy) needs no live datasource, so this reads
// process.env directly instead of the config package's env() helper, which throws when the
// variable is unset — exactly the case during a build where only DATABASE_URL at runtime matters.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  datasource: { url: process.env.DATABASE_URL },
});
