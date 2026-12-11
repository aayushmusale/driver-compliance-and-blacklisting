import { BellOff, CheckCheck } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { myNotifications } from "@/lib/service";
import { openNotificationAction, readAllAction } from "@/app/actions";
import { PageHeader, Section } from "@/components/ui";
import { cn } from "@/lib/utils";

const LABEL: Record<string, string> = {
  EXPIRED: "License expired", EXPIRING: "License expiring", BLACKLIST: "Blacklisted", UNBLOCK: "Unblocked",
  CONCERN: "New concern", CONCERN_UPDATE: "Concern update", INCOMPLETE_PROFILE: "Profile incomplete", SHEET_IMPORT: "Sheet import", CONCERN_ESCALATED: "Concern escalated",
};
const TONE: Record<string, string> = { EXPIRED: "bg-red-600", BLACKLIST: "bg-red-900", EXPIRING: "bg-amber-500", CONCERN: "bg-amber-500", INCOMPLETE_PROFILE: "bg-amber-500", CONCERN_ESCALATED: "bg-red-700" };

// The whole row is the button: opening it goes to the driver and marks the notification read.
function Item({ n }: { n: { id: number; kind: string; message: string; read: boolean; created_at: Date; driver_id: number | null } }) {
  return (
    <li>
      <form action={openNotificationAction}>
        <input type="hidden" name="id" value={n.id} />
        <button className={cn("plain group !flex !w-full !items-start !gap-4 !rounded-lg !px-3 !py-4 !text-left !font-normal hover:!bg-primary/[0.04]", n.read && "!text-muted-foreground")}>
          <span className={cn("mt-2 h-2 w-2 shrink-0 rounded-full", n.read ? "bg-transparent ring-1 ring-border" : (TONE[n.kind] ?? "bg-primary"))} aria-label={n.read ? "read" : "unread"} />
          <span className="min-w-0 flex-1">
            <span className={cn("block text-xs font-semibold uppercase tracking-[0.06em]", n.read ? "text-muted-foreground" : "text-foreground/70")}>{LABEL[n.kind] ?? n.kind.replace("_", " ")}</span>
            <span className={cn("mt-0.5 block max-w-[70ch] whitespace-normal", !n.read && "font-medium text-foreground")}>{n.message}</span>
          </span>
          <span className="shrink-0 pt-0.5 text-right text-xs text-muted-foreground">
            {new Date(n.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            {n.driver_id && <span className="mt-1 block font-medium text-primary opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">Open driver</span>}
          </span>
        </button>
      </form>
    </li>
  );
}

export default async function Notifications() {
  const u = await requireUser();
  const rows = await myNotifications(u);
  const unread = rows.filter((n) => !n.read);
  const read = rows.filter((n) => n.read);
  return (
    <>
      <PageHeader title="Notifications" actions={unread.length > 0 ? <form action={readAllAction}><button className="ghost"><CheckCheck className="h-4 w-4" />Mark all as read</button></form> : undefined}>
        Licenses expiring within 60 days or expired, concerns raised, blacklist updates and incomplete profiles. Open one to read it and mark it read.
      </PageHeader>

      <Section title="Unread" meta={unread.length} className="mt-0">
        {unread.length === 0 ? (
          <div className="flex flex-col items-center gap-3 border-b py-14 text-center"><BellOff className="h-8 w-8 text-muted-foreground/60" /><p className="font-medium">You are all caught up</p></div>
        ) : <ul className="divide-y">{unread.map((n) => <Item key={n.id} n={n} />)}</ul>}
      </Section>

      {read.length > 0 && (
        <Section title="Earlier" meta={read.length}>
          <ul className="divide-y">{read.map((n) => <Item key={n.id} n={n} />)}</ul>
        </Section>
      )}
    </>
  );
}
