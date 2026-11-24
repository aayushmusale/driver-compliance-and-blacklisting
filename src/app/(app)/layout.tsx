import { LogOut, ShieldCheck } from "lucide-react";
import { SignOutButton, UserButton } from "@clerk/nextjs";
import { requireUser, roleLabel } from "@/lib/auth";
import { isAdmin, isTop } from "@/lib/roles";
import { openConcernCount, pendingAccessCount, runScheduledChecks, unreadCount } from "@/lib/service";
import { MobileMenu, Nav, type NavItem } from "@/components/nav";

export const dynamic = "force-dynamic";

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-primary text-white"><ShieldCheck className="h-5 w-5" /></div>
      <div className="leading-tight">
        <div className="font-display text-[1.05rem] font-semibold tracking-tight text-white">Driver Compliance</div>
        <div className="text-[0.7rem] text-white/50">Supreme Facilities</div>
      </div>
    </div>
  );
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser();
  await runScheduledChecks(); // stands in for the scheduled daily check; throttled and idempotent
  const unread = await unreadCount(u);
  const where = u.site_name ?? u.cluster_name ?? "All sites";
  const items: NavItem[] = [
    { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
    { href: "/drivers", label: u.role === "SUPERVISOR" ? "My site's drivers" : "Driver vault", icon: "drivers" },
    ...(u.role === "SUPERVISOR" ? [{ href: "/check", label: "Blacklist check", icon: "check" } as NavItem, { href: "/drivers/new", label: "Add driver", icon: "add" } as NavItem] : []),
    // DGM gets no concern notifications; the open-concern count on this item replaces them
    { href: "/concerns", label: "Concerns", icon: "concerns", badge: isTop(u) ? await openConcernCount(u) : 0 },
    { href: "/notifications", label: "Notifications", icon: "notifications", badge: unread },
    ...(isAdmin(u) ? [{ href: "/audit", label: "Audit trail", icon: "audit" } as NavItem] : []),
    ...(isAdmin(u) ? [{ href: "/admin", label: "Admin", icon: "admin", badge: await pendingAccessCount(u) } as NavItem] : []),
  ];
  const who = (
    <div className="border-t border-white/10 pt-4">
      <div className="flex items-center gap-3">
        <UserButton />
        <div className="min-w-0 leading-tight">
          <div className="truncate text-sm font-medium text-white">{u.name}</div>
          <div className="truncate text-xs text-white/55">{roleLabel(u.role)} · {where}</div>
        </div>
      </div>
      <SignOutButton redirectUrl="/sign-in">
        <button type="button" className="plain mt-4 !flex !w-full !items-center !justify-start !gap-2 !rounded-lg !px-3 !py-2 !text-sm !font-medium !text-white/65 hover:!bg-white/[0.06] hover:!text-white"><LogOut className="h-4 w-4" />Sign out</button>
      </SignOutButton>
    </div>
  );
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      <MobileMenu items={items} brand={<Brand />} footer={who} />
      <aside className="sticky top-0 hidden h-screen flex-col gap-8 bg-ink px-4 py-6 lg:flex">
        <div className="px-2"><Brand /></div>
        <Nav items={items} />
        <div className="mt-auto px-2">{who}</div>
      </aside>
      <main className="page-in">{children}</main>
    </div>
  );
}
