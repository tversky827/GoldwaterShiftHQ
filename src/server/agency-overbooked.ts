/**
 * Agency bookings that are OVER BUDGET: Clipboard booked someone for a shift that is already
 * full (our own staff + agency already at the budget), so Shift HQ couldn't put them on the
 * schedule. They are real people who will show up, so they're shown in red everywhere
 * (schedule cell, schedule banner, staff-wide banner, Overview list) with "cancel in Clipboard".
 *
 * Each one is matched to the shift it would have filled the same way the feed places bookings
 * (same building, a job type that fills it, covers at least half of the booking; most overlap wins).
 * It disappears by itself when Clipboard's next file shows it cancelled, or when a slot frees
 * up and the 30-minute retry puts it on the schedule.
 */
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { agencyFeedShifts, facilities, positions, shiftTemplates, shifts } from "@/db/schema";
import { localDate, localTime } from "@/lib/tz";
import { type Actor, can } from "./rbac/access";
import { expandPositions } from "./scheduling/qualifications";

export interface OverbookedItem {
  id: string;
  facilityId: string;
  building: string;
  /** The building's local date of the shift (or of the booking when no shift matches). */
  workDate: string;
  shiftId: string | null;
  /** e.g. "CNA · NOC · 6:00p–6:00a" */
  shiftLabel: string;
  required: number | null;
  filled: number | null;
  workerName: string | null;
  role: string | null;
  /** The booking's own times in the building's time zone, e.g. "6:00p–6:30a". */
  bookedTimes: string;
  agency: string;
}

const hm = (d: Date, tz: string) => {
  const [h, m] = localTime(d, tz).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")}${h < 12 ? "a" : "p"}`;
};

/** Upcoming over-budget agency bookings at the buildings the person can see the schedule of. */
export async function overbookedAgency(db: Db, actor: Actor, opts: { facilityIds?: string[]; now?: Date } = {}): Promise<OverbookedItem[]> {
  const now = opts.now ?? new Date();
  const waiting = await db
    .select()
    .from(agencyFeedShifts)
    .where(and(eq(agencyFeedShifts.organizationId, actor.organizationId), eq(agencyFeedShifts.status, "BOOKED"), eq(agencyFeedShifts.placement, "full"), gte(agencyFeedShifts.scheduledEnd, now)));
  const mine = waiting.filter((w) => w.facilityId && w.positionId && w.scheduledStart && w.scheduledEnd && (!opts.facilityIds || opts.facilityIds.includes(w.facilityId)) && can(actor, "schedules.view", { facilityId: w.facilityId }));
  if (!mine.length) return [];

  const facIds = [...new Set(mine.map((w) => w.facilityId!))];
  const facs = await db.select({ id: facilities.id, name: facilities.name, tz: facilities.timezone }).from(facilities).where(inArray(facilities.id, facIds));
  const facBy = new Map(facs.map((f) => [f.id, f]));
  const minStart = new Date(Math.min(...mine.map((w) => w.scheduledStart!.getTime())) - 86_400_000);
  const maxEnd = new Date(Math.max(...mine.map((w) => w.scheduledEnd!.getTime())) + 86_400_000);
  const cand = await db
    .select({
      id: shifts.id,
      facilityId: shifts.facilityId,
      positionId: shifts.positionId,
      position: positions.code,
      template: shiftTemplates.name,
      workDate: shifts.workDate,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      required: shifts.requiredCount,
      filled: sql<number>`((select count(*) from shift_assignments sa where sa.shift_id = "shifts"."id" and sa.status = 'assigned') + (select count(*) from agency_bookings ab where ab.shift_id = "shifts"."id" and ab.status = 'booked'))::int`,
    })
    .from(shifts)
    .innerJoin(positions, eq(positions.id, shifts.positionId))
    .leftJoin(shiftTemplates, eq(shiftTemplates.id, shifts.shiftTemplateId))
    .where(and(inArray(shifts.facilityId, facIds), eq(shifts.status, "active"), gte(shifts.endsAt, minStart), lte(shifts.startsAt, maxEnd)));

  const allowedCache = new Map<string, Set<string>>();
  const out: OverbookedItem[] = [];
  for (const w of mine) {
    const fac = facBy.get(w.facilityId!);
    if (!fac) continue;
    let allowed = allowedCache.get(w.positionId!);
    if (!allowed) allowedCache.set(w.positionId!, (allowed = new Set(await expandPositions(db, [w.positionId!]))));
    const st = w.scheduledStart!.getTime();
    const en = w.scheduledEnd!.getTime();
    const ov = (s: (typeof cand)[number]) => Math.min(s.endsAt.getTime(), en) - Math.max(s.startsAt.getTime(), st);
    const best = cand
      .filter((s) => s.facilityId === w.facilityId && allowed!.has(s.positionId) && ov(s) >= (en - st) * 0.5)
      .sort((a, b) => ov(b) - ov(a) || Math.abs(a.startsAt.getTime() - st) - Math.abs(b.startsAt.getTime() - st))[0];
    out.push({
      id: w.id,
      facilityId: fac.id,
      building: fac.name,
      workDate: best ? best.workDate : localDate(w.scheduledStart!, fac.tz),
      shiftId: best?.id ?? null,
      shiftLabel: best ? [best.position, best.template, `${hm(best.startsAt, fac.tz)}–${hm(best.endsAt, fac.tz)}`].filter(Boolean).join(" · ") : `${w.role ?? "Agency"} · ${hm(w.scheduledStart!, fac.tz)}–${hm(w.scheduledEnd!, fac.tz)}`,
      required: best?.required ?? null,
      filled: best?.filled ?? null,
      workerName: w.workerName,
      role: w.role,
      bookedTimes: `${hm(w.scheduledStart!, fac.tz)}–${hm(w.scheduledEnd!, fac.tz)}`,
      agency: w.agency,
    });
  }
  return out.sort((a, b) => a.workDate.localeCompare(b.workDate) || a.building.localeCompare(b.building) || a.shiftLabel.localeCompare(b.shiftLabel));
}
