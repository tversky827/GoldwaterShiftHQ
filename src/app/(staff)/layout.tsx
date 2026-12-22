import { BarChart3, Building2, CalendarDays, CalendarPlus, LayoutGrid, Network, LogOut, Settings, Smartphone, Users } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { BrandLogo, DemoBanner } from "@/components/brand";
import { NavLink } from "@/components/nav-link";
import { OverbookedBar } from "@/components/overbooked-alert";
import { Avatar } from "@/components/ui/primitives";
import { getDb } from "@/db";
import { overbookedAgency } from "@/server/agency-overbooked";
import { requireStaff } from "@/server/context";
import { log } from "@/server/log";
import { kickBackgroundJobs } from "@/server/marketplace/background";
import { hasMarketplaceAccess } from "@/server/marketplace/listings";
import { canSeePool } from "@/server/pool";
import { can, hasOrgWide, type Actor } from "@/server/rbac/access";
import { signOutAction } from "../(public)/actions";

function navFor(actor: Actor) {
  const items: { href: string; label: string; icon: ReactNode }[] = [];
  if (can(actor, "facilities.view")) items.push({ href: "/overview", label: "Overview", icon: <LayoutGrid /> });
  if (can(actor, "schedules.view")) items.push({ href: "/schedule", label: "Schedule", icon: <CalendarDays /> });
  if (hasMarketplaceAccess(actor)) items.push({ href: "/open-shifts", label: "Open shifts", icon: <CalendarPlus /> });
  if (canSeePool(actor)) items.push({ href: "/pool", label: "Regional pool", icon: <Network /> });
  if (can(actor, "facilities.view")) items.push({ href: "/facilities", label: "Facilities", icon: <Building2 /> });
  if (can(actor, "employees.view")) items.push({ href: "/employees", label: "Employees", icon: <Users /> });
  if (can(actor, "reports.view")) items.push({ href: "/reports", label: "Reports", icon: <BarChart3 /> });
  items.push({ href: "/settings", label: "Settings", icon: <Settings /> });
  return items;
}

function roleSummary(actor: Actor) {
  const names = [...new Set(actor.grants.filter((g) => g.roleKey !== "employee").map((g) => g.roleName))];
  return names.join(", ") || "Staff";
}

export default async function StaffLayout({ children }: { children: ReactNode }) {
  const actor = await requireStaff();
  kickBackgroundJobs();
  const nav = navFor(actor);
  // Agency booked over budget = people who will show up unseen: a red bar on every page.
  let overbooked = 0;
  if (can(actor, "schedules.view")) {
    try {
      overbooked = (await overbookedAgency(await getDb(), actor)).length;
    } catch (e) {
      log.error("overbooked.count_failed", { message: (e as Error)?.message });
    }
  }
  return (
    <div className="min-h-dvh">
      {actor.isDemo && <DemoBanner />}
      <div className="lg:flex">
        {/* Sidebar (desktop) */}
        <aside className="sticky top-0 hidden h-dvh w-[248px] shrink-0 flex-col overflow-hidden bg-midnight px-3 py-5 text-white lg:flex">
          <Link href="/" className="relative mb-7 flex items-center px-3" aria-label="Shift HQ home">
            <BrandLogo tone="dark" width={136} />
          </Link>
          <nav className="relative flex flex-1 flex-col gap-0.5" aria-label="Main">
            {nav.map((n) => (
              <NavLink
                key={n.href}
                href={n.href}
                className="relative flex items-center gap-3 rounded-xl px-3 py-2 text-[15px] font-medium text-white/75 transition-colors hover:bg-white/[0.07] hover:text-white [&_svg]:size-[18px] [&_svg]:text-periwinkle/80"
                activeClassName="bg-white/[0.12] !text-white [&_svg]:!text-coral before:absolute before:inset-y-2 before:-left-3 before:w-1 before:rounded-r-full before:bg-coral"
              >
                {n.icon}
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="relative border-t border-white/10 pt-4">
            <div className="flex items-center gap-3 px-3">
              <Avatar name={actor.displayName} className="bg-periwinkle text-midnight" />
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold">{actor.displayName}</div>
                <div className="truncate text-[12px] text-white/60">{roleSummary(actor)}</div>
              </div>
            </div>
            <div className="mt-3 flex flex-col gap-0.5">
              {actor.employeeId && (
                <Link href="/app" className="flex items-center gap-3 rounded-xl px-3 py-2 text-[14px] text-white/75 hover:bg-white/[0.07] hover:text-white [&_svg]:size-4 [&_svg]:text-periwinkle/80">
                  <Smartphone /> My schedule
                </Link>
              )}
              <form action={signOutAction}>
                <button className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[14px] text-white/75 hover:bg-white/[0.07] hover:text-white [&_svg]:size-4 [&_svg]:text-periwinkle/80">
                  <LogOut /> Sign out
                </button>
              </form>
            </div>
          </div>
        </aside>

        {/* Top bar (tablet / phone) */}
        <header className="sticky top-0 z-30 bg-midnight text-white lg:hidden">
          <div className="flex items-center justify-between px-4 py-3">
            <Link href="/" className="flex items-center" aria-label="Shift HQ home">
              <BrandLogo tone="dark" width={120} />
            </Link>
            <form action={signOutAction}>
              <button className="rounded-full p-2 text-white/75 hover:bg-white/10" aria-label="Sign out">
                <LogOut className="size-5" />
              </button>
            </form>
          </div>
          <nav className="flex gap-1 overflow-x-auto px-3 pb-2" aria-label="Main">
            {nav.map((n) => (
              <NavLink key={n.href} href={n.href} className="whitespace-nowrap rounded-full px-3.5 py-1.5 text-[14px] font-medium text-white/75" activeClassName="bg-white !text-midnight">
                {n.label}
              </NavLink>
            ))}
          </nav>
        </header>

        <main className="min-w-0 flex-1 px-5 py-8 sm:px-8 lg:px-12 lg:py-10">
          <div className="mx-auto max-w-[1480px]">
            <OverbookedBar count={overbooked} />
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
