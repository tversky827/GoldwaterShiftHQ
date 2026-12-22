/**
 * Clipboard's SFTP feed (agreed with Clipboard 2026-12-15, sample 2026-12-21).
 *
 * Clipboard hosts an SFTP server (clipboard.files.com); every 6 hours it adds a file
 * clipboard_goldwater_YYYY-MM-DD_HH-MM.csv (UTC run time, kept 30 days) with the booked
 * shifts of the next 14 days and the shifts of the last 7 days. Shift HQ signs in with an
 * SSH key (private key only in the hosting settings) and reads the newest file.
 *
 * Columns: row_type, shift_id, building, scheduled_date, scheduled_start, scheduled_end, role,
 *   worker_id, worker_first_name, worker_last_name, status, cancelled_by, cancelled_at,
 *   clock_in, clock_out, break_minutes, paid_hours, bill_rate, total_charge, updated_at
 *
 *  - Times are UTC ("...Z"); scheduled_date is the UTC date, so it's ignored: dates come from
 *    the building's own time zone.
 *  - status: BOOKED | WORKED | CANCELLED | NO_SHOW. cancelled_by: WORKPLACE | WORKER | CLIPBOARD.
 *  - role: CNA, LVN (= LPN), RN; NURSE on some cancelled shifts (posted for LPN or RN).
 *  - The same shift keeps its shift_id from booking to worked; corrections come with a newer
 *    updated_at. row_type WEEKLY_OVERTIME rows carry a per-worker pay-week overtime charge
 *    (dates = the pay week, total_charge = amount, no hours).
 *
 * What Shift HQ does with each row:
 *  - BOOKED: fills one opening of the matching shift on the schedule (an agency booking with
 *    the worker's name), so openings close and open-shift posts come down. A booking a
 *    scheduler had typed in by hand for the same worker is linked instead of doubled. If
 *    there's no schedule yet, no matching shift, or the shift is already full, it waits and is
 *    retried on the next pickup (the Integrations card lists them).
 *  - CANCELLED / NO_SHOW: the booking comes off the schedule and the opening reopens.
 *  - WORKED: saved as a worked agency shift (hours and charge) for the reports. For a building
 *    and day the feed covers, its rows replace the Hex email's.
 *  - WEEKLY_OVERTIME: saved as an agency charge (dollars only) for Trends and Labor cost.
 *  - A booking a scheduler removed from the schedule is not put back.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db";
import { agencyBookings, agencyFeedRuns, agencyFeedShifts, agencyShifts, facilities, organizations, shifts } from "@/db/schema";
import { localDate, localTime } from "@/lib/tz";
import { AGENCY_NAME, agencyMatchers, agencyWorkerKey } from "./agency";
import { audit, type AuditContext } from "./audit";
import { AppError } from "./errors";
import { parseCsv } from "./integrations/aod/csv";
import { log } from "./log";
import { refreshShiftMarket } from "./marketplace/state";
import { hasOrgWide, type Actor } from "./rbac/access";
import { filledSql } from "./scheduling/filled";
import { expandPositions } from "./scheduling/qualifications";

export const FEED_EVERY_MS = 30 * 60_000;
const REQUIRED = ["ROW_TYPE", "SHIFT_ID", "BUILDING", "SCHEDULED_START", "SCHEDULED_END", "STATUS", "UPDATED_AT"];
/** Placements that are tried again on every pickup (a schedule or opening may appear later). */
const RETRY = new Set(["no_schedule", "no_match", "full"]);

export interface FeedRow {
  rowType: "SHIFT" | "WEEKLY_OVERTIME";
  shiftId: string;
  building: string;
  start: Date | null;
  end: Date | null;
  role: string | null;
  workerId: string | null;
  workerName: string | null;
  status: string;
  cancelledBy: string | null;
  cancelledAt: Date | null;
  clockIn: Date | null;
  clockOut: Date | null;
  breakMinutes: number | null;
  paidHours: number | null;
  billRate: number | null;
  totalCharge: number | null;
  updatedAt: Date | null;
}

export function isFeedCsv(text: string) {
  const head = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0]?.toUpperCase() ?? "";
  return REQUIRED.every((c) => head.includes(c));
}

