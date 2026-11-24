"use client";
import { useRef, useState, useTransition } from "react";
import { CheckCircle2, Download, FileSpreadsheet, Loader2, XCircle } from "lucide-react";
import { importStaffAction, previewStaffAction, type StaffUploadView } from "@/app/actions";
import { Badge } from "@/components/ui/badge";

const ROLE = { SUPERVISOR: "Supervisor", SENIOR_MANAGER: "Senior Manager", DGM: "DGM" } as const;

/** Check the sheet first (nothing is saved), then import. The same file is sent again on import and re-checked on the server. */
export function StaffUpload() {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [view, setView] = useState<StaffUploadView | null>(null);
  const [pending, start] = useTransition();

  const send = (action: typeof previewStaffAction) => {
    if (!file) return;
    const f = new FormData(); f.set("file", file);
    start(async () => { setView(await action(f)); });
  };
  const changes = view?.items.filter((i) => i.action !== "unchanged").length ?? 0;
  const clean = !!view && !view.fileError && view.errors.length === 0 && !view.imported;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <a href="/api/staff-template" download className="btn ghost"><Download className="h-4 w-4" />Download the blank template</a>
        <span className="text-sm text-muted-foreground">Fill it in, then upload it here.</span>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-label="Staff sheet (.xlsx)" className="!w-auto min-w-[18rem]"
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setView(null); }} />
        <button type="button" disabled={!file || pending} onClick={() => send(previewStaffAction)}>
          {pending && !view ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}Check file
        </button>
      </div>

      <div aria-live="polite">
        {view?.fileError && <div className="msg err mt-6" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{view.fileError}</div>}

        {view && !view.fileError && view.errors.length > 0 && (
          <div className="mt-6">
            <div className="msg err !mb-3" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" /><span><b>{view.errors.length} problem{view.errors.length === 1 ? "" : "s"} found. Nothing was imported.</b> Fix these rows in the sheet and upload it again.</span></div>
            <ul className="list max-w-3xl text-sm">{view.errors.map((e, i) => <li key={i} className="!py-2"><b className="mr-2 font-semibold">Row {e.row}</b>{e.message}</li>)}</ul>
          </div>
        )}

        {view?.imported && (
          <div className="msg ok mt-6" role="status"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span><b>Import complete.</b> {view.imported.created} added, {view.imported.updated} updated{view.imported.granted ? `, ${view.imported.granted} waiting access request${view.imported.granted === 1 ? "" : "s"} granted` : ""}. These people can sign in with their email now.</span></div>
        )}

        {clean && (
          <div className="mt-6">
            <p className="mb-3 text-sm"><b>{view!.items.filter((i) => i.action === "create").length}</b> new, <b>{view!.items.filter((i) => i.action === "update").length}</b> existing people updated, {view!.items.filter((i) => i.action === "unchanged").length} unchanged. <span className="text-muted-foreground">Nothing is saved yet.</span></p>
            <div className="overflow-x-auto">
              <table>
                <thead><tr><th>Row</th><th>Name</th><th>Role</th><th>Site or cluster</th><th>Email</th><th>Contact</th><th>Result</th></tr></thead>
                <tbody>{view!.items.map((i) => (
                  <tr key={i.row}>
                    <td className="tabular-nums">{i.row}</td><td className="font-medium">{i.name}</td><td>{ROLE[i.role]}</td><td>{i.where}</td><td>{i.email}</td><td className="whitespace-nowrap">{i.phone}</td>
                    <td>{i.action === "create" ? <Badge variant="success">New person</Badge> : i.action === "update" ? <Badge variant="warning">Update</Badge> : <Badge variant="neutral">No change</Badge>}{i.note && <span className="mt-0.5 block text-xs text-muted-foreground">{i.note}</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button type="button" disabled={pending || changes === 0} onClick={() => send(importStaffAction)}>
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Import {changes} {changes === 1 ? "person" : "people"}
              </button>
              {changes === 0 && <span className="mut">Everything in this sheet is already up to date.</span>}
              <button type="button" className="ghost" onClick={() => { setView(null); setFile(null); if (input.current) input.current.value = ""; }}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
