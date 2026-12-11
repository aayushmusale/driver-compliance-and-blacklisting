import path from "path";
import { currentUser } from "@/lib/auth";
import { getFile } from "@/lib/storage";
import { getDriver, inScope, audit, latestDocument } from "@/lib/service";

// Private document access: authorised on the server for every download, and logged.
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) return new Response("Unauthorized", { status: 401 });
  const d = await getDriver(Number((await params).id));
  if (!d || !inScope(u, d)) return new Response("Forbidden", { status: 403 });
  const doc = await latestDocument(d.id);
  if (!doc) return new Response("No document", { status: 404 });
  await audit(u.id, "DOCUMENT_VIEWED", d.id, doc.name);
  const ext = path.extname(doc.key).toLowerCase();
  const type = ext === ".pdf" ? "application/pdf" : ext === ".png" ? "image/png" : "image/jpeg";
  return new Response(new Uint8Array(await getFile(doc.key)), { headers: { "Content-Type": type, "Cache-Control": "private, no-store" } });
}
