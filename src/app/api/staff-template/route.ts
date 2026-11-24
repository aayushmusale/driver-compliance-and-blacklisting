import { currentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/roles";
import { prisma } from "@/lib/prisma";
import { buildStaffTemplate } from "@/lib/staff-import";

// The blank staff sheet for the Admin to fill in. The Site and Cluster dropdowns hold the names that exist right now.
export async function GET() {
  const u = await currentUser();
  if (!u || !isAdmin(u)) return new Response("Forbidden", { status: 403 });
  const [sites, clusters] = await Promise.all([prisma.site.findMany({ orderBy: { name: "asc" } }), prisma.cluster.findMany({ orderBy: { name: "asc" } })]);
  const file = await buildStaffTemplate(sites.map((s) => s.name), clusters.map((c) => c.name));
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="staff-upload-template.xlsx"',
      "Cache-Control": "no-store",
    },
  });
}
