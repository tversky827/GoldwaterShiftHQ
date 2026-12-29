import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employees, facilityCensus, timekeepingRecords } from "@/db/schema";
import { autoStateCategory } from "@/lib/state-staffing";
import { addDaysStr, localDate, weekStartOf } from "@/lib/tz";
import { bookAgency } from "@/server/scheduling/agency-bookings";
import { ensureWeek } from "@/server/scheduling/schedules";
import type { Actor } from "@/server/rbac/access";
import { quarterOf, requirementFor, skilledFromCensus, stateStaffingReport } from "@/server/report-state-staffing";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
let corp: Actor, scheduler: Actor;
let mgr: { id: string };
const D = "2025-02-03"; // long before the demo data
let orgId: string;

beforeAll(async () => {
  ({ db, orgId } = await demoDb());
  [corp, scheduler] = await Promise.all(["corporate", "scheduler"].map((n) => actorFor(db, `${n}@demo.test`)));
  mgr = await facilityByCode(db, "MGR");
  const [e] = await db.select().from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active")));
  const punch = (id: string, day: number, job: string, hours: number) => ({ organizationId: orgId, externalId: `ilstaff-${id}`, employeeId: e.id, facilityId: mgr.id, workDate: addDaysStr(D, day), externalJob: job, hours: String(hours), approved: true, source: "demo" as const, punchIn: new Date(`${addDaysStr(D, day)}T12:00:00Z`), punchOut: new Date(`${addDaysStr(D, day)}T20:00:00Z`) });
  await db.insert(timekeepingRecords).values([
    punch("1", 0, "CNA", 100),
    punch("2", 0, "LPN", 30),
    punch("3", 0, "RN", 12),
    punch("4", 0, "Director of Nursing", 8),
    punch("5", 0, "Cook", 8),
    punch("6", 1, "CNA", 200),
  ]);
  await db.insert(facilityCensus).values([
    { organizationId: orgId, facilityId: mgr.id, censusDate: D, residents: 50, details: { MCR: 20, "S-DSNP": 5, INS: 5, Medicaid: 20 }, source: "test" },
    { organizationId: orgId, facilityId: mgr.id, censusDate: addDaysStr(D, 1), residents: 50, details: null, source: "test" },
  ]);
});

describe("Illinois staffing rules", () => {
  it("works out the required hours and nurse shares", () => {
    expect(requirementFor(20, 30)).toEqual({ required: 151, licensedRequired: 37.75, rnRequired: 15.100000000000001 });
    // Skilled = straight Medicare A (MCR) only.
    expect(skilledFromCensus({ MCR: 10, "S-DSNP": 5, INS: 5, Medicaid: 30 }, 50)).toBe(10);
    expect(skilledFromCensus({ "Total S-DSNP M/C,INS": 18, MCR: 10 }, 50)).toBe(10);
    expect(skilledFromCensus({ MCR: 10, INS: 5 }, 50, "MCR,INS")).toBe(15);
    expect(skilledFromCensus({ Medicaid: 30 }, 50)).toBeNull();
    expect(skilledFromCensus({ MCR: 80 }, 50)).toBe(50);
    expect(quarterOf("2026-12-29")).toMatchObject({ from: "2026-10-01", to: "2026-12-31", label: "Q4 2026" });
  });

  it("guesses each job type's category from its name", () => {
    expect(autoStateCategory("RN", "Registered Nurse")).toBe("rn");
    expect(autoStateCategory("", "Temp RN")).toBe("rn");
    expect(autoStateCategory("LPN", "LPN")).toBe("lpn");
    expect(autoStateCategory("", "Director of Nursing")).toBe("don");
    expect(autoStateCategory("", "ADON")).toBe("rn");
    expect(autoStateCategory("CNA", "Certified Nurse Aide")).toBe("aide");
    expect(autoStateCategory("", "Social Services Director")).toBe("part30");
    expect(autoStateCategory("", "Activity Aide")).toBe("other");
    expect(autoStateCategory("", "Physical Therapist")).toBe("other");
    expect(autoStateCategory("", "PT Assistant")).toBe("other");
    expect(autoStateCategory("", "Recreational Program Director")).toBe("part30");
    expect(autoStateCategory("", "Maintenance Director")).toBe("none");
    expect(autoStateCategory("", "Housekeeping")).toBe("none");
    expect(autoStateCategory("", "Cook")).toBe("none");
    expect(autoStateCategory("NURSE", "Nurse")).toBe("none");
  });
});

