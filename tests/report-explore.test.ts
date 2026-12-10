import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employees, positions, timekeepingRecords } from "@/db/schema";
import { addDaysStr, dayOfWeek, localDate, weekStartOf } from "@/lib/tz";
import { exploreReport, filterOptions, nextDim } from "@/server/report-explore";
import { exportReport } from "@/server/report-exports";
import { parseDimensionFilter } from "@/server/report-filters";
import { laborReport } from "@/server/reports";
import type { Actor } from "@/server/rbac/access";
import { ensureWeek } from "@/server/scheduling/schedules";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
let orgId: string;
let corp: Actor, admin: Actor;
let mgr: { id: string };
let other: { id: string };
let rnId: string, cnaId: string, empId: string;
const today = localDate(new Date(), "America/New_York");
const W = addDaysStr(weekStartOf(today, 0), 84); // a clean future week (Sunday start)
const period = { preset: "custom" as const, from: W, to: addDaysStr(W, 6) };

beforeAll(async () => {
  ({ db, orgId } = await demoDb());
  [corp, admin] = await Promise.all(["corporate", "administrator"].map((n) => actorFor(db, `${n}@demo.test`)));
  mgr = await facilityByCode(db, "MGR");
  const [o] = (await db.query.facilities.findMany()).filter((f) => f.id !== mgr.id);
  other = o;
  await ensureWeek(db, corp, ctxFor(corp), mgr.id, W);
  const pos = await db.select().from(positions).where(eq(positions.organizationId, orgId));
  rnId = pos.find((p) => p.code === "RN")!.id;
  cnaId = pos.find((p) => p.code === "CNA")!.id;
  // "Nurse" slot type filled by RN and LPN (as at Goldwater).
  const [nurse] = await db.insert(positions).values({ organizationId: orgId, code: "Nurse", name: "Nurse", isClinical: true }).returning();
  await db.update(positions).set({ alsoFills: [nurse.id] }).where(and(eq(positions.organizationId, orgId), eq(positions.code, "RN")));
  const [e] = await db.select().from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active")));
  empId = e.id;
  const punch = (id: string, day: number, job: string, dept: string, hours: string) => ({ organizationId: orgId, externalId: `explore-${id}`, employeeId: empId, facilityId: mgr.id, workDate: addDaysStr(W, day), externalJob: job, externalDepartment: dept, hours, approved: true, source: "demo" as const, punchIn: new Date(`${addDaysStr(W, day)}T12:00:00Z`), punchOut: new Date(`${addDaysStr(W, day)}T20:00:00Z`) });
  await db.insert(timekeepingRecords).values([punch("1", 1, "RN", "Nursing", "8"), punch("2", 2, "CNA", "Nursing", "7.5"), punch("3", 3, "Dietary Aide", "Dietary", "6")]);
});

describe("report filters", () => {
  it("reads buildings, departments, job types, days and a person from the URL", () => {
    const f = parseDimensionFilter(new URLSearchParams("fac=a&fac=b&dept=Nursing&dept=Dietary&job=x,y&dow=1,3&emp=e1"));
    expect(f).toEqual({ facilityIds: ["a", "b"], departments: ["Nursing", "Dietary"], jobs: ["x", "y"], weekdays: [1, 3], employeeId: "e1" });
    expect(parseDimensionFilter(new URLSearchParams("facilityId=a&dow=0,1,2,3,4,5,6"))).toMatchObject({ facilityIds: ["a"], weekdays: undefined });
  });

  it("filters clocked hours by job type (Nurse includes RN), department and day of week", async () => {
    const base = { ...period, facilityIds: [mgr.id] };
    const all = await laborReport(db, corp, base);
    expect(all.totals.clockedHours).toBe(21.5);
    const nurse = (await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, "Nurse"))))[0];
    expect((await laborReport(db, corp, { ...base, jobs: [nurse.id] })).totals.clockedHours).toBe(8);
    expect((await laborReport(db, corp, { ...base, jobs: [cnaId] })).totals.clockedHours).toBe(7.5);
    expect((await laborReport(db, corp, { ...base, departments: ["dietary"] })).totals.clockedHours).toBe(6);
    expect((await laborReport(db, corp, { ...base, weekdays: [dayOfWeek(addDaysStr(W, 1))] })).totals.clockedHours).toBe(8);
    // A weekday filter also trims budget and schedule to those days.
    const mon = await laborReport(db, corp, { ...base, weekdays: [1] });
    expect(mon.totals.budgetHours).toBeGreaterThan(0);
    expect(mon.totals.budgetHours).toBeLessThan(all.totals.budgetHours);
  });

  it("keeps a facility administrator to their own building", async () => {
    await expect(laborReport(db, admin, { ...period, facilityIds: [other.id] })).rejects.toThrow();
    const opts = await filterOptions(db, admin, period);
    expect(opts.facilities.map((f) => f.id)).toEqual([mgr.id]);
    expect(opts.departments).toContain("Nursing");
  });
});

