import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employees, timekeepingRecords } from "@/db/schema";
import { addDaysStr, localDate, weekStartOf } from "@/lib/tz";
import { laborReport } from "@/server/reports";
import type { Actor } from "@/server/rbac/access";
import { payAnchorFor, periodStart, trendPeriods, trendsReport } from "@/server/report-trends";
import { actorFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
let corp: Actor, admin: Actor;
let mgr: { id: string };
const today = localDate(new Date(), "America/New_York");
const W = addDaysStr(weekStartOf(today, 0), 91); // a clean future window

beforeAll(async () => {
  let orgId: string;
  ({ db, orgId } = await demoDb());
  [corp, admin] = await Promise.all(["corporate", "administrator"].map((n) => actorFor(db, `${n}@demo.test`)));
  mgr = await facilityByCode(db, "MGR");
  const [e] = await db.select().from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active")));
  const punch = (id: string, day: number, job: string, hours: string) => ({ organizationId: orgId, externalId: `trend-${id}`, employeeId: e.id, facilityId: mgr.id, workDate: addDaysStr(W, day), externalJob: job, hours, approved: true, source: "demo" as const, punchIn: new Date(`${addDaysStr(W, day)}T12:00:00Z`), punchOut: new Date(`${addDaysStr(W, day)}T20:00:00Z`) });
  await db.insert(timekeepingRecords).values([punch("1", 0, "CNA", "8"), punch("2", 1, "CNA", "8"), punch("3", 8, "RN", "12"), punch("4", 15, "Cook", "6")]);
});

describe("trend periods", () => {
  it("groups by day, Sunday workweek, two-week pay period and calendar month", () => {
    expect(periodStart("2026-12-09", "weekly", 0)).toBe("2026-12-06");
    expect(periodStart("2026-12-09", "monthly", 0)).toBe("2026-12-01");
    // Biweekly blocks count from 2026-01-04 by default.
    expect(periodStart("2026-01-17", "biweekly", 0)).toBe("2026-01-04");
    expect(periodStart("2026-01-18", "biweekly", 0)).toBe("2026-01-18");
    const months = trendPeriods("2026-10-15", "2026-12-09", "monthly", 0, "2026-12-09");
    expect(months.map((p) => [p.from, p.to, p.partial])).toEqual([
      ["2026-10-15", "2026-10-31", true],
      ["2026-11-01", "2026-11-30", false],
      ["2026-12-01", "2026-12-09", true],
    ]);
    expect(() => trendPeriods("2026-01-01", "2026-12-31", "daily", 0, "2026-12-09")).toThrow(/bars/);
  });
});

describe("pay groups", () => {
  it("gives each building its own two-week pay period", () => {
    const spec = "2026-11-22=Peoria Heights,TOL;2026-11-29=*";
    expect(payAnchorFor({ name: "Peoria Heights", code: "PH" }, spec)).toBe("2026-11-22");
    expect(payAnchorFor({ name: "Toluca", code: "TOL" }, spec)).toBe("2026-11-22");
    expect(payAnchorFor({ name: "Bloomington", code: "BLO" }, spec)).toBe("2026-11-29");
    expect(periodStart("2026-12-05", "biweekly", 0, "2026-11-22")).toBe("2026-11-22");
    expect(periodStart("2026-12-06", "biweekly", 0, "2026-11-22")).toBe("2026-12-06");
    expect(periodStart("2026-12-12", "biweekly", 0, "2026-11-29")).toBe("2026-11-29");
  });
});

describe("trends report", () => {
  it("adds up to the same clocked hours as the other reports, per period and building", async () => {
    const to = addDaysStr(W, 20);
    const r = await trendsReport(db, corp, { from: W, to, grain: "weekly", facilityIds: [mgr.id] });
    expect(r.periods.map((p) => p.from)).toEqual([W, addDaysStr(W, 7), addDaysStr(W, 14)]);
    const f = r.facilities[0];
    expect(f.points.map((p) => p.hours)).toEqual([16, 12, 6]);
    expect(r.company.map((p) => p.hours)).toEqual([16, 12, 6]);
    expect(f.jobs.map((j) => j.job)).toEqual(["CNA", "RN", "Cook"]);
    const lr = await laborReport(db, corp, { preset: "custom", from: W, to, facilityIds: [mgr.id] });
    expect(lr.totals.clockedHours).toBe(34);
    expect(r.dollarsAvailable).toBe(true);
  });

  it("hides dollars from people who can't see pay rates", async () => {
    const r = await trendsReport(db, admin, { from: W, to: addDaysStr(W, 6), grain: "daily", facilityIds: [mgr.id] });
    expect(r.dollarsAvailable).toBe(false);
    expect(r.company.every((p) => p.dollars === null)).toBe(true);
    expect(r.periods).toHaveLength(7);
  });
});
