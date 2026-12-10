import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { auditLogs, employees, positions, reportSubscriptions, timekeepingRecords } from "@/db/schema";
import { clearProviders, registerProvider } from "@/server/notifications";
import type { OutgoingMessage } from "@/server/notify-providers";
import type { Actor } from "@/server/rbac/access";
import { buildScheduledFile, SCHEDULED_REPORTS, type ScheduledReport } from "@/server/report-scheduled-export";
import { createSubscription, deleteSubscription, listMySubscriptions, nextRunAfter, rangeFor, runReportSubscriptions, sendSubscriptionNow, setSubscriptionEnabled, unsubscribe, unsubscribePreview, unsubscribeToken, updateSubscription, type ScheduleInput } from "@/server/report-subscriptions";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

const TZ = "America/Chicago";
let db: Db;
let corp: Actor;
let admin: Actor;
let scheduler: Actor;
let mgr: { id: string };
let daId: string;
const sent: { to: string; m: OutgoingMessage }[] = [];
const weekly = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({ report: "position_days", params: { jobIds: [daId] }, frequency: "weekly", weekday: 0, hour: 7, range: "last_week", recipients: [corp.email], ...over });

beforeAll(async () => {
  let orgId: string;
  ({ db, orgId } = await demoDb());
  corp = await actorFor(db, "corporate@demo.test");
  admin = await actorFor(db, "administrator@demo.test");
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

describe("when scheduled report emails go out", () => {
  it("daily, weekly and monthly, in the organization's time zone (daylight saving included)", () => {
    const sat = new Date("2027-03-06T16:00:00Z"); // Sat 10:00 CST
    expect(nextRunAfter(sat, { frequency: "daily", weekday: null, dayOfMonth: null, hour: 7 }, TZ).toISOString()).toBe("2027-03-07T13:00:00.000Z");
    expect(nextRunAfter(sat, { frequency: "daily", weekday: null, dayOfMonth: null, hour: 18 }, TZ).toISOString()).toBe("2027-03-07T00:00:00.000Z");
    expect(nextRunAfter(sat, { frequency: "weekly", weekday: 0, dayOfMonth: null, hour: 7 }, TZ).toISOString()).toBe("2027-03-07T13:00:00.000Z");
    // A week later daylight saving has started: 7:00 CDT = 12:00 UTC.
    expect(nextRunAfter(new Date("2027-03-07T13:00:00Z"), { frequency: "weekly", weekday: 0, dayOfMonth: null, hour: 7 }, TZ).toISOString()).toBe("2027-03-14T12:00:00.000Z");
    expect(nextRunAfter(sat, { frequency: "monthly", weekday: null, dayOfMonth: 1, hour: 6 }, TZ).toISOString()).toBe("2027-04-01T11:00:00.000Z");
    expect(nextRunAfter(new Date("2027-12-15T12:00:00Z"), { frequency: "monthly", weekday: null, dayOfMonth: 1, hour: 6 }, TZ).toISOString()).toBe("2028-01-01T12:00:00.000Z");
  });

  it("covers the chosen time frame, counted back from the send date", () => {
    const at = new Date("2027-03-10T13:00:00Z"); // Wednesday 3/10
    const r = (k: string, n: number | null = null) => rangeFor(k, n, at, TZ, 0);
    expect(r("yesterday")).toEqual({ from: "2027-03-09", to: "2027-03-09" });
    expect(r("last_7_days")).toEqual({ from: "2027-03-03", to: "2027-03-09" });
    expect(r("last_n_days", 14)).toEqual({ from: "2027-02-24", to: "2027-03-09" });
    expect(r("last_week")).toEqual({ from: "2027-02-28", to: "2027-03-06" });
    expect(r("last_2_weeks")).toEqual({ from: "2027-02-21", to: "2027-03-06" });
    expect(r("last_4_weeks")).toEqual({ from: "2027-02-07", to: "2027-03-06" });
    expect(r("month_to_date")).toEqual({ from: "2027-03-01", to: "2027-03-09" });
    expect(r("last_month")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(r("last_3_months")).toEqual({ from: "2026-12-01", to: "2027-02-28" });
    // On the 1st, "this month so far" means the month that just ended.
    expect(rangeFor("month_to_date", null, new Date("2027-04-01T13:00:00Z"), TZ, 0)).toEqual({ from: "2027-03-01", to: "2027-03-31" });
    expect(rangeFor("last_month", null, new Date("2027-01-01T13:00:00Z"), TZ, 0)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});

describe("scheduled report emails", () => {
  it("emails each recipient their own copy, once, with the Excel attached and a stop link", async () => {
    sent.length = 0;
    const sub = await createSubscription(db, corp, ctxFor(corp), weekly({ recipients: [corp.email, "Outside.Person@Example.com"] }), new Date("2027-03-06T16:00:00Z"));
    // The demo organization is on Eastern time: 7:00 EST = 12:00 UTC.
    expect(sub.nextRunAt.toISOString()).toBe("2027-03-07T12:00:00.000Z");
    expect(sub.recipients).toEqual([corp.email, "outside.person@example.com"]);
    expect((await runReportSubscriptions(db, new Date("2027-03-07T11:55:00Z"))).due).toBe(0);
    const at = new Date("2027-03-07T12:02:00Z");
    const [a, b] = await Promise.all([runReportSubscriptions(db, at), runReportSubscriptions(db, at)]);
    expect(a.sent + b.sent).toBe(1); // two servers: still one run
    expect(sent.map((x) => x.to)).toEqual([corp.email, "outside.person@example.com"]);
    const { m } = sent[1];
    expect(m.title).toBe("Hours by day: Sun 2/28 – Sat 3/6");
    expect(m.body).toContain("Dietary Aide: 8 hours, no overtime");
    expect(m.link).toContain("view=daybyday&from=2027-02-28&to=2027-03-06");
    expect(m.attachments?.[0].content.subarray(0, 2).toString()).toBe("PK");
    expect(m.footerLink?.href).toContain("/unsubscribe/report?");
    expect(m.footer).toContain("Corey");
    const [row] = await db.select().from(reportSubscriptions).where(eq(reportSubscriptions.id, sub.id));
    expect(row.nextRunAt.toISOString()).toBe("2027-03-14T11:00:00.000Z"); // 7:00 EDT
    expect(row.lastStatus).toBe("sent");
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "report.exported"));
    expect(logs.some((l) => l.actorUserId === corp.userId && l.actorType === "system")).toBe(true);

    // The outside person stops it with their link; the page asks first (preview changes nothing).
    const link = new URL(m.footerLink!.href);
    const [s, e, t] = ["s", "e", "t"].map((k) => link.searchParams.get(k)!);
    expect(await unsubscribePreview(db, s, e, "forged")).toBeNull();
    expect(await unsubscribePreview(db, s, e, t)).toMatchObject({ found: true, on: true, report: "Hours by day" });
    await expect(unsubscribe(db, s, e, unsubscribeToken(s, "someone@else.com"))).rejects.toThrow(/isn't valid/);
    await unsubscribe(db, s, e, t);
    expect((await listMySubscriptions(db, corp)).find((x) => x.id === sub.id)!.recipients).toEqual([corp.email]);
    expect(await unsubscribePreview(db, s, e, t)).toMatchObject({ on: false });

    // Paused: nothing goes out. Then deleted.
    await setSubscriptionEnabled(db, corp, ctxFor(corp), sub.id, false);
    expect((await runReportSubscriptions(db, new Date("2027-03-14T11:05:00Z"))).due).toBe(0);
    await deleteSubscription(db, corp, ctxFor(corp), sub.id);
    expect((await listMySubscriptions(db, corp)).some((x) => x.id === sub.id)).toBe(false);
  });

  it("every report tab can be scheduled and builds its own Excel file", async () => {
    for (const report of Object.keys(SCHEDULED_REPORTS) as ScheduledReport[]) {
      const f = await buildScheduledFile(db, corp, ctxFor(corp), report, report === "position_days" ? { jobIds: [daId] } : report === "trends" ? { grain: "weekly" } : {}, "2027-02-28", "2027-03-06");
      expect(f.body.subarray(0, 2).toString(), report).toBe("PK");
      expect(f.summary.length, report).toBeGreaterThan(0);
      expect(f.filename, report).toMatch(/\.xlsx$/);
    }
  });

  it("a daily schedule of Daily labor covers yesterday; monthly Overtime covers last month; it can be changed", async () => {
    sent.length = 0;
    const d = await createSubscription(db, corp, ctxFor(corp), { report: "daily", params: {}, frequency: "daily", hour: 6, range: "last_month", recipients: [corp.email] });
    expect(d.range).toBe("yesterday");
    await sendSubscriptionNow(db, corp, d.id, new Date("2027-03-10T13:00:00Z"));
    expect(sent.at(-1)!.m.title).toBe("Daily labor: Tue 3/9");
    expect(sent.at(-1)!.m.link).toContain("view=daily&day=2027-03-09");

    const o = await createSubscription(db, corp, ctxFor(corp), { report: "overtime", params: { facilityIds: [mgr.id] }, frequency: "monthly", dayOfMonth: 1, hour: 6, range: "last_month", recipients: [corp.email] });
    await sendSubscriptionNow(db, corp, o.id, new Date("2027-03-10T13:00:00Z"));
    expect(sent.at(-1)!.m.title).toBe("Overtime: Mon 2/1 – Sun 2/28");
    await updateSubscription(db, corp, ctxFor(corp), o.id, { report: "overtime", params: { facilityIds: [mgr.id] }, frequency: "weekly", weekday: 1, hour: 8, range: "last_n_days", rangeDays: 10, recipients: [corp.email, admin.email] }, new Date("2027-03-10T13:00:00Z"));
    const row = (await listMySubscriptions(db, corp)).find((x) => x.id === o.id)!;
    expect(row).toMatchObject({ schedule: "Every Monday at 8 a.m.", covers: "The last 10 days", recipients: [corp.email, admin.email], buildings: ["Maple Grove Health & Rehabilitation"] });
  });

  it("checks who can schedule what, and for whom", async () => {
    await expect(createSubscription(db, scheduler, ctxFor(scheduler), weekly({ recipients: [scheduler.email] }))).rejects.toThrow(/permission/);
    await expect(createSubscription(db, corp, ctxFor(corp), weekly({ params: { jobIds: [] } }))).rejects.toThrow(/position/);
    await expect(createSubscription(db, corp, ctxFor(corp), weekly({ range: "last_3_months" }))).rejects.toThrow(/62 days/);
    await expect(createSubscription(db, corp, ctxFor(corp), weekly({ frequency: "monthly", dayOfMonth: 30 }))).rejects.toThrow(/1 to 28/);
    await expect(createSubscription(db, corp, ctxFor(corp), weekly({ recipients: ["not-an-email"] }))).rejects.toThrow(/doesn't look like/);
    await expect(createSubscription(db, corp, ctxFor(corp), weekly({ recipients: [] }))).rejects.toThrow(/at least one/);
    // A building administrator can send only to people who sign in to Shift HQ, and only their buildings.
    await expect(createSubscription(db, admin, ctxFor(admin), weekly({ recipients: ["someone@gmail.com"] }))).rejects.toThrow(/sign in to Shift HQ/);
    const mine = await createSubscription(db, admin, ctxFor(admin), weekly({ recipients: [admin.email, corp.email] }));
    expect((mine.params as { facilityIds?: string[] }).facilityIds?.length).toBeGreaterThan(0);
    // Labor cost needs pay access.
    await expect(createSubscription(db, admin, ctxFor(admin), { ...weekly({ recipients: [admin.email] }), report: "cost", params: {} })).rejects.toThrow(/pay/);
    // Someone else's schedule can't be changed.
    await expect(deleteSubscription(db, corp, ctxFor(corp), mine.id)).rejects.toThrow(/wasn't found/);
  });
});
