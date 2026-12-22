import { AlertOctagon, ArrowRight } from "lucide-react";
import Link from "next/link";
import { weekStartOf } from "@/lib/tz";
import type { OverbookedItem } from "@/server/agency-overbooked";

const day = (d: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
const weekHref = (i: OverbookedItem) => `/schedule?${new URLSearchParams({ view: "week", facilityId: i.facilityId, week: weekStartOf(i.workDate, 0) })}`;

/** Groups items by building + day + shift so "3 over" shows once with the names. */
function groupItems(items: OverbookedItem[]) {
  const g = new Map<string, { first: OverbookedItem; people: OverbookedItem[] }>();
  for (const i of items) {
    const k = `${i.facilityId}|${i.workDate}|${i.shiftId ?? i.shiftLabel}`;
    const cur = g.get(k);
    if (cur) cur.people.push(i);
    else g.set(k, { first: i, people: [i] });
  }
  return [...g.values()];
}

/**
 * The big red "cancel these" panel. `compact` hides the building name (Schedule page, one building).
 */
export function OverbookedPanel({ items, compact = false, id }: { items: OverbookedItem[]; compact?: boolean; id?: string }) {
  if (!items.length) return null;
  const groups = groupItems(items);
  return (
    <section id={id} className="mb-6 scroll-mt-6 overflow-hidden rounded-2xl border-2 border-critical bg-critical-soft shadow-card" role="alert">
      <div className="flex items-start gap-3 bg-critical px-5 py-3.5 text-white">
        <AlertOctagon className="mt-0.5 size-5 shrink-0" />
        <div>
          <div className="text-[16px] font-extrabold tracking-tight">
            {items.length} agency {items.length === 1 ? "booking is" : "bookings are"} over budget. Cancel {items.length === 1 ? "it" : "them"} in Clipboard
          </div>
          <div className="text-[13px] text-white/90">
            Clipboard booked more people than these shifts need. Our staff and agency already fill the budget, so they aren't on the schedule. If they aren't cancelled, they will show up and get paid.
          </div>
        </div>
      </div>
      <ul className="divide-y divide-critical/15">
        {groups.map(({ first, people }) => (
          <li key={`${first.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-[14px]">
            <span className="min-w-[190px] font-semibold text-ink">
              {!compact && <>{first.building} · </>}
              {day(first.workDate)}
            </span>
            <span className="min-w-[200px] text-ink-2">{first.shiftLabel}</span>
            <span className="tabular font-bold text-critical">
              {first.required !== null ? `${first.filled! + people.length} booked, budget ${first.required}` : "no matching shift in the budget"} · {people.length} to cancel
            </span>
            <span className="min-w-0 flex-1 text-[13px] text-muted">
              {people.map((p) => `${p.workerName ?? "Unnamed"}${p.role ? ` (${p.role === "LVN" ? "LPN" : p.role})` : ""}, ${p.bookedTimes}`).join(" · ")}
            </span>
            {!compact && (
              <Link href={weekHref(first)} className="inline-flex items-center gap-1 text-[13px] font-semibold text-critical hover:underline">
                Schedule <ArrowRight className="size-3.5" />
              </Link>
            )}
          </li>
        ))}
      </ul>
      <div className="px-5 py-2.5 text-[12px] text-muted">
        After you cancel in Clipboard, this clears with Clipboard&apos;s next file (every 6 hours). If a spot opens up on the schedule first, the booking goes onto the schedule by itself.
      </div>
    </section>
  );
}

/** Slim bar at the top of every staff page; links to the full list on Overview. */
export function OverbookedBar({ count }: { count: number }) {
  if (!count) return null;
  return (
    <Link href="/overview#over-budget" className="mb-6 flex items-center gap-3 rounded-2xl bg-critical px-4 py-3 text-[14px] font-semibold text-white shadow-card hover:bg-critical/90" role="alert">
      <AlertOctagon className="size-5 shrink-0" />
      <span className="flex-1">
        {count} agency {count === 1 ? "booking is" : "bookings are"} over budget. Cancel {count === 1 ? "it" : "them"} in Clipboard
      </span>
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-[13px]">
        See which <ArrowRight className="size-4" />
      </span>
    </Link>
  );
}