const stamp = (s: string | undefined) => {
  const v = (s ?? "").trim();
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t) : null;
};
const num = (s: string | undefined) => {
  const v = (s ?? "").replace(/[$,\s]/g, "");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** Masked in samples ("<name>", "****MASKED****"): treated as no name. */
const namePart = (s: string | undefined) => {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return !v || /^<.*>$/.test(v) || /mask/i.test(v) ? "" : v;
};

export function parseFeedCsv(text: string): { rows: FeedRow[]; problems: string[] } {
  const all = parseCsv(text.replace(/^\uFEFF/, ""));
  const head = (all[0] ?? []).map((h) => h.trim().toUpperCase());
  const missing = REQUIRED.filter((c) => !head.includes(c));
  if (missing.length) throw new AppError(`This doesn't look like Clipboard's shift feed (missing ${missing.join(", ")}).`);
  const at = (r: string[], c: string) => r[head.indexOf(c)];
  const byId = new Map<string, FeedRow>();
  const problems: string[] = [];
  all.slice(1).forEach((r, i) => {
    if (!r.some((v) => v.trim())) return;
    const rowType = (at(r, "ROW_TYPE") ?? "").trim().toUpperCase();
    const shiftId = (at(r, "SHIFT_ID") ?? "").trim();
    const building = (at(r, "BUILDING") ?? "").trim();
    if ((rowType !== "SHIFT" && rowType !== "WEEKLY_OVERTIME") || !shiftId || !building) {
      problems.push(`Line ${i + 2}: not a shift row.`);
      return;
    }
    const name = [namePart(at(r, "WORKER_FIRST_NAME")), namePart(at(r, "WORKER_LAST_NAME"))].filter(Boolean).join(" ");
    const row: FeedRow = {
      rowType,
      shiftId,
      building,
      start: stamp(at(r, "SCHEDULED_START")),
      end: stamp(at(r, "SCHEDULED_END")),
      role: (at(r, "ROLE") ?? "").trim().toUpperCase() || null,
      workerId: (at(r, "WORKER_ID") ?? "").trim() || null,
      workerName: name ? name.slice(0, 80) : null,
      status: (at(r, "STATUS") ?? "").trim().toUpperCase(),
      cancelledBy: (at(r, "CANCELLED_BY") ?? "").trim().toUpperCase() || null,
      cancelledAt: stamp(at(r, "CANCELLED_AT")),
      clockIn: stamp(at(r, "CLOCK_IN")),
      clockOut: stamp(at(r, "CLOCK_OUT")),
      breakMinutes: num(at(r, "BREAK_MINUTES")),
      paidHours: num(at(r, "PAID_HOURS")),
      billRate: num(at(r, "BILL_RATE")),
      totalCharge: num(at(r, "TOTAL_CHARGE")),
      updatedAt: stamp(at(r, "UPDATED_AT")),
    };
    if (rowType === "SHIFT" && (!row.start || !row.end || row.end <= row.start)) {
      problems.push(`Line ${i + 2}: shift times are missing.`);
      return;
    }
    // The same shift twice in one file: the newest version wins.
    const prev = byId.get(shiftId);
    if (!prev || (row.updatedAt?.getTime() ?? 0) >= (prev.updatedAt?.getTime() ?? 0)) byId.set(shiftId, row);
  });
  return { rows: [...byId.values()], problems };
}

/* --------------------------------------------------------- apply a file */

type FeedRecord = typeof agencyFeedShifts.$inferSelect;
const SYSTEM = (organizationId: string): AuditContext => ({ organizationId, actorUserId: null, actorType: "integration" });
const firstLast = (s: string | null) => {
  const w = (s ?? "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  return w.length ? { first: w[0], lastInitial: w.length > 1 ? w[w.length - 1][0] : "" } : null;
};
/** "Jane D." typed by a scheduler matches "Jane Doe" from Clipboard. */
const sameWorker = (typed: string | null, feed: string | null) => {
  const a = firstLast(typed);
  const b = firstLast(feed);
  return !!a && !!b && a.first === b.first && (!a.lastInitial || !b.lastInitial || a.lastInitial === b.lastInitial);
};

/** Puts one Clipboard booking on the schedule. Returns the placement and the booking id. */
async function placeBooking(tx: Tx, organizationId: string, f: FeedRecord): Promise<{ placement: string; bookingId?: string; shiftId?: string }> {
  if (!f.facilityId) return { placement: "no_building" };
  if (!f.positionId) return { placement: "no_role" };
  const start = f.scheduledStart!;
  const end = f.scheduledEnd!;
  const allowed = await expandPositions(tx, [f.positionId]);
  const cands = await tx
    .select({ id: shifts.id, startsAt: shifts.startsAt, endsAt: shifts.endsAt, required: shifts.requiredCount, filled: filledSql() })
    .from(shifts)
    .where(and(eq(shifts.facilityId, f.facilityId), eq(shifts.status, "active"), inArray(shifts.positionId, allowed), sql`${shifts.startsAt} < ${end}`, sql`${shifts.endsAt} > ${start}`));
  const len = end.getTime() - start.getTime();
  const overlap = (s: { startsAt: Date; endsAt: Date }) => Math.min(s.endsAt.getTime(), end.getTime()) - Math.max(s.startsAt.getTime(), start.getTime());
  const fits = cands
    .filter((s) => overlap(s) >= len * 0.5)
    .sort((a, b) => overlap(b) - overlap(a) || Math.abs(a.startsAt.getTime() - start.getTime()) - Math.abs(b.startsAt.getTime() - start.getTime()));
  if (!fits.length) {
    // "No schedule yet" = nothing at all scheduled that day at the building (in its own time zone).
    const [fac] = await tx.select({ tz: facilities.timezone }).from(facilities).where(eq(facilities.id, f.facilityId));
    const [any] = await tx
      .select({ id: shifts.id })
      .from(shifts)
      .where(and(eq(shifts.facilityId, f.facilityId), eq(shifts.workDate, localDate(start, fac?.tz ?? "America/Chicago"))))
      .limit(1);
    return { placement: any ? "no_match" : "no_schedule" };
  }
  // A booking a scheduler typed in by hand for this worker (Clipboard, not already linked to a feed shift): link it.
  const manual = await tx
    .select({ id: agencyBookings.id, shiftId: agencyBookings.shiftId, workerName: agencyBookings.workerName })
    .from(agencyBookings)
    .where(
      and(
        inArray(
          agencyBookings.shiftId,
          fits.map((s) => s.id),
        ),
        eq(agencyBookings.status, "booked"),
        eq(agencyBookings.kind, "agency"),
        sql`lower(${agencyBookings.agency}) like 'clipboard%'`,
        sql`not exists (select 1 from agency_feed_shifts x where x.booking_id = ${agencyBookings.id})`,
      ),
    );
  const mine = manual.find((m) => sameWorker(m.workerName, f.workerName)) ?? (f.workerName ? undefined : manual.find((m) => !m.workerName));
  if (mine) {
    if (!mine.workerName && f.workerName) await tx.update(agencyBookings).set({ workerName: f.workerName, updatedAt: new Date() }).where(eq(agencyBookings.id, mine.id));
    await audit(tx, SYSTEM(organizationId), { action: "agency_booking.linked", entityType: "agency_booking", entityId: mine.id, facilityId: f.facilityId, after: { shiftId: mine.shiftId, clipboardShiftId: f.externalId } });
    return { placement: "placed", bookingId: mine.id, shiftId: mine.shiftId };
  }
  for (const s of fits) {
    if (Number(s.filled) >= s.required) continue;
    try {
      const id = await tx.transaction(async (sp) => {
        const [row] = await sp
          .insert(agencyBookings)
          .values({ organizationId, facilityId: f.facilityId!, shiftId: s.id, kind: "agency", agency: AGENCY_NAME, workerName: f.workerName, note: "From Clipboard", createdBy: null })
          .returning({ id: agencyBookings.id });
        return row.id;
      });
      await audit(tx, SYSTEM(organizationId), { action: "agency_booking.created", entityType: "agency_booking", entityId: id, facilityId: f.facilityId, after: { shiftId: s.id, kind: "agency", agency: AGENCY_NAME, source: "clipboard_feed", clipboardShiftId: f.externalId } });
      await refreshShiftMarket(tx, SYSTEM(organizationId), s.id);
      return { placement: "placed", bookingId: id, shiftId: s.id };
    } catch (e) {
      // The database's reason is on the wrapped error ("Failed query: ..." -> cause: SHIFT_FULL).
      const err = e as Error & { cause?: { message?: string } };
      if (!/SHIFT_FULL|SHIFT_NOT_ACTIVE/.test(`${err?.message ?? e} ${err?.cause?.message ?? ""}`)) throw e;
      log.warn("agency_feed.insert_refused", { clipboardShiftId: f.externalId, shiftId: s.id, filled: Number(s.filled), required: s.required, reason: (err?.cause?.message ?? err?.message ?? String(e)).slice(0, 300) });
    }
  }
  return { placement: "full" };
}

/** Plain-English reason a booking is waiting on full shifts (for the logs): which shift, and who fills it. */
async function describeFull(tx: Tx, f: FeedRecord): Promise<string> {
  const [fac] = await tx.select({ tz: facilities.timezone }).from(facilities).where(eq(facilities.id, f.facilityId!));
  const tz = fac?.tz ?? "America/Chicago";
  const t = (d: Date) => localTime(d, tz).slice(0, 5);
  const allowed = await expandPositions(tx, [f.positionId!]);
  const start = f.scheduledStart!;
  const end = f.scheduledEnd!;
  const cands = await tx
    .select({
      id: shifts.id,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      required: shifts.requiredCount,
      staff: sql<number>`(select count(*) from shift_assignments sa where sa.shift_id = "shifts"."id" and sa.status = 'assigned')::int`,
      clip: sql<number>`(select count(*) from agency_bookings ab where ab.shift_id = "shifts"."id" and ab.status = 'booked' and ab.kind = 'agency' and lower(ab.agency) like 'clipboard%')::int`,
      other: sql<number>`(select count(*) from agency_bookings ab where ab.shift_id = "shifts"."id" and ab.status = 'booked' and not (ab.kind = 'agency' and lower(ab.agency) like 'clipboard%'))::int`,
    })
    .from(shifts)
    .where(and(eq(shifts.facilityId, f.facilityId!), eq(shifts.status, "active"), inArray(shifts.positionId, allowed), sql`${shifts.startsAt} < ${end}`, sql`${shifts.endsAt} > ${start}`));
  const shiftsTxt = cands
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    .map((c) => `${t(c.startsAt)}-${t(c.endsAt)} budget ${c.required}: ${c.staff} staff + ${c.clip} Clipboard + ${c.other} other`)
    .join("; ");
  const b = f.building.replace(/^goldwater care\s+/i, "");
  return `${b} ${f.role} ${localDate(start, tz)} ${t(start)}-${t(end)} (${f.workerName ?? "no name"}) -> ${shiftsTxt}`;
}

async function cancelFeedBooking(tx: Tx, organizationId: string, bookingId: string, reason: string) {
  const [b] = await tx.select().from(agencyBookings).where(eq(agencyBookings.id, bookingId));
  if (!b || b.status !== "booked") return false;
  await tx.update(agencyBookings).set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: null, cancelReason: reason, updatedAt: new Date() }).where(eq(agencyBookings.id, bookingId));
  await audit(tx, SYSTEM(organizationId), { action: "agency_booking.cancelled", entityType: "agency_booking", entityId: bookingId, facilityId: b.facilityId, before: { shiftId: b.shiftId, kind: b.kind, agency: b.agency }, reason });
  await refreshShiftMarket(tx, SYSTEM(organizationId), b.shiftId);
  return true;
}