describe("explore and drill-down", () => {
  it("adds up to the same totals as the summary", async () => {
    const f = { ...period, facilityIds: [mgr.id] };
    const sum = await laborReport(db, corp, f);
    const e = await exploreReport(db, corp, f, "job");
    expect(e.totals.clocked).toBe(sum.totals.clockedHours);
    expect(e.totals.budget).toBeCloseTo(sum.totals.budgetHours, 0);
    expect(e.totals.scheduled).toBe(sum.totals.scheduledHours);
    expect(e.rows.reduce((a, r) => a + r.clocked, 0)).toBeCloseTo(21.5, 5);
    const rn = e.rows.find((r) => r.label === "RN")!;
    expect(rn.clocked).toBe(8);
    expect(rn.drill).toEqual({ job: rnId });
  });

  it("drills building → job type → department → person → day → every punch", async () => {
    expect(nextDim("facility", period)).toBe("job");
    expect(nextDim("job", { ...period, facilityIds: [mgr.id] })).toBe("department");
    expect(nextDim("department", { ...period, facilityIds: [mgr.id], jobs: [rnId] })).toBe("employee");
    expect(nextDim("employee", { ...period, facilityIds: [mgr.id], jobs: [rnId], departments: ["Nursing"], employeeId: empId })).toBe("date");
    expect(nextDim("date", period)).toBe("records");

    const byPerson = await exploreReport(db, corp, { ...period, facilityIds: [mgr.id], departments: ["Nursing"] }, "employee");
    const me = byPerson.rows.find((r) => r.key === empId)!;
    expect(me.clocked).toBe(15.5);
    const recs = await exploreReport(db, corp, { ...period, facilityIds: [mgr.id], employeeId: empId }, "records");
    expect(recs.records!.punches.total).toBe(3);
    expect(recs.records!.punches.rows.map((p) => p.job).sort()).toEqual(["CNA", "Dietary Aide", "RN"]);
  });

  it("groups by day of week and exports the drill-down to CSV", async () => {
    const e = await exploreReport(db, corp, { ...period, facilityIds: [mgr.id] }, "weekday");
    expect(e.rows.map((r) => r.label)).toContain("Monday");
    const csv = await exportReport(db, corp, ctxFor(corp), { filter: { ...period, facilityIds: [mgr.id], employeeId: empId }, format: "csv", sheet: "punch_detail" });
    const text = typeof csv.body === "string" ? csv.body : Buffer.from(csv.body as Uint8Array).toString("utf8");
    expect(text.split("\n").filter((l) => l.trim()).length).toBe(4); // header + 3 punches
  });
});

