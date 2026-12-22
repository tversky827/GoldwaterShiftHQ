import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employeePositions, notifications, positions, schedules, shifts, users } from "@/db/schema";
import { addDaysStr, dayOfWeek } from "@/lib/tz";
import { assignEmployee } from "@/server/scheduling/assignments";
import { ensureMonth, monthBounds, monthView, monthWeeks, publishMonth, shiftMonth } from "@/server/scheduling/schedules";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";
import type { Actor } from "@/server/rbac/access";

let db: Db;
let corp: Actor, scheduler: Actor;
let mgr: { id: string; timezone: string };
// A month well clear of the demo data's weeks.
const MONTH = shiftMonth(new Date().toISOString().slice(0, 7), 3);

beforeAll(async () => {
  ({ db } = await demoDb());
  [corp, scheduler] = await Promise.all([actorFor(db, "corporate@demo.test"), actorFor(db, "scheduler@demo.test")]);
  mgr = await facilityByCode(db, "MGR");
});

describe("monthly scheduling", () => {
  it("month helpers: weeks are the Sundays that touch the month; bounds and month arithmetic", () => {
    expect(monthWeeks("2026-12")).toEqual(["2026-11-29", "2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27"]);
    expect(monthWeeks("2026-02")).toEqual(["2026-02-01", "2026-02-08", "2026-02-15", "2026-02-22"]);
    expect(monthBounds("2028-02")).toEqual({ first: "2028-02-01", last: "2028-02-29", days: 29 });
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    for (const w of monthWeeks(MONTH)) expect(dayOfWeek(w)).toBe(0);
  });

  it("creating a month creates every week touching it; re-running is safe", async () => {
    const r = await ensureMonth(db, scheduler, ctxFor(scheduler), mgr.id, MONTH);
    expect(r.weeks).toBe(monthWeeks(MONTH).length);
    expect(r.created).toBeGreaterThan(0);
    const list = await db.select().from(schedules).where(and(eq(schedules.facilityId, mgr.id), inArray(schedules.periodStart, monthWeeks(MONTH))));
    expect(list.length).toBe(monthWeeks(MONTH).length);
    expect((await ensureMonth(db, scheduler, ctxFor(scheduler), mgr.id, MONTH)).created).toBe(0);
  });

  it("the month view covers whole weeks, marks days outside the month, and counts only the month's days", async () => {
    const [cna] = await db.select().from(positions).where(and(eq(positions.organizationId, corp.organizationId), eq(positions.code, "CNA")));
    const v = await monthView(db, scheduler, mgr.id, MONTH, cna.id);
    expect(v.days.length % 7).toBe(0);
    expect(v.days.length).toBe(monthWeeks(MONTH).length * 7);
    expect(v.days.filter((d) => d.inMonth).length).toBe(monthBounds(MONTH).days);
    expect(v.weeks.every((w) => w.status === "draft")).toBe(true);
    const mid = v.days.find((d) => d.date === `${MONTH}-15`)!;
    expect(mid.shifts.length).toBeGreaterThan(0);
    expect(v.totals.required).toBeGreaterThan(0);
    expect(v.totals.open).toBe(v.totals.required - v.totals.filled);
  });

  it("publishing a month publishes every week and tells each scheduled person once", async () => {
    const [u] = await db.select().from(users).where(eq(users.email, "employee@demo.test"));
    const [ep] = await db.select().from(employeePositions).where(eq(employeePositions.employeeId, u.employeeId!));
    // Two shifts in different weeks of the month.
    const wk = monthWeeks(MONTH);
    const dates = [addDaysStr(wk[1], 2), addDaysStr(wk[2], 2)];
    for (const d of dates) {
      const [s] = await db.select().from(shifts).where(and(eq(shifts.facilityId, mgr.id), eq(shifts.workDate, d), eq(shifts.positionId, ep.positionId)));
      const res = await assignEmployee(db, corp, ctxFor(corp), { shiftId: s.id, employeeId: u.employeeId!, explanation: "Monthly schedule test" });
      expect(["assigned", "pending_approval"]).toContain(res.status);
    }
    const before = (await db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.category, "schedule_published")))).length;
    const r = await publishMonth(db, scheduler, ctxFor(scheduler), mgr.id, MONTH);
    expect(r.weeks).toBe(wk.length);
    expect(r.missing).toBe(0);
    const after = await db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.category, "schedule_published")));
    expect(after.length - before).toBe(1);
    expect(after.some((n) => /schedule is ready/.test(n.title) && !/week of/.test(n.body))).toBe(true);
    const v = await monthView(db, scheduler, mgr.id, MONTH);
    expect(v.weeks.every((w) => w.status === "published")).toBe(true);
  });

  it("publishing needs publish permission and an existing month", async () => {
    const employee = await actorFor(db, "employee@demo.test");
    await expect(publishMonth(db, employee, ctxFor(employee), mgr.id, MONTH)).rejects.toThrow();
    await expect(publishMonth(db, scheduler, ctxFor(scheduler), mgr.id, shiftMonth(MONTH, 6))).rejects.toThrow(/no schedule for this month/);
  });
});