describe("state staffing report", () => {
  it("compares past days with the requirement (DON at 50%, cooks not counted)", async () => {
    const r = await stateStaffingReport(db, corp, { mode: "past", from: D, to: addDaysStr(D, 2), facilityIds: [mgr.id] });
    const [d0, d1, d2] = r.facilities[0].days;
    // 20 skilled × 3.8 + 30 intermediate × 2.5 = 151 h; counted 100 + 30 + 12 + 8 × 50% = 146 h.
    expect(d0).toMatchObject({ status: "short", skilled: 20, intermediate: 30, required: 151, actual: { total: 146, licensed: 46, rn: 16 }, short: { total: 5, licensed: 0, rn: 0 } });
    expect(d0.jobs.find((j) => j.job === "Cook")?.counted).toBe(0);
    // No Medicare count: everyone counted as skilled (50 × 3.8 = 190 h). 200 h of CNAs is enough in total, but no nurses.
    expect(d1).toMatchObject({ assumedSkilled: true, required: 190, status: "short", short: { total: 0, licensed: 47.5, rn: 19 } });
    expect(d2.status).toBe("nodata");
    const s = r.facilities[0].summary;
    expect(s).toMatchObject({ days: 2, daysShort: 2 });
    expect(s.total).toMatchObject({ daysShort: 1, missing: 5, deviation: 3.3, fineRisk: false });
    expect(s.rn).toMatchObject({ daysShort: 1, deviation: 100, fineRisk: true });
    expect(r.notCounted).toEqual([{ job: "Cook", hours: 8 }]);
    expect(r.assumedSkilledDays).toBe(1);
  });

  it("forecasts coming days from the schedule and the trailing census", async () => {
    const yesterday = addDaysStr(localDate(new Date(), "America/New_York"), -1);
    await db.insert(facilityCensus).values({ organizationId: orgId, facilityId: mgr.id, censusDate: yesterday, residents: 60, details: { MCR: 12, Medicaid: 48 }, source: "test" }).onConflictDoNothing();
    const today = addDaysStr(yesterday, 1);
    for (const w of [weekStartOf(today, 0), addDaysStr(weekStartOf(today, 0), 7)]) await ensureWeek(db, corp, ctxFor(corp), mgr.id, w);
    const before = await stateStaffingReport(db, corp, { mode: "future", days: 7, facilityIds: [mgr.id] });
    const day = before.facilities[0].days.find((d) => d.status !== "nodata")!;
    // Book agency into one open slot that day: it moves from "if filled" into the scheduled hours.
    const { shifts } = await import("@/db/schema");
    const [s] = await db.select().from(shifts).where(and(eq(shifts.facilityId, mgr.id), eq(shifts.workDate, day.date)));
    await bookAgency(db, corp, ctxFor(corp), { shiftId: s.id, agency: "Clipboard", workerName: "Test Person" });
    const r = await stateStaffingReport(db, corp, { mode: "future", days: 7, facilityIds: [mgr.id] });
    const after = r.facilities[0].days.find((d) => d.date === day.date)!;
    expect(after.actual.total).toBeGreaterThan(day.actual.total);
    expect(after.ifFilled!.total).toBeCloseTo(day.ifFilled!.total, 1);
    expect(after.jobs.some((j) => j.source === "agency")).toBe(true);
    // Trailing census: 12 skilled of 60.
    expect(after).toMatchObject({ residents: 60, skilled: 12, intermediate: 48, required: 165.6 });
    expect(r.dates).toHaveLength(7);
    const withSchedule = r.facilities[0].days.filter((d) => d.status !== "nodata");
    expect(withSchedule.length).toBeGreaterThan(0);
    for (const d of withSchedule) {
      expect(d.residents).toBeGreaterThan(0);
      expect(d.ifFilled!.total).toBeGreaterThanOrEqual(d.actual.total);
    }
  });

  it("counts set weekday hours for staff who don't clock in (only on days without punches)", async () => {
    const { employeePositions, positions } = await import("@/db/schema");
    const [don] = await db.insert(positions).values({ organizationId: orgId, code: "DON-SET", name: "DON (salaried)", stateStaffing: "don", stateAssumedHours: "8" }).returning();
    const [p] = await db.insert(employees).values({ organizationId: orgId, firstName: "Sal", lastName: "Aried", homeFacilityId: mgr.id, employmentStatus: "active", isDemo: true }).returning();
    await db.insert(employeePositions).values({ employeeId: p.id, positionId: don.id, isPrimary: true });
    const mon = addDaysStr(D, 7), tue = addDaysStr(D, 8), sat = addDaysStr(D, 12);
    const [e] = await db.select().from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active")));
    const row = (id: string, emp: string, day: string, job: string, hours: number) => ({ organizationId: orgId, externalId: `ilset-${id}`, employeeId: emp, facilityId: mgr.id, workDate: day, externalJob: job, hours: String(hours), approved: true, source: "demo" as const, punchIn: new Date(`${day}T12:00:00Z`), punchOut: new Date(`${day}T20:00:00Z`) });
    await db.insert(timekeepingRecords).values([row("1", e.id, mon, "CNA", 100), row("2", e.id, tue, "CNA", 100), row("3", p.id, tue, "DON (salaried)", 10), row("4", e.id, sat, "CNA", 100)]);
    await db.insert(facilityCensus).values([mon, tue, sat].map((d) => ({ organizationId: orgId, facilityId: mgr.id, censusDate: d, residents: 30, details: { MCR: 0, Medicaid: 30 }, source: "test" })));
    const r = await stateStaffingReport(db, corp, { mode: "past", from: mon, to: sat, facilityIds: [mgr.id] });
    const day = (d: string) => r.facilities[0].days.find((x) => x.date === d)!;
    // Monday: no punches → 8 set hours, half counts as RN time.
    expect(day(mon).jobs.find((j) => j.source === "set")).toMatchObject({ job: "DON (salaried)", hours: 8, counted: 4 });
    expect(day(mon).actual).toMatchObject({ total: 104, rn: 4 });
    // Tuesday: they clocked 10 h, so the punches count instead.
    expect(day(tue).jobs.some((j) => j.source === "set")).toBe(false);
    expect(day(tue).actual.rn).toBe(5);
    // Saturday: weekdays only.
    expect(day(sat).jobs.some((j) => j.source === "set")).toBe(false);
  });

  it("builds the Excel file and the scheduled-email summary (past time frame + next 14 days)", async () => {
    const { buildScheduledFile } = await import("@/server/report-scheduled-export");
    const f = await buildScheduledFile(db, corp, ctxFor(corp), "state", { facilityIds: [mgr.id] }, D, addDaysStr(D, 1));
    expect(f.filename).toMatch(/state-staffing-past-and-coming/);
    expect(f.body.length).toBeGreaterThan(1000);
    expect(f.summary[0]).toMatch(/^Past days \(2025-02-03 to 2025-02-04\): 2 building-days short of 2 \(MGR\); more than 10% short: MGR\.$/);
    expect(f.summary[1]).toMatch(/^Coming 14 days/);
  });

  it("is only for people who can see reports", async () => {
    await expect(stateStaffingReport(db, scheduler, { mode: "past", from: D, to: D })).rejects.toThrow();
  });
});
