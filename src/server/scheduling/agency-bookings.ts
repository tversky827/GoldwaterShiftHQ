/**
 * Agency staff on the schedule (owner, 2026-12-15): until the agency's API
 * sends bookings, schedulers enter them by hand. A booking fills one opening
 * of a shift, exactly like an assignment (the database trigger counts both),
 * so open-shift listings close and coverage numbers include agency.
 * Actual worked hours still come from the agency's verified-shifts file.
 *
 * The same "fill by name" covers another Goldwater employee filling in outside the
 * normal assignment flow (owner, 2026-12-15: e.g. the DON taking a nurse shift, the
 * activity director who is a CNA): kind "staff", a typed name, no rules checks. Their
 * hours come from their own AOD punches as usual.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { agencyBookings, facilities, shifts } from "@/db/schema";
import { audit, type AuditContext } from "../audit";
import { AppError, NotFoundError } from "../errors";
import { assertCan, type Actor } from "../rbac/access";
import { refreshShiftMarket } from "../marketplace/state";
import { withFriendlyDbErrors } from "./assignments";

export const DEFAULT_AGENCY = "Clipboard";
export const STAFF_LABEL = "Goldwater staff";
export type FillKind = "agency" | "staff";
const clean = (v: string | undefined, max: number) => (v ?? "").replace(/\s+/g, " ").trim().slice(0, max) || null;

async function shiftFor(db: Db, actor: Actor, shiftId: string) {
  const [r] = await db.select({ shift: shifts, orgId: facilities.organizationId }).from(shifts).innerJoin(facilities, eq(facilities.id, shifts.facilityId)).where(eq(shifts.id, shiftId));
  if (!r || r.orgId !== actor.organizationId) throw new NotFoundError("Shift");
  assertCan(actor, "schedules.manage", { facilityId: r.shift.facilityId, departmentId: r.shift.departmentId ?? undefined });
  return r.shift;
}

export async function bookAgency(db: Db, actor: Actor, ctx: AuditContext, input: { shiftId: string; kind?: FillKind; agency?: string; workerName?: string; note?: string; count?: number }) {
  const shift = await shiftFor(db, actor, input.shiftId);
  const kind: FillKind = input.kind === "staff" ? "staff" : "agency";
  const count = kind === "staff" ? 1 : Math.min(Math.max(Math.trunc(input.count ?? 1), 1), 20);
  if (kind === "staff" && !clean(input.workerName, 1)) throw new AppError("Type the staff member's name.");
  if (count > 1 && clean(input.workerName, 1)) throw new AppError("Add a name only when booking one person.");
  const agency = kind === "staff" ? STAFF_LABEL : (clean(input.agency, 60) ?? DEFAULT_AGENCY);
  return withFriendlyDbErrors(db, async (tx) => {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const [row] = await tx
        .insert(agencyBookings)
        .values({ organizationId: actor.organizationId, facilityId: shift.facilityId, shiftId: shift.id, kind, agency, workerName: clean(input.workerName, 80), note: clean(input.note, 200), createdBy: actor.userId })
        .returning({ id: agencyBookings.id });
      ids.push(row.id);
      await audit(tx, ctx, { action: "agency_booking.created", entityType: "agency_booking", entityId: row.id, facilityId: shift.facilityId, after: { shiftId: shift.id, kind, agency, named: !!input.workerName?.trim() } });
    }
    await refreshShiftMarket(tx, ctx, shift.id);
    return ids;
  });
}

export async function cancelAgencyBooking(db: Db, actor: Actor, ctx: AuditContext, bookingId: string, reason?: string) {
  const [b] = await db.select().from(agencyBookings).where(and(eq(agencyBookings.id, bookingId), eq(agencyBookings.organizationId, actor.organizationId)));
  if (!b || b.status !== "booked") throw new NotFoundError("Booking");
  await shiftFor(db, actor, b.shiftId);
  await db.transaction(async (tx) => {
    await tx.update(agencyBookings).set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: actor.userId, cancelReason: clean(reason, 200) ?? "Removed from schedule", updatedAt: new Date() }).where(eq(agencyBookings.id, bookingId));
    await audit(tx, ctx, { action: "agency_booking.cancelled", entityType: "agency_booking", entityId: bookingId, facilityId: b.facilityId, before: { shiftId: b.shiftId, kind: b.kind, agency: b.agency }, reason: clean(reason, 200) });
    await refreshShiftMarket(tx, ctx, b.shiftId);
  });
}

export const agencyLabel = (b: { kind?: string; agency: string; workerName: string | null }) => (b.kind === "staff" ? `${b.workerName} (staff)` : b.workerName ? `${b.workerName} (agency)` : `Agency (${b.agency})`);
