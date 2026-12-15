import { and, eq, gte } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { agencyBookings, employees, shifts } from "@/db/schema";
import { addDaysStr, weekStartOf } from "@/lib/tz";
import { unfilledShifts } from "@/server/marketplace/listings";
import { bookAgency, cancelAgencyBooking } from "@/server/scheduling/agency-bookings";
import { assignEmployee } from "@/server/scheduling/assignments";
import { adjustRequired, ensureWeek, monthView, weekView } from "@/server/scheduling/schedules";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
beforeAll(async () => {
  ({ db } = await demoDb());
});

describe("agency staff on the schedule", () => {
  it("an agency booking fills an opening like an assignment, everywhere openings are counted", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 28);
    const { schedule } = await ensureWeek(db, sched, ctxFor(sched), mgr.id, week);
    const [shift] = await db.select().from(shifts).where(and(eq(shifts.scheduleId, schedule.id), gte(shifts.requiredCount, 2)));
    expect(shift).toBeTruthy();
    const before = await weekView(db, sched, mgr.id, week);

    await expect(bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, count: 2, workerName: "Maria" })).rejects.toThrow(/only when booking one/);
    const [one] = await bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, workerName: "  Maria   S. ", note: "via app" });
    const rest = await bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, count: shift.requiredCount - 1 });
    expect(rest).toHaveLength(shift.requiredCount - 1);

    const [row] = await db.select().from(agencyBookings).where(eq(agencyBookings.id, one));
    expect(row).toMatchObject({ agency: "Clipboard", workerName: "Maria S.", status: "booked", facilityId: mgr.id });

    // Full now: no more agency, no employee, not offered as an open shift.
    await expect(bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id })).rejects.toThrow(/fully staffed/);
    const [emp] = await db.select().from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active")));
    const res = await assignEmployee(db, sched, ctxFor(sched), { shiftId: shift.id, employeeId: emp.id });
    expect(res.status).toBe("blocked");
    expect(res.message).toMatch(/fully staffed/);
    expect((await unfilledShifts(db, sched, mgr.id, 60)).some((s) => s.id === shift.id)).toBe(false);
    await expect(adjustRequired(db, sched, ctxFor(sched), shift.id, -1)).rejects.toThrow(/agency booking/);

    const after = await weekView(db, sched, mgr.id, week);
    expect(after.totals.filled).toBe(before.totals.filled + shift.requiredCount);
    const cell = after.rows.flatMap((r) => r.cells.flatMap((c) => c ?? [])).find((c) => c.shiftId === shift.id)!;
    expect(cell.agency.map((a) => a.label).sort()).toEqual([...Array(shift.requiredCount - 1).fill("Agency"), "Maria S."].sort());
    const month = await monthView(db, sched, mgr.id, shift.workDate.slice(0, 7));
    expect(month.days.find((d) => d.date === shift.workDate)!.shifts.flatMap((s) => s.people)).toContain("Maria S. (agency)");

    // Cancelling frees the opening again.
    await cancelAgencyBooking(db, sched, ctxFor(sched), one);
    expect((await unfilledShifts(db, sched, mgr.id, 60)).some((s) => s.id === shift.id)).toBe(true);
    await expect(cancelAgencyBooking(db, sched, ctxFor(sched), one)).rejects.toThrow();
  });

  it("only people who manage the schedule can book agency", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    const viewer = await actorFor(db, "viewer@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 35);
    const { schedule } = await ensureWeek(db, sched, ctxFor(sched), mgr.id, week);
    const [shift] = await db.select().from(shifts).where(eq(shifts.scheduleId, schedule.id));
    await expect(bookAgency(db, viewer, ctxFor(viewer), { shiftId: shift.id })).rejects.toThrow();
  });

  it("another Goldwater staff member can be typed into an opening by name", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 42);
    const { schedule } = await ensureWeek(db, sched, ctxFor(sched), mgr.id, week);
    const [shift] = await db.select().from(shifts).where(and(eq(shifts.scheduleId, schedule.id), gte(shifts.requiredCount, 2)));
    await expect(bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, kind: "staff", workerName: "  " })).rejects.toThrow(/name/);
    // Staff fill-ins are always one person, whatever count is sent.
    const ids = await bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, kind: "staff", workerName: "Dana N. (DON)", count: 3 });
    expect(ids).toHaveLength(1);
    const [row] = await db.select().from(agencyBookings).where(eq(agencyBookings.id, ids[0]));
    expect(row).toMatchObject({ kind: "staff", agency: "Goldwater staff", workerName: "Dana N. (DON)", status: "booked" });

    const view = await weekView(db, sched, mgr.id, week);
    const cell = view.rows.flatMap((r) => r.cells.flatMap((c) => c ?? [])).find((c) => c.shiftId === shift.id)!;
    expect(cell.agency).toEqual([expect.objectContaining({ kind: "staff", label: "Dana N. (DON)" })]);
    const month = await monthView(db, sched, mgr.id, shift.workDate.slice(0, 7));
    expect(month.days.find((d) => d.date === shift.workDate)!.shifts.flatMap((s) => s.people)).toContain("Dana N. (DON) (staff)");
    await cancelAgencyBooking(db, sched, ctxFor(sched), ids[0]);
  });
});
