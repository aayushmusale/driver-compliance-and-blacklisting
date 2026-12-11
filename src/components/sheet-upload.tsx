"use client";
import { useId, useRef, useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload, X, XCircle } from "lucide-react";
import { importSheetAction, previewSheetAction, type SheetView, type StaffUploadView } from "@/app/actions";
import type { SfmView } from "@/lib/sfm-import";
import { Badge } from "@/components/ui/badge";

const ROLE = { SUPERVISOR: "Supervisor", SENIOR_MANAGER: "Senior Manager", DGM: "DGM" } as const;
const SHOW = 200; // rows listed in the preview; the counts above always cover every row

const fileSize = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** One upload for the Admin: check the sheet first (nothing is saved), then import. The same file is sent again on import and re-checked on the server. */
export function SheetUpload() {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [view, setView] = useState<SheetView | null>(null);
  const [pending, start] = useTransition();

  const send = (action: typeof previewSheetAction, confirmed = false, managers: Record<string, string> = {}) => {
    if (!file) return;
    const f = new FormData(); f.set("file", file); if (confirmed) f.set("confirm", "yes");
    for (const [site, id] of Object.entries(managers)) f.set(`manager:${site}`, id);
    start(async () => { setView(await action(f)); });
  };
  const clearFile = () => { setFile(null); setView(null); if (input.current) input.current.value = ""; };
  const reset = () => { setView(null); setFile(null); if (input.current) input.current.value = ""; };

  return (
    <div>
      <p className="max-w-3xl text-sm text-muted-foreground">
        Upload the SFM employee workbook as it comes (all columns, every row): the drivers, their units and the supervisors are read from it.
        To add Senior Managers, the DGM or supervisors with their email, upload the staff template instead.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input ref={input} id={inputId} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="peer sr-only"
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setView(null); }} />
        {!file ? (
          <label htmlFor={inputId} className="btn ghost cursor-pointer peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:[outline-color:hsl(var(--ring)/.55)]"><Upload className="h-4 w-4" />Choose the workbook (.xlsx)</label>
        ) : (
          <label htmlFor={inputId} className="inline-flex min-h-[2.5rem] cursor-pointer items-center gap-2 rounded-lg border border-input bg-card pl-3 pr-1.5 text-sm transition hover:border-[hsl(30_10%_62%)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:[outline-color:hsl(var(--ring)/.55)]" title="Click to choose a different file">
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="max-w-[16rem] truncate font-medium">{file.name}</span>
            <span className="text-xs text-muted-foreground">{fileSize(file.size)}</span>
            <button type="button" className="plain ml-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground" onClick={(e) => { e.stopPropagation(); clearFile(); }} aria-label="Remove the selected file" disabled={pending}>
              <X className="h-3.5 w-3.5" />
            </button>
          </label>
        )}
        <button type="button" className={view ? "ghost" : undefined} disabled={!file || pending} onClick={() => send(previewSheetAction)}>
          {pending && !view ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}Check file
        </button>
        <a href="/api/staff-template" download className="btn ghost"><Download className="h-4 w-4" />Staff template</a>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Excel workbook (.xlsx) only. Checking a file never saves anything &mdash; only Import does.</p>

      <div aria-live="polite">
        {view?.layout === "none" && <Fail text={view.fileError} />}
        {view?.layout === "staff" && <StaffView v={view.staff} pending={pending} onImport={() => send(importSheetAction)} onCancel={reset} />}
        {view?.layout === "sfm" && <SfmResult v={view.sfm} pending={pending} onImport={(managers) => send(importSheetAction, true, managers)} onCancel={reset} />}
      </div>
    </div>
  );
}

const Fail = ({ text }: { text: string }) => <div className="msg err mt-6" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{text}</div>;