const cancelReason = (f: { status: string; cancelledBy: string | null }) =>
  f.status === "NO_SHOW" ? "Clipboard: worker didn't show up" : f.cancelledBy === "WORKPLACE" ? "Clipboard: cancelled by the building" : f.cancelledBy === "WORKER" ? "Clipboard: cancelled by the worker" : "Clipboard: cancelled by Clipboard";

export interface FeedSummary {
  rows: number;
  booked: number;
  placed: number;
  waiting: number;
  removed: number;
  worked: number;
  overtime: number;
  unknownBuildings: string[];
  unknownRoles: string[];
  problems: number;
  message: string;
}

/** Applies one feed file. Safe to repeat (everything is keyed by Clipboard's shift id). */
export async function applyFeed(db: Db, organizationId: string, parsed: { rows: FeedRow[]; problems: string[] }, fileName: string | null, now = new Date()): Promise<FeedSummary> {
  if (!parsed.rows.length) throw new AppError("No shifts were found in the Clipboard file.");
  const { facFor, posFor, ignored } = await agencyMatchers(db, organizationId);
  const existing = new Map<string, FeedRecord>();
  const ids = parsed.rows.map((r) => r.shiftId);
  for (let i = 0; i < ids.length; i += 500)
    for (const r of await db.select().from(agencyFeedShifts).where(and(eq(agencyFeedShifts.organizationId, organizationId), eq(agencyFeedShifts.agency, AGENCY_NAME), inArray(agencyFeedShifts.externalId, ids.slice(i, i + 500))))) existing.set(r.externalId, r);

  const unknownBuildings = new Set<string>();
  const unknownRoles = new Set<string>();
  const s = { booked: 0, placed: 0, waiting: 0, removed: 0, worked: 0, overtime: 0 };
  const waitingBy = new Map<string, Map<string, number>>();
  const examples: string[] = [];
  const fedDays = new Set<string>();
  const sourceRef = fileName ? `sftp:${fileName}`.slice(0, 200) : "sftp";

  for (const r of parsed.rows) {
    const fac = facFor(r.building);
    if (!fac) {
      if (!ignored(r.building)) unknownBuildings.add(r.building);
      continue;
    }
    const positionId = r.role ? posFor(r.role === "NURSE" ? "Nurse" : r.role) : null;
    if (r.rowType === "SHIFT" && r.role && !positionId) unknownRoles.add(r.role);
    const prev = existing.get(r.shiftId);
    const unchanged = prev && prev.status === r.status && (prev.sourceUpdatedAt?.getTime() ?? 0) === (r.updatedAt?.getTime() ?? 0) && prev.scheduledStart?.getTime() === r.start?.getTime() && prev.scheduledEnd?.getTime() === r.end?.getTime();
    try {
      await db.transaction(async (tx) => {
        const values = {
          organizationId,
          agency: AGENCY_NAME,
          externalId: r.shiftId,
          rowType: r.rowType,
          status: r.status,
          building: r.building.slice(0, 120),
          facilityId: fac.id,
          role: r.role,
          positionId,
          scheduledStart: r.start,
          scheduledEnd: r.end,
          workerKey: r.workerId ? agencyWorkerKey(AGENCY_NAME, r.workerId) : null,
          workerName: r.workerName ?? prev?.workerName ?? null,
          cancelledBy: r.cancelledBy,
          cancelledAt: r.cancelledAt,
          clockIn: r.clockIn,
          clockOut: r.clockOut,
          breakMinutes: r.breakMinutes === null ? null : Math.round(r.breakMinutes),
          paidHours: r.paidHours === null ? null : r.paidHours.toFixed(2),
          billRate: r.billRate === null ? null : r.billRate.toFixed(2),
          totalCharge: r.totalCharge === null ? null : r.totalCharge.toFixed(2),
          sourceUpdatedAt: r.updatedAt,
          fileName,
          updatedAt: now,
        };
        const [f] = prev
          ? await tx.update(agencyFeedShifts).set(values).where(eq(agencyFeedShifts.id, prev.id)).returning()
          : await tx.insert(agencyFeedShifts).values({ ...values, placement: null }).returning();

        if (r.rowType === "WEEKLY_OVERTIME") {
          s.overtime++;
          const workDate = localDate(r.start ?? now, fac.timezone);
          await upsertAgencyShift(tx, { organizationId, facilityId: fac.id, agency: AGENCY_NAME, status: "overtime", workDate, clockIn: null, clockOut: null, breakMinutes: 0, hours: "0", role: "OT", positionId: null, workerKey: values.workerKey ?? "", workerName: values.workerName, hourlyRate: null, charge: values.totalCharge, sourceRef, externalId: r.shiftId });
          await tx.update(agencyFeedShifts).set({ placement: "n/a" }).where(eq(agencyFeedShifts.id, f.id));
          return;
        }

        let placement = f.placement;
        let bookingId = f.bookingId;
        const booking = bookingId ? (await tx.select().from(agencyBookings).where(eq(agencyBookings.id, bookingId)))[0] : undefined;

        if (r.status === "CANCELLED" || r.status === "NO_SHOW") {
          if (booking?.status === "booked" && (await cancelFeedBooking(tx, organizationId, booking.id, cancelReason(r)))) s.removed++;
          await tx.delete(agencyShifts).where(and(eq(agencyShifts.organizationId, organizationId), eq(agencyShifts.externalId, r.shiftId)));
          placement = bookingId ? "removed" : "n/a";
        } else if (r.status === "BOOKED" || r.status === "WORKED") {
          if (r.status === "BOOKED") s.booked++;
          if (booking?.status === "cancelled" && booking.cancelledBy) {
            placement = "removed"; // a scheduler took it off the schedule: leave it off
          } else if (booking?.status === "booked") {
            // Clipboard moved the shift so it no longer lines up with the one it fills: move it.
            const [sh] = await tx.select({ startsAt: shifts.startsAt, endsAt: shifts.endsAt }).from(shifts).where(eq(shifts.id, booking.shiftId));
            const len = r.end!.getTime() - r.start!.getTime();
            const ov = sh ? Math.min(sh.endsAt.getTime(), r.end!.getTime()) - Math.max(sh.startsAt.getTime(), r.start!.getTime()) : 0;
            if (r.status === "BOOKED" && ov < len * 0.5) {
              await cancelFeedBooking(tx, organizationId, booking.id, "Clipboard moved the shift");
              const p = await placeBooking(tx, organizationId, f);
              placement = p.placement;
              bookingId = p.bookingId ?? null;
            } else {
              placement = "placed";
              if (r.workerName && booking.workerName !== r.workerName) await tx.update(agencyBookings).set({ workerName: r.workerName, updatedAt: now }).where(eq(agencyBookings.id, booking.id));
            }
          } else if (r.status === "BOOKED" && (!unchanged || !placement || RETRY.has(placement) || booking?.status === "cancelled")) {
            const p = await placeBooking(tx, organizationId, f);
            placement = p.placement;
            bookingId = p.bookingId ?? null;
          } else if (r.status === "WORKED" && !booking) {
            placement = "n/a"; // first seen after it was worked: reports only
          }
          if (r.status === "WORKED") {
            s.worked++;
            const at = r.clockIn ?? r.start!;
            const workDate = localDate(at, fac.timezone);
            fedDays.add(`${fac.id}|${workDate}`);
            const hours = r.paidHours ?? (r.clockIn && r.clockOut ? Math.max(0, (r.clockOut.getTime() - r.clockIn.getTime()) / 3_600_000 - (r.breakMinutes ?? 0) / 60) : 0);
            await upsertAgencyShift(tx, {
              organizationId,
              facilityId: fac.id,
              agency: AGENCY_NAME,
              status: "worked",
              workDate,
              clockIn: r.clockIn,
              clockOut: r.clockOut,
              breakMinutes: values.breakMinutes ?? 0,
              hours: hours.toFixed(2),
              role: r.role ?? "?",
              positionId,
              workerKey: values.workerKey ?? "",
              workerName: values.workerName,
              hourlyRate: values.billRate,
              charge: values.totalCharge,
              sourceRef,
              externalId: r.shiftId,
            });
          }
        }
        if (placement === "placed") s.placed++;
        if (placement && RETRY.has(placement)) {
          s.waiting++;
          const w = waitingBy.get(placement) ?? new Map<string, number>();
          w.set(fac.name, (w.get(fac.name) ?? 0) + 1);
          waitingBy.set(placement, w);
          if (placement === "no_match" && examples.length < 5) examples.push(`${fac.name} ${r.role} ${r.start!.toLocaleString("en-US", { timeZone: fac.timezone, month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}–${r.end!.toLocaleTimeString("en-US", { timeZone: fac.timezone, hour: "numeric", minute: "2-digit" })}`);
        }
        await tx.update(agencyFeedShifts).set({ placement, bookingId }).where(eq(agencyFeedShifts.id, f.id));
      });
    } catch (e) {
      parsed.problems.push(`${r.building} ${r.shiftId}: ${(e as Error).message}`);
      log.error("agency_feed.row_failed", { shiftId: r.shiftId, message: (e as Error)?.message });
    }
  }
  // A Hex email row for the same worked shift (same worker + building, overlapping times; same day
  // when times are missing) would double count: drop it. Everything else from Hex stays.
  if (fedDays.size)
    await db.execute(sql`
      delete from agency_shifts h
      where h.organization_id = ${organizationId} and h.agency = ${AGENCY_NAME} and h.external_id is null
        and exists (
          select 1 from agency_shifts f
          where f.organization_id = h.organization_id and f.agency = h.agency and f.external_id is not null and f.status = 'worked'
            and f.worker_key = h.worker_key and f.facility_id = h.facility_id
            and case when f.clock_in is not null and f.clock_out is not null and h.clock_in is not null and h.clock_out is not null
                     then f.clock_in < h.clock_out and f.clock_out > h.clock_in
                     else f.work_date = h.work_date end)`);
  await audit(db, SYSTEM(organizationId), { action: "agency.feed_applied", entityType: "agency_feed", after: { file: fileName, rows: parsed.rows.length, ...s, unknownBuildings: [...unknownBuildings], unknownRoles: [...unknownRoles], problems: parsed.problems.length } });
  const parts = [`${parsed.rows.length} rows read: ${s.placed} booked shifts on the schedule${s.waiting ? `, ${s.waiting} waiting for a matching opening` : ""}, ${s.worked} worked shifts, ${s.overtime} overtime charges${s.removed ? `, ${s.removed} cancellations taken off the schedule` : ""}.`];
  const WHY: Record<string, string> = { no_schedule: "no schedule created yet for that day", no_match: "no shift at matching times/job", full: "shift already full" };
  for (const [why, by] of waitingBy) parts.push(`Waiting, ${WHY[why] ?? why}: ${[...by.values()].reduce((a, b) => a + b, 0)} (${[...by.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ${c}`).join(", ")}).`);
  if (examples.length) parts.push(`Examples with no matching shift: ${examples.join("; ")}.`);
  if (unknownBuildings.size) parts.push(`Not matched to a building: ${[...unknownBuildings].join(", ")}.`);
  if (unknownRoles.size) parts.push(`Roles with no matching job type: ${[...unknownRoles].join(", ")}.`);
  if (parsed.problems.length) parts.push(`${parsed.problems.length} line(s) skipped.`);
  return { rows: parsed.rows.length, ...s, unknownBuildings: [...unknownBuildings], unknownRoles: [...unknownRoles], problems: parsed.problems.length, message: parts.join(" ") };
}

/**
 * Tries again to put waiting Clipboard bookings on the schedule (a schedule may have been created,
 * or an opening freed, since the file was read). Runs on every pickup, even when there's no new file.
 */
export async function retryWaiting(db: Db, organizationId: string, now = new Date()) {
  const rows = await db
    .select()
    .from(agencyFeedShifts)
    .where(and(eq(agencyFeedShifts.organizationId, organizationId), eq(agencyFeedShifts.status, "BOOKED"), inArray(agencyFeedShifts.placement, [...RETRY]), gte(agencyFeedShifts.scheduledEnd, now)));
  let placed = 0;
  const by = new Map<string, Map<string, number>>();
  const full: string[] = [];
  for (const f of rows) {
    try {
      const p = await db.transaction(async (tx) => {
        const p = await placeBooking(tx, organizationId, f);
        await tx.update(agencyFeedShifts).set({ placement: p.placement, bookingId: p.bookingId ?? f.bookingId, updatedAt: now }).where(eq(agencyFeedShifts.id, f.id));
        if (p.placement === "full" && full.length < 60) full.push(await describeFull(tx, f));
        return p;
      });
      if (p.placement === "placed") placed++;
      else {
        const b = f.building.replace(/^goldwater care\s+/i, "");
        const w = by.get(p.placement) ?? new Map<string, number>();
        w.set(b, (w.get(b) ?? 0) + 1);
        by.set(p.placement, w);
      }
    } catch (e) {
      log.error("agency_feed.retry_failed", { shiftId: f.externalId, message: (e as Error)?.message });
    }
  }
  const WHY: Record<string, string> = { no_schedule: "no schedule created yet for that day", no_match: "no shift at matching times/job", full: "shift already full" };
  const waiting = rows.length - placed;
  const parts = [`${placed} waiting Clipboard bookings put on the schedule; ${waiting} still waiting.`];
  for (const [why, m] of by) parts.push(`${WHY[why] ?? why}: ${[...m.values()].reduce((a, b) => a + b, 0)} (${[...m.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ${c}`).join(", ")}).`);
  return { placed, waiting, message: parts.join(" "), full: full.sort() };
}

async function upsertAgencyShift(tx: Tx, v: typeof agencyShifts.$inferInsert & { externalId: string }) {
  const [cur] = await tx.select({ id: agencyShifts.id }).from(agencyShifts).where(and(eq(agencyShifts.organizationId, v.organizationId), eq(agencyShifts.externalId, v.externalId)));
  if (cur) await tx.update(agencyShifts).set({ ...v, updatedAt: new Date() }).where(eq(agencyShifts.id, cur.id));
  else await tx.insert(agencyShifts).values(v);
}

/** Upload of a feed file (Settings -> Integrations -> Agency staff), e.g. before the SFTP sign-in works. */
export async function importFeedFile(db: Db, actor: Actor, text: string, fileName?: string) {
  if (!hasOrgWide(actor, "integrations.manage")) throw new AppError("Only corporate administrators can import agency shifts.", "FORBIDDEN", 403);
  if (text.length > 20_000_000) throw new AppError("That file is too large.");
  const r = await applyFeed(db, actor.organizationId, parseFeedCsv(text), fileName ? `upload:${fileName}`.slice(0, 200) : "upload");
  await db.insert(agencyFeedRuns).values({ organizationId: actor.organizationId, agency: AGENCY_NAME, fileName: fileName ?? "upload", status: "ok", message: r.message, rows: r.rows, details: { upload: true, by: actor.userId }, finishedAt: new Date() });
  return r;
}

/* ------------------------------------------------------------ SFTP pickup */

export function feedConfig() {
  const e = (k: string) => process.env[k]?.trim() || undefined;
  const b64 = e("CLIPBOARD_SFTP_PRIVATE_KEY_B64");
  return {
    host: e("CLIPBOARD_SFTP_HOST"),
    port: Number(e("CLIPBOARD_SFTP_PORT") ?? 22),
    username: e("CLIPBOARD_SFTP_USER"),
    privateKey: b64 ? Buffer.from(b64, "base64").toString("utf8") : e("CLIPBOARD_SFTP_PRIVATE_KEY")?.replace(/\\n/g, "\n"),
    dir: e("CLIPBOARD_SFTP_DIR") ?? "/",
    /** "SHA256:..." of the server's host key; without it the first key seen is remembered. */
    hostKey: e("CLIPBOARD_SFTP_HOST_KEY"),
    off: e("CLIPBOARD_SFTP_OFF") === "true",
  };
}
export const feedConfigured = () => {
  const c = feedConfig();
  return !!(c.host && c.username && c.privateKey && !c.off);
};

const g = globalThis as unknown as { __gshqFeedAt?: number; __gshqFeedRunning?: boolean; __gshqFeedRetryLogged?: boolean };

export interface SftpLike {
  connect(o: Record<string, unknown>): Promise<unknown>;
  list(dir: string): Promise<{ name: string; type: string; size: number; modifyTime: number }[]>;
  get(path: string): Promise<unknown>;
  end(): Promise<unknown>;
}

const fingerprint = (key: Buffer) => `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;

/** Downloads and applies the newest feed file (skips one already applied unless `force`). */
export async function pullFeed(db: Db, organizationId: string, opts: { client?: SftpLike; force?: boolean; now?: Date } = {}) {
  const c = feedConfig();
  if (!feedConfigured()) return { ok: false as const, message: "The Clipboard file server isn't set up yet." };
  const now = opts.now ?? new Date();
  const [lastOk] = await db.select().from(agencyFeedRuns).where(and(eq(agencyFeedRuns.organizationId, organizationId), eq(agencyFeedRuns.status, "ok"), ne(agencyFeedRuns.fileName, "upload"))).orderBy(desc(agencyFeedRuns.startedAt)).limit(1);
  const [lastKeyRun] = await db
    .select({ details: agencyFeedRuns.details })
    .from(agencyFeedRuns)
    .where(and(eq(agencyFeedRuns.organizationId, organizationId), sql`${agencyFeedRuns.details} ? 'hostKey'`))
    .orderBy(desc(agencyFeedRuns.startedAt))
    .limit(1);
  const expected = c.hostKey ?? ((lastKeyRun?.details as { hostKey?: string } | null)?.hostKey || undefined);
  let seenKey: string | undefined;
  const client: SftpLike = opts.client ?? new (await import("ssh2-sftp-client")).default();
  const record = async (status: "ok" | "failed", message: string, extra: { fileName?: string | null; rows?: number; details?: Record<string, unknown> } = {}) => {
    await db.insert(agencyFeedRuns).values({ organizationId, agency: AGENCY_NAME, fileName: extra.fileName ?? null, status, message: message.slice(0, 2000), rows: extra.rows ?? 0, details: { ...(extra.details ?? {}), ...(seenKey ? { hostKey: seenKey } : {}) }, startedAt: now, finishedAt: new Date() });
  };
  try {
    await client.connect({
      host: c.host,
      port: c.port,
      username: c.username,
      privateKey: c.privateKey,
      readyTimeout: 20_000,
      hostVerifier: (key: Buffer) => {
        seenKey = fingerprint(key);
        return !expected || expected === seenKey;
      },
    });
    const listing = await client.list(c.dir);
    const files = listing.filter((f) => f.type === "-" && /\.csv$/i.test(f.name)).sort((a, b) => b.name.localeCompare(a.name) || b.modifyTime - a.modifyTime);
    const newest = files[0];
    if (!newest) {
      // Say what IS there (a subfolder, a file with another ending), so a misplaced file is easy to spot.
      const other = listing.slice(0, 10).map((f) => `${f.name}${f.type === "d" ? "/" : ""}`);
      const msg = other.length ? `Signed in to Clipboard's file server; no CSV file there yet (it has: ${other.join(", ")}).` : "Signed in to Clipboard's file server; the folder is empty (no files yet).";
      await record("ok", msg, { details: { files: 0, other } });
      return { ok: true as const, message: msg };
    }
    if (!opts.force && lastOk?.fileName === newest.name) {
      const r = await retryWaiting(db, organizationId, now);
      // Log when something moved, and once per server start (so the reasons are visible after an update).
      if (r.placed || !g.__gshqFeedRetryLogged) {
        g.__gshqFeedRetryLogged = true;
        log.info("agency_feed.retry", { placed: r.placed, waiting: r.waiting, message: r.message });
        for (const line of r.full) log.info("agency_feed.full", { message: line });
      }
      return { ok: true as const, message: `Already up to date (${newest.name}). ${r.message}`, skipped: true };
    }
    if (newest.size > 20_000_000) throw new Error(`${newest.name} is too large (${newest.size} bytes).`);
    const dir = c.dir.endsWith("/") ? c.dir : `${c.dir}/`;
    const data = await client.get(`${dir}${newest.name}`);
    const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
    const r = await applyFeed(db, organizationId, parseFeedCsv(text), newest.name, now);
    await record("ok", r.message, { fileName: newest.name, rows: r.rows, details: { files: files.length } });
    return { ok: true as const, message: `${newest.name}: ${r.message}`, summary: r };
  } catch (e) {
    let message = (e as Error)?.message ?? String(e);
    if (expected && seenKey && expected !== seenKey) message = `The file server's identity changed (expected ${expected}, got ${seenKey}). Pickup stopped for safety: ask Clipboard to confirm before going on.`;
    else if (/authentication|All configured authentication methods failed/i.test(message)) message = "Clipboard's file server didn't accept our key yet (they need to add our public key to the account).";
    await record("failed", message);
    log.error("agency_feed.pull_failed", { message });
    return { ok: false as const, message };
  } finally {
    await client.end().catch(() => undefined);
  }
}



