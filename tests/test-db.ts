import "dotenv/config";

/** The throwaway database the tests run against: same server as DATABASE_URL, database name "app_test". Never the real one. */
export const TEST_DB_NAME = "app_test";

export function baseDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see .env).");
  return url;
}

export function testDatabaseUrl(): string {
  const u = new URL(baseDatabaseUrl());
  u.pathname = "/" + TEST_DB_NAME;
  return u.toString();
}
