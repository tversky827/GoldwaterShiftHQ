import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { notifications, positions, shifts, shiftTemplates } from "@/db/schema";
import { addDaysStr, weekStartOf } from "@/lib/tz";
import { decideExtraShift, extraShiftRequests, requestExtraShift } from "@/server/scheduling/extra-shifts";
import { addManualShift, adjustRequired, ensureWeek } from "@/server/scheduling/schedules";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
let orgId: string;
beforeAll(async () => {
  ({ db, orgId } = await demoDb());
});

describe("extra shifts need approval", () => {
  it("a scheduler can't add shifts or openings beyond the budget, but can request one; a regional director approves and it appears", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    const regional = await actorFor(db, "regional@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 14);
    const { schedule } = await ensureWeek(db, sched, ctxFor(sched), mgr.id, week);
    const [st] = await db.select().from(shiftTemplates).where(eq(shiftTemplates.facilityId, mgr.id));
    const [cna] = await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, "CNA")));
    const input = { scheduleId: schedule.id, shiftTemplateId: st.id, positionId: cna.id, date: addDaysStr(week, 2), count: 1 };

    await expect(addManualShift(db, sched, ctxFor(sched), input)).rejects.toThrow(/Request an extra shift/);
    const [budgetShift] = await db.select().from(shifts).where(eq(shifts.scheduleId, schedule.id));
    await expect(adjustRequired(db, sched, ctxFor(sched), budgetShift.id, 1)).rejects.toThrow(/needs approval/);

    await expect(requestExtraShift(db, sched, ctxFor(sched), { ...input, reason: "other", note: "" })).rejects.toThrow(/describe why/);
    const req = await requestExtraShift(db, sched, ctxFor(sched), { ...input, reason: "one_to_one", note: "Room 12 fall risk" });
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, regional.userId), eq(notifications.category, "extra_shift_request")))).length).toBeGreaterThan(0);
    const before = (await db.select().from(shifts).where(eq(shifts.scheduleId, schedule.id))).length;

    // The scheduler can't approve their own request.
    await expect(decideExtraShift(db, sched, ctxFor(sched), req.id, true)).rejects.toThrow();
    const r = await decideExtraShift(db, regional, ctxFor(regional), req.id, true);
    expect(r.shiftId).toBeTruthy();
    const after = await db.select().from(shifts).where(eq(shifts.scheduleId, schedule.id));
    expect(after.length).toBe(before + 1);
    expect(after.find((s) => s.id === r.shiftId)!.notes).toBe("1:1 patient: Room 12 fall risk");
    await expect(decideExtraShift(db, regional, ctxFor(regional), req.id, true)).rejects.toThrow(/already decided/);

    const list = await extraShiftRequests(db, sched, mgr.id, schedule.id);
    expect(list.find((x) => x.id === req.id)).toMatchObject({ status: "approved", reason: "1:1 patient" });
    expect((await db.select().from(notifications).where(and(eq(notifications.userId, sched.userId), eq(notifications.category, "extra_shift_decided")))).length).toBe(1);
  });

  it("declining needs a note and creates nothing; corporate admins can add extra shifts directly", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 21);
    const { schedule } = await ensureWeek(db, sched, ctxFor(sched), mgr.id, week);
    const [st] = await db.select().from(shiftTemplates).where(eq(shiftTemplates.facilityId, mgr.id));
    const [cna] = await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, "CNA")));
    const input = { scheduleId: schedule.id, shiftTemplateId: st.id, positionId: cna.id, date: addDaysStr(week, 1), count: 1 };
    const req = await requestExtraShift(db, sched, ctxFor(sched), { ...input, reason: "transport" });
    await expect(decideExtraShift(db, corp, ctxFor(corp), req.id, false, "")).rejects.toThrow(/why you're declining/);
    const before = (await db.select().from(shifts).where(eq(shifts.scheduleId, schedule.id))).length;
    expect((await decideExtraShift(db, corp, ctxFor(corp), req.id, false, "Use the van driver")).shiftId).toBeNull();
    expect((await db.select().from(shifts).where(eq(shifts.scheduleId, schedule.id))).length).toBe(before);
    await addManualShift(db, corp, ctxFor(corp), input);
    expect((await db.select().from(shifts).where(eq(shifts.scheduleId, schedule.id))).length).toBe(before + 1);
  });
});
