"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Users, UserPlus, MessageSquareWarning, Bell, ScrollText, Settings, ShieldQuestion, Menu, X } from "lucide-react";
import { cn } from "@/lib/utils";

const ICONS = { check: ShieldQuestion, dashboard: LayoutDashboard, drivers: Users, add: UserPlus, concerns: MessageSquareWarning, notifications: Bell, audit: ScrollText, admin: Settings };
export type NavItem = { href: string; label: string; icon: keyof typeof ICONS; badge?: number };

export function Nav({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const path = usePathname();
  return (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {items.map((i) => {
        const Icon = ICONS[i.icon];
        const active = i.href === "/drivers" ? path.startsWith("/drivers") && path !== "/drivers/new" : path === i.href || path.startsWith(i.href + "/");
        return (
          <Link key={i.href} href={i.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
            className={cn("group flex items-center gap-3 rounded-lg px-3 py-2.5 text-[0.9rem] font-medium no-underline transition-colors hover:no-underline",
              active ? "bg-white/[0.1] text-white" : "text-white/65 hover:bg-white/[0.06] hover:text-white")}>
            <Icon className={cn("h-[18px] w-[18px] shrink-0 transition-colors", active ? "text-red-400" : "text-white/45 group-hover:text-white/80")} />
            <span className="flex-1">{i.label}</span>
            {!!i.badge && <span className="min-w-[1.35rem] rounded-md bg-primary px-1.5 text-center text-[0.7rem] font-bold leading-5 text-white tabular-nums">{i.badge}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

/** Below the desktop breakpoint the sidebar becomes a top bar with a menu that closes when you navigate. */
export function MobileMenu({ items, brand, footer }: { items: NavItem[]; brand: React.ReactNode; footer: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [open]);
  return (
    <div className="sticky top-0 z-30 bg-ink text-white lg:hidden">
      <div className="flex items-center justify-between px-5 py-3">
        {brand}
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? "Close menu" : "Open menu"}
          className="!min-h-0 !rounded-lg !bg-white/10 !p-2 !text-white hover:!bg-white/20">
          {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>
      {open && (
        <div className="absolute inset-x-0 top-full flex max-h-[calc(100dvh-4rem)] flex-col gap-6 overflow-y-auto bg-ink px-5 pb-6 pt-2 shadow-xl">
          <Nav items={items} onNavigate={() => setOpen(false)} />
          {footer}
        </div>
      )}
    </div>
  );
}