describe("daily labor audit", () => {
  it("7-day budget covers all seven days, even before the building's budget start date", async () => {
    const { dailyLaborReport } = await import("@/server/report-daily");
    const weekBudget = async (date: string) => {
      const r = await dailyLaborReport(db, corp, { date, facilityIds: [mgr.id] });
      const days = await Promise.all(Array.from({ length: 7 }, (_, i) => dailyLaborReport(db, corp, { date: addDaysStr(date, -i), facilityIds: [mgr.id] })));
      return { week: r.sections.map((s) => s.rows[0].week.budget), sumOfDays: r.sections.map((s) => s.rows[0] && days.reduce((a, d) => a + d.sections.find((x) => x.jobId === s.jobId)!.rows[0].day.budget, 0)) };
    };
    const inForce = await weekBudget(addDaysStr(W, 1));
    expect(inForce.week).toEqual(inForce.sumOfDays);
    // The demo budget starts 2026-01-01; the window ending 2026-01-02 has 5 days before it.
    const early = await weekBudget("2026-01-02");
    expect(early.week).toEqual(inForce.week);
  });

  it("shows actual vs budget by building and shift, per job type, with a 7-day column and who worked", async () => {
    const { dailyLaborReport, bucketForTemplate, bucketForTime, bucketForPunch } = await import("@/server/report-daily");
    const r = await dailyLaborReport(db, corp, { date: addDaysStr(W, 1), facilityIds: [mgr.id] });
    const rn = r.sections.find((s) => s.jobId === rnId)!;
    expect(rn.title).toMatch(/^RNs/);
    const row = rn.rows[0];
    expect(row.facilityId).toBe(mgr.id);
    const am = row.cells[0];
    expect(am.actual).toBe(8);
    expect(am.length).toBe(8);
    expect(am.variance).toBe(8 - am.budget);
    expect(am.shiftEq).toBeCloseTo(am.variance / 8, 2);
    expect(row.day.actual).toBe(8);
    expect(row.people).toEqual([expect.objectContaining({ bucket: 0, role: "RN", hours: 8 })]);
    // The 7-day window ends on the report date.
    expect(r.weekFrom).toBe(addDaysStr(W, -5));
    const r2 = await dailyLaborReport(db, corp, { date: addDaysStr(W, 2), facilityIds: [mgr.id] });
    const rnWeek = r2.sections.find((s) => s.jobId === rnId)!.rows[0].week;
    expect(rnWeek.actual).toBe(8);
    const cna = r2.sections.find((s) => s.jobId === cnaId)!.rows[0];
    expect(cna.day.actual).toBe(7.5);
    // A dietary punch isn't a scheduled job type, so it's left out.
    const diet = await dailyLaborReport(db, corp, { date: addDaysStr(W, 3), facilityIds: [mgr.id] });
    expect(diet.sections.reduce((a, s) => a + s.total.day.actual, 0)).toBe(0);
    // Facility admins only see their own building.
    await expect(dailyLaborReport(db, admin, { date: addDaysStr(W, 1), facilityIds: [other.id] })).rejects.toThrow();
    // Shift buckets (Goldwater names and times).
    expect(bucketForTemplate({ code: "AM", name: "AM", startTime: "06:00", endTime: "18:00" })).toBe(0);
    expect(bucketForTemplate({ code: "610", name: "6-10", startTime: "18:00", endTime: "22:00" })).toBe(2);
    expect(bucketForTemplate({ code: "NOC", name: "NOC", startTime: "18:00", endTime: "06:00" })).toBe(3);
    expect(bucketForTemplate({ code: "S2", name: "Second", startTime: "13:00", endTime: "21:00" })).toBe(1);
    expect(bucketForTime(17 * 60 + 55, 4)).toBe(2);
    expect(bucketForTime(17 * 60 + 55, 12)).toBe(3);
    expect(bucketForTime(5 * 60 + 47, 12)).toBe(0);
    // Worked shifts follow the owner's file (cases taken from it). 12-hour building: AM, 6-10, NOC.
    const twelve = (b: number) => b !== 1;
    const eight = (b: number) => b !== 2; // AM, PM, NOC
    const m = (h: number, mm = 0) => h * 60 + mm;
    expect(bucketForPunch(m(4, 46), 8.2, true, eight)).toBe(0); // early clock-in for a 5 a.m. shift
    expect(bucketForPunch(m(1, 40), 12.6, true, eight)).toBe(0); // NOC + AM double
    expect(bucketForPunch(m(12), 5.95, true, twelve)).toBe(2); // afternoon short shift -> 6-10
    expect(bucketForPunch(m(14, 5), 15.5, false, twelve)).toBe(3); // afternoon into the night -> NOC
    expect(bucketForPunch(m(14, 8), 11.5, false, eight)).toBe(3); // PM + NOC double -> NOC
    expect(bucketForPunch(m(13, 50), 8, true, eight)).toBe(1); // normal PM
    expect(bucketForPunch(m(18, 1), 3.9, true, twelve)).toBe(2); // 6-10
    expect(bucketForPunch(m(18), 5.8, false, twelve)).toBe(3); // past midnight -> NOC
    expect(bucketForPunch(m(17, 30), 4, true, eight)).toBe(1); // no 6-10 here -> PM
    expect(bucketForPunch(m(17), 12, false, twelve)).toBe(3);
  });
});
