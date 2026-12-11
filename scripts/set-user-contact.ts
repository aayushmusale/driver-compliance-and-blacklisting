// Sets the sign-in phone / email of a user, or creates the ADMIN. A Clerk login is linked to a user by these.
//   npx tsx scripts/set-user-contact.ts "NAKUL JADHAV" --phone 9876543210 --email nakul@example.com
//   npx tsx scripts/set-user-contact.ts "FULL NAME" --create-admin --phone 9876543210
//   npx tsx scripts/set-user-contact.ts "SUPER ADMIN" --create-super-admin --email name@example.com   (the top role: last stop of an unanswered concern)
//   npx tsx scripts/set-user-contact.ts --list-missing        users with neither phone nor email
// Name must match exactly one user (case-insensitive). Phone = 10 digits. Changing a contact unlinks nothing by itself.
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { isValidPhone, normalizePhone } from "../src/lib/status";

const a = process.argv.slice(2);
const flag = (n: string) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
const name = a.find((x) => !x.startsWith("--") && a[a.indexOf(x) - 1] !== "--phone" && a[a.indexOf(x) - 1] !== "--email")?.replace(/\s+/g, " ").trim().toUpperCase();
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

(async () => {
  try {
    if (a.includes("--list-missing")) {
      const rows = await prisma.user.findMany({ where: { phone: null, email: null }, include: { site: true, cluster: true }, orderBy: [{ role: "asc" }, { name: "asc" }] });
      for (const u of rows) console.log(`${u.role.padEnd(15)} ${u.name.padEnd(34)} ${u.site?.name ?? u.cluster?.name ?? ""}`);
      console.log(`${rows.length} user(s) without a sign-in phone or email`);
      return;
    }
    if (!name) throw new Error('Give the user\'s name, e.g. "NAKUL JADHAV" (or --list-missing).');
    const phoneRaw = flag("--phone"), emailRaw = flag("--email");
    const phone = phoneRaw ? normalizePhone(phoneRaw) : undefined, email = emailRaw?.trim().toLowerCase();
    if (phone !== undefined && !isValidPhone(phone)) throw new Error("Phone must be 10 digits.");
    if (email !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Email looks invalid.");
    if (phone === undefined && email === undefined) throw new Error("Give --phone and/or --email.");

    let user = (await prisma.user.findMany({ where: { name: { equals: name, mode: "insensitive" } } }));
    if (a.includes("--create-admin") || a.includes("--create-super-admin")) {
      const role = a.includes("--create-super-admin") ? "SUPER_ADMIN" : "ADMIN";
      if (user.length) throw new Error(`A user named ${name} already exists (${user[0].role}).`);
      const created = await prisma.user.create({ data: { name, role, phone, email } });
      await prisma.audit.create({ data: { action: "USER_CREATED", detail: `${role} ${name} created` } });
      console.log(`Created ${role} ${created.name} (id ${created.id}).`);
      return;
    }
    if (user.length !== 1) throw new Error(user.length ? `${user.length} users are named ${name}; refusing to guess.` : `No user named ${name}.`);
    const u = await prisma.user.update({ where: { id: user[0].id }, data: { ...(phone !== undefined ? { phone } : {}), ...(email !== undefined ? { email } : {}) } });
    await prisma.audit.create({ data: { action: "USER_CONTACT_SET", detail: `${u.name}: sign-in contact updated${phone ? " (phone)" : ""}${email ? " (email)" : ""}` } });
    console.log(`Updated ${u.name} (${u.role}).`);
  } catch (e: any) {
    console.error(e.code === "P2002" ? "That phone/email already belongs to another user." : e.message);
    process.exitCode = 1;
  } finally { await prisma.$disconnect(); }
})();
