import { and, eq, gte, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { facilities, schedules, shifts } from "@/db/schema";
import { addDaysStr, localDate, weekStartOf } from "@/lib/tz";
import { ensureWeeksExist, keepSchedulesAhead, weeksAhead } from "@/server/scheduling/schedules";
import { demoDb, facilityByCode } from "./helpers";

let db: Db;
beforeAll(async () => {
  ({ db } = await demoDb());
});

describe("schedules always exist", () => {
  it("covers this week through the end of next month, at least 8 weeks", () => {
    const w = weeksAhead("America/Chicago", new Date("2026-12-22T18:00:00Z"));
    expect(w[0]).toBe("2026-12-20");
    expect(w.length).toBeGreaterThanOrEqual(8);
    expect(w[w.length - 1] <= "2027-01-31" || w.length === 8).toBe(true);
    expect(addDaysStr(w[w.length - 1], 6) >= "2027-01-31").toBe(true);
    const late = weeksAhead("America/Chicago", new Date("2026-12-02T18:00:00Z"));
    expect(addDaysStr(late[late.length - 1], 6) >= "2027-01-31").toBe(true);
  });

  it("makes missing weeks with the budget's open shifts, never past weeks, never twice", async () => {
    const mgr = await facilityByCode(db, "MGR");
    const now = new Date();
    const made = await keepSchedulesAhead(db, now);
    expect(made).toBeGreaterThan(0);
    const weeks = weeksAhead(mgr.timezone, now);
    const rows = await db.select().from(schedules).where(and(eq(schedules.facilityId, mgr.id), isNull(schedules.departmentId), gte(schedules.periodStart, weeks[0])));
    for (const w of weeks) expect(rows.some((r) => r.periodStart === w)).toBe(true);
    const last = rows.find((r) => r.periodStart === weeks[weeks.length - 1])!;
    expect(last.status).toBe("draft");
    expect((await db.select().from(shifts).where(eq(shifts.scheduleId, last.id))).length).toBeGreaterThan(0);
    // Again: nothing new.
    expect(await keepSchedulesAhead(db, now)).toBe(0);
    // A past week isn't made by opening it.
    const past = addDaysStr(weekStartOf(localDate(now, mgr.timezone), 0), -70);
    expect(await ensureWeeksExist(db, mgr.id, [past], now)).toBe(0);
    // A far-future week is made when opened.
    const far = addDaysStr(weeks[weeks.length - 1], 21);
    expect(await ensureWeeksExist(db, mgr.id, [far], now)).toBe(1);
  });

  it("skips buildings without a staffing budget", async () => {
    const [f] = await db.insert(facilities).values({ organizationId: (await facilityByCode(db, "MGR")).organizationId, code: "NOB", name: "No Budget Home", timezone: "America/Chicago" }).returning();
    expect(await ensureWeeksExist(db, f.id, weeksAhead(f.timezone))).toBe(0);
  });
});
