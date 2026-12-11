// Base data for the REAL database: one cluster, the pilot site and placeholder accounts.
// No demo drivers here. Safe to run more than once (it never creates duplicates).
//
// Placeholders: the real cluster mapping and the real people are not known yet.
// The DGM renames/remaps in Admin; real accounts arrive with auth in Phase 3.
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  // Sites, supervisors, the Senior Manager and drivers come from the employee import (scripts/import-employees.ts).
  // The seed only guarantees a cluster and a DGM exist, and never recreates anything that was renamed or replaced.
  if (!(await prisma.cluster.count())) await prisma.cluster.create({ data: { name: "Cluster 1 (placeholder)" } });
  if (!(await prisma.user.count({ where: { role: "DGM" } }))) await prisma.user.create({ data: { name: "DGM (placeholder)", role: "DGM" } });

  console.log(
    `Seed OK: ${await prisma.cluster.count()} cluster(s), ${await prisma.site.count()} sites, ${await prisma.user.count()} users, ${await prisma.driver.count()} drivers.`,
  );
}

main().finally(() => prisma.$disconnect());
