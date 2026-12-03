import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employeePositions, schedulingRules, shifts, shiftTemplates } from "@/db/schema";
import { addDaysStr, dayOfWeek, weekStartOf } from "@/lib/tz";
import { saveMyAvailability } from "@/server/me";
import { evaluateAssignment, effectiveRules } from "@/server/scheduling/rules";
import { confirmRules, customizeForFacility, updateRule } from "@/server/scheduling/rule-settings";
import { ensureWeek } from "@/server/scheduling/schedules";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
let orgId: string;
beforeAll(async () => {
  ({ db, orgId } = await demoDb());
});

describe("rule settings (A2)", () => {
  it("starts unconfirmed; confirming needs the review box ticked; any edit resets confirmation", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    expect((await effectiveRules(db, orgId, mgr.id)).confirmed).toBe(false);
    await expect(confirmRules(db, corp, ctxFor(corp), "", false)).rejects.toThrow(/Tick the box/);
    await confirmRules(db, corp, ctxFor(corp), "Checked against OH/IN/KY rules and company policy");
    expect((await effectiveRules(db, orgId, mgr.id)).confirmed).toBe(true);
    const [rest] = await db.select().from(schedulingRules).where(and(eq(schedulingRules.organizationId, orgId), eq(schedulingRules.ruleType, "min_rest_hours")));
    // Saving a rule without changing it keeps the confirmation.
    const p0 = rest.params as { hours?: number };
    await updateRule(db, corp, ctxFor(corp), rest.id, { outcome: rest.outcome, overridable: rest.overridable, isActive: rest.isActive, params: { hours: String(p0.hours ?? "") } });
    expect((await effectiveRules(db, orgId, mgr.id)).confirmed).toBe(true);
    await updateRule(db, corp, ctxFor(corp), rest.id, { outcome: "approval_required", overridable: true, isActive: true, params: { hours: "10" } });
    const [after] = await db.select().from(schedulingRules).where(eq(schedulingRules.id, rest.id));
    expect((after.params as { hours: number }).hours).toBe(10);
    expect((await effectiveRules(db, orgId, mgr.id)).confirmed).toBe(false);
  });

  it("can't weaken the overlap rule; only rules managers can edit; facility rules override org rules", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const admin = await actorFor(db, "administrator@demo.test");
    const [ov] = await db.select().from(schedulingRules).where(eq(schedulingRules.ruleType, "overlapping_shifts"));
    await expect(updateRule(db, corp, ctxFor(corp), ov.id, { outcome: "warning", overridable: false, isActive: true, params: {} })).rejects.toThrow(/always blocked/);
    const [cons] = await db.select().from(schedulingRules).where(eq(schedulingRules.ruleType, "max_consecutive_days"));
    await expect(updateRule(db, admin, ctxFor(admin), cons.id, { outcome: "hard_block", overridable: false, isActive: true, params: {} })).rejects.toThrow(/permission/);
    const mgr = await facilityByCode(db, "MGR");
    const copy = await customizeForFacility(db, corp, ctxFor(corp), cons.id, mgr.id);
    await updateRule(db, corp, ctxFor(corp), copy.id, { outcome: "hard_block", overridable: false, isActive: true, params: { days: "5" } });
    const eff = await effectiveRules(db, orgId, mgr.id);
    expect(eff.byType.get("max_consecutive_days")?.id).toBe(copy.id);
    const crk = await facilityByCode(db, "CRK");
    expect((await effectiveRules(db, orgId, crk.id)).byType.get("max_consecutive_days")?.id).toBe(cons.id);
  });
});

describe("employee availability", () => {
  it("marking a day unavailable produces an availability warning for that day's shifts", async () => {
    const emp = await actorFor(db, "employee@demo.test");
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 35);
    await ensureWeek(db, corp, ctxFor(corp), mgr.id, week);
    const date = addDaysStr(week, 3);
    await saveMyAvailability(db, emp, ctxFor(emp), { unavailableDays: [dayOfWeek(date)], maxWeeklyHours: 32, preferredShiftCodes: ["DAY"], preferredFacilityIds: [] });
    const [pos] = await db.select({ positionId: employeePositions.positionId }).from(employeePositions).where(and(eq(employeePositions.employeeId, emp.employeeId!), eq(employeePositions.isPrimary, true)));
    const [s] = await db
      .select({ id: shifts.id })
      .from(shifts)
      .innerJoin(shiftTemplates, eq(shiftTemplates.id, shifts.shiftTemplateId))
      .where(and(eq(shifts.facilityId, mgr.id), eq(shifts.workDate, date), eq(shifts.positionId, pos.positionId), eq(shiftTemplates.code, "DAY")));
    const ev = await evaluateAssignment(db, { employeeId: emp.employeeId!, shiftId: s.id });
    expect(ev.results.find((r) => r.ruleType === "availability")?.outcome).toBe("warning");
    await expect(saveMyAvailability(db, emp, ctxFor(emp), { unavailableDays: [], maxWeeklyHours: 200, preferredShiftCodes: [], preferredFacilityIds: [] })).rejects.toThrow(/between/);
  });
});

describe("starting rule profiles", () => {
  it("the Goldwater profile applies the owner's answers to a new organization, unconfirmed", async () => {
    const { organizations, overtimeRules } = await import("@/db/schema");
    const { RULE_PROFILES, seedDefaultRules } = await import("@/db/seed/rules");
    const [org] = await db.insert(organizations).values({ name: "Profile Test Org" }).returning();
    await seedDefaultRules(db, org.id, RULE_PROFILES.goldwater);
    const rules = await db.select().from(schedulingRules).where(eq(schedulingRules.organizationId, org.id));
    const by = Object.fromEntries(rules.map((r) => [r.ruleType, r]));
    expect(by.min_rest_hours.isActive).toBe(false);
    expect(by.max_weekly_hours.isActive).toBe(false);
    expect(by.employment_classification.isActive).toBe(false);
    expect(by.max_daily_hours).toMatchObject({ isActive: true, outcome: "hard_block", overridable: true, params: { hours: 16 } });
    expect(by.max_consecutive_days).toMatchObject({ isActive: true, outcome: "warning", params: { days: 5 } });
    expect(by.overlapping_shifts).toMatchObject({ isActive: true, outcome: "hard_block", overridable: false });
    expect(rules.every((r) => r.confirmedAt === null)).toBe(true);
    const [ot] = await db.select().from(overtimeRules).where(eq(overtimeRules.organizationId, org.id));
    expect(ot).toMatchObject({ outcome: "warning", warningAtHours: null, workweekStartDay: 0 });
    expect(Number(ot.weeklyThresholdHours)).toBe(40);
    // Re-running (e.g. bootstrap again) never overwrites later edits.
    await db.update(schedulingRules).set({ params: { days: 7 } }).where(eq(schedulingRules.id, by.max_consecutive_days.id));
    await seedDefaultRules(db, org.id, RULE_PROFILES.goldwater);
    const [again] = await db.select().from(schedulingRules).where(eq(schedulingRules.id, by.max_consecutive_days.id));
    expect(again.params).toEqual({ days: 7 });
  });
});
