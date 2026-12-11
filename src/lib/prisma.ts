import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";
import * as enums from "@/generated/prisma/enums";

// One client per server process. Next.js dev reloads modules, so the client is kept on globalThis. It is also stamped with the
// model list it was generated for: after `prisma generate` adds a model, the dev server builds a fresh client instead of
// keeping an old one that does not know the new tables ("Cannot read properties of undefined (reading 'count')"). The enum values are
// part of the stamp too: a new value (e.g. a notification kind) is otherwise rejected by the old client ("Expected NotificationKind").
const g = globalThis as unknown as { __prisma?: PrismaClient; __prismaSig?: string };
const signature = Object.keys(Prisma.ModelName).sort().join(",") + "|" + JSON.stringify(enums);

if (!g.__prisma || g.__prismaSig !== signature) {
  void g.__prisma?.$disconnect().catch(() => undefined);
  g.__prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  g.__prismaSig = signature;
}

export const prisma: PrismaClient = g.__prisma;

export { Prisma };
/** Either the shared client or the client handed to a $transaction callback. */
export type Db = Prisma.TransactionClient;
