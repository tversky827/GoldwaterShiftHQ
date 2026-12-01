import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { callouts, employeePayRates, employeePositions, employees, positions, shiftAssignments, timekeepingRecords } from "@/db/schema";
import { attendanceReport } from "@/server/report-attendance";
import { actorFor, demoDb, facilityByCode, makeShift } from "./helpers";

const H = 3_600_000;

describe("attendance and cost reports", () => {
  it("finds late arrivals, early leaves, no-shows, unscheduled punches, missed punches and call-offs; costs hours with OT premium", async () => {
    const { db, orgId } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    const don = await actorFor(db, "don@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const [cna] = await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, "CNA")));
    const people = (await db.select({ id: employees.id }).from(employees).innerJoin(employeePositions, eq(employeePositions.employeeId, employees.id)).where(and(eq(employeePositions.positionId, cna.id), eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active"))).limit(5)).map((r) => r.id);
    const [a, b, c, d, e] = people;
    const day = "2025-03-04";
    const at = (h: number, m = 0) => new Date(Date.UTC(2025, 2, 4, h + 6, m)); // 06:00 UTC = midnight Chicago
    const shift = await makeShift(db, orgId, mgr.id, at(6).toISOString(), 12, 4, "CNA");
    const assign = async (emp: string) => (await db.insert(shiftAssignments).values({ shiftId: shift.id, employeeId: emp, facilityId: mgr.id, startsAt: shift.startsAt, endsAt: shift.endsAt, assignedVia: "scheduler" }).returning())[0];
    await assign(a); // late 20 min, leaves 30 min early
    await assign(b); // no punch at all -> no-show
    const cAsg = await assign(c); // called off
    await db.insert(callouts).values({ assignmentId: cAsg.id, shiftId: shift.id, facilityId: mgr.id, reason: "Sick", status: "covered", createdAt: at(4), resolvedAt: at(5) });
    const tk = (id: string, emp: string | null, inAt: Date, outAt: Date | null, job: string | null = "CNA") => ({ organizationId: orgId, source: "aod" as const, externalId: id, employeeId: emp, facilityId: mgr.id, workDate: day, punchIn: inAt, punchOut: outAt, hours: outAt ? String((outAt.getTime() - inAt.getTime()) / H) : null, externalJob: job });
    await db.insert(timekeepingRecords).values([
      tk("t1", a, at(6, 20), at(17, 30)),
      tk("t2", d, at(8), at(16)), // not scheduled
      tk("t3", e, at(6), null), // missed punch (no clock-out)
      tk("t4", null, at(9), at(10)), // nursing punch not matched to anyone
      tk("t5", e, at(20), at(23, 59), "Cook"), // not nursing -> not "unscheduled"
    ]);
    for (const [emp, rate] of [[a, "20.00"], [d, "18.00"]] as const) {
      const [cur] = await db.select().from(employeePayRates).where(eq(employeePayRates.employeeId, emp));
      if (cur) await db.update(employeePayRates).set({ hourlyRate: rate, effectiveFrom: "2025-01-01", effectiveTo: null }).where(eq(employeePayRates.id, cur.id));
      else await db.insert(employeePayRates).values({ employeeId: emp, hourlyRate: rate, effectiveFrom: "2025-01-01", source: "manual" });
    }
    // Others' demo rates would cost their hours too: give e no rate in range.
    await db.update(employeePayRates).set({ effectiveFrom: "2026-01-01" }).where(eq(employeePayRates.employeeId, e));
    const now = new Date("2025-03-10T12:00:00Z");
    const r = await attendanceReport(db, corp, { preset: "custom", from: day, to: day, facilityId: mgr.id }, now);
    expect(r.late.rows).toEqual([expect.objectContaining({ minutes: 20 })]);
    expect(r.leftEarly.rows).toEqual([expect.objectContaining({ minutes: 30 })]);
    expect(r.noShows.total).toBe(1);
    expect(r.unscheduled.total).toBe(2); // d (8 h, not scheduled) and e (the missed punch, also not scheduled)
    expect(r.unmatchedNursingPunches).toBe(1);
    expect(r.missedPunches.total).toBe(1);
    expect(r.callOffs.rows).toEqual([expect.objectContaining({ reason: "Sick", status: "covered", minutesToCover: 60, noticeHours: 2 })]);
    expect(r.hoursByJob.find((j) => j.job === "CNA")).toMatchObject({ nursing: true, total: 20.2 });
    expect(r.hoursByJob.find((j) => j.job === "Cook")).toMatchObject({ nursing: false });
    // 11.17 h (stored to 2 decimals) x $20 + 8 h x $18 = 223.40 + 144 = 367.40 (no one over 40 h)
    expect(r.laborCost!.totals.regular).toBeCloseTo(367.4, 1);
    expect(r.laborCost!.totals.overtimePremium).toBe(0);
    // Without pay.view there's no cost at all.
    expect((await attendanceReport(db, don, { preset: "custom", from: day, to: day, facilityId: mgr.id }, now)).laborCost).toBeNull();
  });
});

describe("labor cost overtime premium", () => {
  it("adds half the rate for weekly hours over the threshold (40 h)", async () => {
    const { db, orgId } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const [emp] = await db.select({ id: employees.id }).from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active"))).limit(1);
    const [cur] = await db.select().from(employeePayRates).where(eq(employeePayRates.employeeId, emp.id));
    if (cur) await db.update(employeePayRates).set({ hourlyRate: "20.00", effectiveFrom: "2025-01-01", effectiveTo: null }).where(eq(employeePayRates.id, cur.id));
    else await db.insert(employeePayRates).values({ employeeId: emp.id, hourlyRate: "20.00", effectiveFrom: "2025-01-01", source: "manual" });
    // Sun Mar 2 – Thu Mar 6, 2025: 5 x 9 h = 45 h -> 5 h overtime
    const days = ["2025-03-02", "2025-03-03", "2025-03-04", "2025-03-05", "2025-03-06"];
    await db.insert(timekeepingRecords).values(days.map((d, i) => ({ organizationId: orgId, source: "aod" as const, externalId: `ot${i}`, employeeId: emp.id, facilityId: mgr.id, workDate: d, punchIn: new Date(`${d}T13:00:00Z`), punchOut: new Date(`${d}T22:00:00Z`), hours: "9", externalJob: "CNA" })));
    const r = await attendanceReport(db, corp, { preset: "custom", from: "2025-03-02", to: "2025-03-08", facilityId: mgr.id }, new Date("2025-03-20T00:00:00Z"));
    expect(r.laborCost!.totals.regular).toBe(900);
    expect(r.laborCost!.totals.overtimePremium).toBe(50); // 5 h x $20 x 0.5
  });
});