/** Every 30 minutes (Clipboard adds a file every 6 hours; a file already applied is skipped cheaply). */
export async function readAgencyFeedIfDue(db: Db, now = Date.now()) {
  if (!feedConfigured() || g.__gshqFeedRunning || now - (g.__gshqFeedAt ?? 0) < FEED_EVERY_MS) return;
  g.__gshqFeedAt = now;
  g.__gshqFeedRunning = true;
  try {
    const { censusOrganizationId } = await import("./census");
    const orgId = (await censusOrganizationId(db)) ?? (await db.select({ id: organizations.id }).from(organizations).limit(1))[0]?.id;
    if (!orgId) return;
    const r = await pullFeed(db, orgId);
    if (!("skipped" in r)) log.info("agency_feed.background", { ok: r.ok, message: r.message });
  } catch (e) {
    log.error("agency_feed.background_failed", { message: (e as Error)?.message });
  } finally {
    g.__gshqFeedRunning = false;
  }
}

/** For the Integrations card. */
export async function feedStatus(db: Db, organizationId: string) {
  const runs = await db.select().from(agencyFeedRuns).where(eq(agencyFeedRuns.organizationId, organizationId)).orderBy(desc(agencyFeedRuns.startedAt)).limit(1);
  const [lastOk] = await db.select().from(agencyFeedRuns).where(and(eq(agencyFeedRuns.organizationId, organizationId), eq(agencyFeedRuns.status, "ok"))).orderBy(desc(agencyFeedRuns.startedAt)).limit(1);
  const waiting = await db
    .select({ building: agencyFeedShifts.building, role: agencyFeedShifts.role, start: agencyFeedShifts.scheduledStart, end: agencyFeedShifts.scheduledEnd, workerName: agencyFeedShifts.workerName, placement: agencyFeedShifts.placement, facilityId: agencyFeedShifts.facilityId })
    .from(agencyFeedShifts)
    .where(and(eq(agencyFeedShifts.organizationId, organizationId), eq(agencyFeedShifts.status, "BOOKED"), inArray(agencyFeedShifts.placement, [...RETRY]), gte(agencyFeedShifts.scheduledEnd, new Date())))
    .orderBy(agencyFeedShifts.scheduledStart)
    .limit(50);
  const [placed] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(agencyFeedShifts)
    .where(and(eq(agencyFeedShifts.organizationId, organizationId), eq(agencyFeedShifts.status, "BOOKED"), eq(agencyFeedShifts.placement, "placed"), gte(agencyFeedShifts.scheduledEnd, new Date())));
  return { last: runs[0] ?? null, lastOk: lastOk ?? null, waiting, upcomingPlaced: placed?.n ?? 0 };
}