// ---------------------------------------------------------------- the raw SFM workbook
function SfmResult({ v, pending, onImport, onCancel }: { v: SfmView; pending: boolean; onImport: (managers: Record<string, string>) => void; onCancel: () => void }) {
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  if (v.fileError) return <Fail text={v.fileError} />;
  const created = v.drivers.filter((d) => d.action === "create"), updated = v.drivers.filter((d) => d.action === "update"), same = v.drivers.filter((d) => d.action === "unchanged");
  const supNew = v.supervisors.filter((s) => s.action === "create");
  const todo = created.length + updated.length + supNew.length;
  const listed = [...created, ...updated];
  const needManager = v.newSites.filter((x) => !x.manager && !picks[x.name]);

  if (v.imported) {
    const i = v.imported;
    return (
      <div className="msg ok mt-6" role="status"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
        <span><b>Import complete.</b> {i.driversCreated} driver{i.driversCreated === 1 ? "" : "s"} added, {i.driversUpdated} updated, {i.supervisorsCreated} supervisor{i.supervisorsCreated === 1 ? "" : "s"} added, {i.unitsCreated} new unit{i.unitsCreated === 1 ? "" : "s"}{i.sitesCreated ? `, ${i.sitesCreated} new site${i.sitesCreated === 1 ? "" : "s"} (set each site's cluster and supervisor under Admin)` : ""}.
          {i.alerts ? ` ${i.alerts} profile alert${i.alerts === 1 ? "" : "s"} sent to site supervisors (no mobile number).` : ""} {v.skipped.length ? `${v.skipped.length} row${v.skipped.length === 1 ? " was" : "s were"} not imported (listed below).` : ""}</span>
        {v.skipped.length > 0 && <Skipped v={v} />}
      </div>
    );
  }

  return (
    <div className="mt-6">
      <p className="mb-1 text-sm">
        <b>{v.rowsRead}</b> rows read from the sheet &ldquo;{v.sheet}&rdquo;: <b>{created.length}</b> new drivers, <b>{updated.length}</b> existing drivers updated, {same.length} unchanged, <b>{supNew.length}</b> new supervisors, <b>{v.skipped.length}</b> not imported.
        <span className="text-muted-foreground"> Nothing is saved yet.</span>
      </p>
      {v.ignored.length > 0 && <p className="mb-4 text-sm text-muted-foreground">Not drivers or supervisors, so left out: {v.ignored.map((x) => `${x.designation} (${x.count})`).join(", ")}.</p>}

      {v.newSites.length > 0 && (
        <div className="msg warn !mb-4" role="alert"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span><b>This sheet has {v.newSites.length} site{v.newSites.length === 1 ? "" : "s"} that {v.newSites.length === 1 ? "does" : "do"} not exist yet.</b> Importing will create {v.newSites.length === 1 ? "it" : "them"}, named after the Customer Name:
            <ul className="mt-2 list-disc space-y-2.5 pl-5">{v.newSites.map((x) => (
              <li key={x.name}><b>{x.name}</b> (Driver ID prefix {x.code}): {x.drivers} driver{x.drivers === 1 ? "" : "s"}{x.supervisors ? `, ${x.supervisors} supervisor${x.supervisors === 1 ? "" : "s"}` : ""}{x.units.length ? `; units ${x.units.join(", ")}` : ""}
                <div className="mt-1.5 flex flex-wrap items-center gap-2 font-normal">
                  <span>Senior Manager:</span>
                  {x.manager ? <b>{x.manager.name} (from the sheet)</b> : (
                    <select aria-label={`Senior Manager for ${x.name}`} className="!w-auto" value={picks[x.name] ?? ""} onChange={(e) => setPicks({ ...picks, [x.name]: e.target.value })}>
                      <option value="">Select a Senior Manager…</option>
                      {v.managers.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.cluster}</option>)}
                    </select>
                  )}
                </div></li>
            ))}</ul></span></div>
      )}
      {v.newUnits.length > 0 && (
        <div className="msg warn !mb-4" role="alert"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span><b>New unit{v.newUnits.length === 1 ? "" : "s"} at existing sites:</b> {v.newUnits.map((x) => `${x.unit} (${x.site})`).join("; ")}.</span></div>
      )}

      {listed.length > 0 && (
        <div className="overflow-x-auto">
          <table>
            <thead><tr><th>Row</th><th>Driver ID</th><th>Name</th><th>Site</th><th>Unit</th><th>Result</th></tr></thead>
            <tbody>{listed.slice(0, SHOW).map((d) => (
              <tr key={d.row}>
                <td className="tabular-nums">{d.row}</td><td className="whitespace-nowrap font-mono text-[0.78rem]">{d.code}</td><td className="font-medium">{d.name}</td><td>{d.site}</td><td>{d.unit ?? "—"}</td>
                <td>{d.action === "create" ? <Badge variant="success">New driver</Badge> : <Badge variant="warning">Update</Badge>}<span className="mt-0.5 block text-xs text-muted-foreground">{d.changes.join("; ")}</span></td>
              </tr>
            ))}</tbody>
          </table>
          {listed.length > SHOW && <p className="mt-2 text-sm text-muted-foreground">Showing the first {SHOW} of {listed.length} drivers that will change.</p>}
        </div>
      )}

      {supNew.length > 0 && (
        <details className="mt-5"><summary className="cursor-pointer text-sm font-medium">{supNew.length} new supervisor{supNew.length === 1 ? "" : "s"} (no email yet, so they cannot sign in until the staff sheet adds one)</summary>
          <ul className="list mt-2 max-w-3xl text-sm">{supNew.map((s) => <li key={s.row} className="!py-1.5"><b className="mr-2 font-semibold">Row {s.row}</b>{s.name} · {s.site}</li>)}</ul></details>
      )}
      {v.skipped.length > 0 && <details className="mt-5"><summary className="cursor-pointer text-sm font-medium">{v.skipped.length} row{v.skipped.length === 1 ? "" : "s"} will NOT be imported</summary><Skipped v={v} /></details>}
      {v.flags.length > 0 && (
        <details className="mt-5"><summary className="cursor-pointer text-sm font-medium">{v.flags.length} thing{v.flags.length === 1 ? "" : "s"} to review (imported as described)</summary>
          <ul className="list mt-2 max-w-3xl text-sm">{v.flags.map((x, i) => <li key={i} className="!py-1.5">{x.row ? <b className="mr-2 font-semibold">Row {x.row}</b> : null}{x.name}{x.site ? ` · ${x.site}` : ""}: {x.why}</li>)}</ul></details>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button type="button" disabled={pending || todo === 0 || needManager.length > 0} onClick={() => setConfirming(true)}>Import {todo} change{todo === 1 ? "" : "s"}</button>
        {needManager.length > 0 && <span className="mut">Select a Senior Manager for {needManager.map((x) => x.name).join(", ")} to continue.</span>}
        {todo === 0 && <span className="mut">Everything importable in this sheet is already up to date.</span>}
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
      </div>

      {confirming && (
        <div className="msg warn mt-4" role="alertdialog" aria-label="Confirm the import"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p><b>Confirm: save this to the database?</b></p>
            <ul className="mt-1 list-disc pl-5 text-sm">
              {v.newSites.length > 0 && <li>Create <b>{v.newSites.length}</b> new site{v.newSites.length === 1 ? "" : "s"}: {v.newSites.map((x) => `${x.name} (Senior Manager ${x.manager?.name ?? v.managers.find((m) => String(m.id) === picks[x.name])?.name ?? "?"})`).join(", ")}</li>}
              {(v.newUnits.length > 0 || v.newSites.some((x) => x.units.length)) && <li>Create <b>{v.newUnits.length + v.newSites.reduce((a, x) => a + x.units.length, 0)}</b> new unit{v.newUnits.length + v.newSites.reduce((a, x) => a + x.units.length, 0) === 1 ? "" : "s"}</li>}
              {created.length > 0 && <li>Add <b>{created.length}</b> new driver{created.length === 1 ? "" : "s"}</li>}
              {updated.length > 0 && <li>Update <b>{updated.length}</b> existing driver{updated.length === 1 ? "" : "s"} (the sheet replaces their mobile, birth date and unit; old values are kept in the audit trail)</li>}
              {supNew.length > 0 && <li>Add <b>{supNew.length}</b> supervisor{supNew.length === 1 ? "" : "s"} (no email yet)</li>}
            </ul>
            <div className="mt-3 flex flex-wrap gap-3">
              <button type="button" disabled={pending} onClick={() => onImport(picks)}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Yes, create and import</button>
              <button type="button" className="ghost" disabled={pending} onClick={() => setConfirming(false)}>Go back</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const Skipped = ({ v }: { v: SfmView }) => (
  <ul className="list mt-2 max-w-3xl text-sm">{v.skipped.slice(0, 300).map((x, i) => <li key={i} className="!py-1.5"><b className="mr-2 font-semibold">Row {x.row}</b>{x.name}: {x.why}</li>)}</ul>
);

// ---------------------------------------------------------------- the staff template
function StaffView({ v, pending, onImport, onCancel }: { v: StaffUploadView; pending: boolean; onImport: () => void; onCancel: () => void }) {
  const changes = v.items.filter((i) => i.action !== "unchanged").length;
  const clean = !v.fileError && v.errors.length === 0 && !v.imported;
  return (
    <>
      {v.fileError && <Fail text={v.fileError} />}
      {!v.fileError && v.errors.length > 0 && (
        <div className="mt-6">
          <div className="msg err !mb-3" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" /><span><b>{v.errors.length} problem{v.errors.length === 1 ? "" : "s"} found. Nothing was imported.</b> Fix these rows in the sheet and upload it again.</span></div>
          <ul className="list max-w-3xl text-sm">{v.errors.map((e, i) => <li key={i} className="!py-2"><b className="mr-2 font-semibold">Row {e.row}</b>{e.message}</li>)}</ul>
        </div>
      )}
      {v.imported && (
        <div className="msg ok mt-6" role="status"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span><b>Import complete.</b> {v.imported.created} added, {v.imported.updated} updated{v.imported.granted ? `, ${v.imported.granted} waiting access request${v.imported.granted === 1 ? "" : "s"} granted` : ""}. These people can sign in with their email now.</span></div>
      )}
      {clean && (
        <div className="mt-6">
          <p className="mb-3 text-sm"><b>{v.items.filter((i) => i.action === "create").length}</b> new, <b>{v.items.filter((i) => i.action === "update").length}</b> existing people updated, {v.items.filter((i) => i.action === "unchanged").length} unchanged. <span className="text-muted-foreground">Nothing is saved yet.</span></p>
          <div className="overflow-x-auto">
            <table>
              <thead><tr><th>Row</th><th>Name</th><th>Role</th><th>Site or cluster</th><th>Email</th><th>Contact</th><th>Result</th></tr></thead>
              <tbody>{v.items.map((i) => (
                <tr key={i.row}>
                  <td className="tabular-nums">{i.row}</td><td className="font-medium">{i.name}</td><td>{ROLE[i.role]}</td><td>{i.where}</td><td>{i.email}</td><td className="whitespace-nowrap">{i.phone}</td>
                  <td>{i.action === "create" ? <Badge variant="success">New person</Badge> : i.action === "update" ? <Badge variant="warning">Update</Badge> : <Badge variant="neutral">No change</Badge>}{i.note && <span className="mt-0.5 block text-xs text-muted-foreground">{i.note}</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button type="button" disabled={pending || changes === 0} onClick={onImport}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Import {changes} {changes === 1 ? "person" : "people"}</button>
            {changes === 0 && <span className="mut">Everything in this sheet is already up to date.</span>}
            <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          </div>
        </div>
      )}
    </>
  );
}
