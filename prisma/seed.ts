// Base data for the REAL database: one cluster, the pilot site and placeholder accounts.
// No demo drivers here. Safe to run more than once (it never creates duplicates).
//
// Placeholders: the real cluster mapping and the real people are not known yet.
// The DGM renames/remaps in Admin; real accounts arrive with auth in Phase 3.
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

const SITE = "BAJAJ CHAKAN PLANT 1";

async function main() {
  const cluster =
    (await prisma.cluster.findFirst({ where: { name: "Cluster 1 (placeholder)" } })) ??
    (await prisma.cluster.create({ data: { name: "Cluster 1 (placeholder)" } }));

  const site = await prisma.site.upsert({
    where: { name: SITE },
    update: {},
    create: { name: SITE, clusterId: cluster.id },
  });

  const users = [
    { name: "DGM (placeholder)", role: "DGM" as const },
    { name: "Senior Manager - Cluster 1 (placeholder)", role: "SENIOR_MANAGER" as const, clusterId: cluster.id },
    { name: `Supervisor - ${SITE} (placeholder)`, role: "SUPERVISOR" as const, siteId: site.id },
  ];
  for (const u of users) {
    const exists = await prisma.user.findFirst({ where: { name: u.name, role: u.role } });
    if (!exists) await prisma.user.create({ data: u });
  }

  console.log(
    `Seed OK: ${await prisma.cluster.count()} cluster, ${await prisma.site.count()} site, ${await prisma.user.count()} users, ${await prisma.driver.count()} drivers.`,
  );
}

main().finally(() => prisma.$disconnect());
