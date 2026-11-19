import { execSync } from "child_process";
import { Client } from "pg";
import { baseDatabaseUrl, testDatabaseUrl, TEST_DB_NAME } from "./test-db";

// Runs once before the suite: make sure the throwaway test database exists and has the current schema.
export default async function setup() {
  const admin = new Client({ connectionString: baseDatabaseUrl() });
  await admin.connect();
  try {
    const found = await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [TEST_DB_NAME]);
    if (!found.rowCount) await admin.query(`CREATE DATABASE "${TEST_DB_NAME}"`);
  } finally {
    await admin.end();
  }
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: testDatabaseUrl() }, stdio: "pipe" });
}
