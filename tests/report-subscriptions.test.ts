import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { auditLogs, employees, positions, reportSubscriptions, timekeepingRecords } from "@/db/schema";
import { clearProviders, registerProvider } from "@/server/notifications";
import type { OutgoingMessage } from "@/server/notify-providers";
import type { Actor } from "@/server/rbac/access";
import { createSubscription, deleteSubscription, listMySubscriptions, nextRunAfter, previousWeek, runReportSubscriptions, setSubscriptionEnabled } from "@/server/report-subscriptions";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

const TZ = "America/Chicago";
let db: Db;
let corp: Actor;
let scheduler: Actor;
let mgr: { id: string };
let daId: string;
const sent: { to: string; m: OutgoingMessage }[] = [];

beforeAll(async () => {
  let orgId: string;
  ({ db, orgId } = await demoDb());
  corp = await actorFor(db, "corporate@demo.test");
  scheduler = await actorFor(db, "scheduler@demo.test");
  mgr = await facilityByCode(db, "MGR");
  const [da] = await db.insert(positions).values({ organizationId: orgId, code: "Dietary Aide", name: "Dietary Aide" }).returning();
  daId = da.id;
  const [e] = await db.select().from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active")));
  // 8 h on Tuesday 2027-03-02 (the week of Sun 2027-02-28).
  await db.insert(timekeepingRecords).values({ organizationId: orgId, externalId: "rs-1", employeeId: e.id, facilityId: mgr.id, workDate: "2027-03-02", externalJob: "Dietary Aide", hours: "8", approved: true, source: "demo", punchIn: new Date("2027-03-02T12:00:00Z"), punchOut: new Date("2027-03-02T20:00:00Z") });
  registerProvider({ channel: "email", name: "test", async send(to, m) { sent.push({ to: to.email, m }); } });
});
afterAll(() => clearProviders());

describe("scheduled report emails", () => {
  it("works out the next send time and the previous week in the organization's time zone", () => {
    // Saturday 2027-03-06 10:00 Chicago → Sunday 2027-03-07 07:00 CST (13:00 UTC).
    expect(nextRunAfter(new Date("2027-03-06T16:00:00Z"), 0, 7, TZ).toISOString()).toBe("2027-03-07T13:00:00.000Z");
    // Exactly at the send time → the following week, which is after daylight saving starts (7:00 CDT = 12:00 UTC).
    expect(nextRunAfter(new Date("2027-03-07T13:00:00Z"), 0, 7, TZ).toISOString()).toBe("2027-03-14T12:00:00.000Z");
    // Sunday morning → the Sunday–Saturday that just ended; Monday too.
    expect(previousWeek(new Date("2027-03-07T12:00:00Z"), TZ, 0)).toEqual({ from: "2027-02-28", to: "2027-03-06" });
    expect(previousWeek(new Date("2027-03-08T15:00:00Z"), TZ, 0)).toEqual({ from: "2027-02-28", to: "2027-03-06" });
  });

  it("emails the previous week with the Excel attached, once, then waits for next week", async () => {
    const sub = await createSubscription(db, corp, ctxFor(corp), { report: "position_days", jobIds: [daId], weekday: 0, hour: 7 }, new Date("2027-03-06T16:00:00Z"));
    // The demo organization is on Eastern time: 7:00 EST = 12:00 UTC.
    expect(sub.nextRunAt.toISOString()).toBe("2027-03-07T12:00:00.000Z");
    // Not due yet.
    expect((await runReportSubscriptions(db, new Date("2027-03-07T11:55:00Z"))).due).toBe(0);
    const at = new Date("2027-03-07T12:02:00Z");
    const [a, b] = await Promise.all([runReportSubscriptions(db, at), runReportSubscriptions(db, at)]);
    expect(a.sent + b.sent).toBe(1); // two servers: still one email
    expect(sent).toHaveLength(1);
    const { to, m } = sent[0];
    expect(to).toBe(corp.email);
    expect(m.title).toBe("Hours by day: Sun 2/28 – Sat 3/6");
    expect(m.body).toContain("Dietary Aide: 8 hours, no overtime");
    expect(m.link).toContain("view=daybyday&from=2027-02-28&to=2027-03-06");
    expect(m.attachments?.[0].filename).toMatch(/^shifthq-hours-by-day-dietary-aide-all-facilities-2027-02-28-to-2027-03-06\.xlsx$/);
    expect(m.attachments?.[0].content.subarray(0, 2).toString()).toBe("PK");
    const [row] = await db.select().from(reportSubscriptions).where(eq(reportSubscriptions.id, sub.id));
    expect(row.nextRunAt.toISOString()).toBe("2027-03-14T11:00:00.000Z"); // 7:00 EDT
    expect(row.lastStatus).toBe("sent");
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "report.exported"));
    expect(logs.some((l) => l.actorUserId === corp.userId && l.actorType === "system")).toBe(true);
    expect((await listMySubscriptions(db, corp))[0]).toMatchObject({ positions: ["Dietary Aide"], buildings: null, schedule: "Every Sunday at 7 a.m.", lastStatus: "sent" });
    // Paused: nothing goes out.
    await setSubscriptionEnabled(db, corp, ctxFor(corp), sub.id, false);
    expect((await runReportSubscriptions(db, new Date("2027-03-14T11:05:00Z"))).due).toBe(0);
    await deleteSubscription(db, corp, ctxFor(corp), sub.id);
    expect(await listMySubscriptions(db, corp)).toHaveLength(0);
  });

  it("only people who can export reports can schedule them", async () => {
    await expect(createSubscription(db, scheduler, ctxFor(scheduler), { report: "position_days", jobIds: [daId], weekday: 0, hour: 7 })).rejects.toThrow(/permission/);
    await expect(createSubscription(db, corp, ctxFor(corp), { report: "position_days", jobIds: [], weekday: 0, hour: 7 })).rejects.toThrow(/position/);
  });

  it("someone else's scheduled report can't be changed", async () => {
    const sub = await createSubscription(db, corp, ctxFor(corp), { report: "position_days", jobIds: [daId], facilityIds: [mgr.id], weekday: 1, hour: 6 });
    const admin = await actorFor(db, "administrator@demo.test");
    await expect(deleteSubscription(db, admin, ctxFor(admin), sub.id)).rejects.toThrow(/wasn't found/);
  });
});
