import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";

// One client per server process (Next.js dev reloads modules, so keep it on globalThis).
const g = globalThis as unknown as { __prisma?: PrismaClient };

export const prisma: PrismaClient =
  g.__prisma ?? (g.__prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) }));

export { Prisma };
/** Either the shared client or the client handed to a $transaction callback. */
export type Db = Prisma.TransactionClient;
