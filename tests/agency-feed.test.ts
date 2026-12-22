import { and, eq, gte } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { agencyBookings, agencyFeedShifts, agencyShifts, positions, shifts } from "@/db/schema";
import { addDaysStr, localDate, weekStartOf } from "@/lib/tz";
import { agencyShiftsFor, saveAgencyRows } from "@/server/agency";
import { applyFeed, feedStatus, isFeedCsv, parseFeedCsv, pullFeed, retryWaiting, type SftpLike } from "@/server/agency-feed";
import { unfilledShifts } from "@/server/marketplace/listings";
import { bookAgency, cancelAgencyBooking } from "@/server/scheduling/agency-bookings";
import { filledCountOf, filledSql } from "@/server/scheduling/filled";
import { ensureWeek } from "@/server/scheduling/schedules";
import { overbookedAgency } from "@/server/agency-overbooked";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

const HEAD = "row_type,shift_id,building,scheduled_date,scheduled_start,scheduled_end,role,worker_id,worker_first_name,worker_last_name,status,cancelled_by,cancelled_at,clock_in,clock_out,break_minutes,paid_hours,bill_rate,total_charge,updated_at";
type R = Partial<Record<"type" | "id" | "building" | "start" | "end" | "role" | "worker" | "first" | "last" | "status" | "by" | "cin" | "cout" | "brk" | "paid" | "rate" | "charge" | "upd", string>>;
const line = (r: R) =>
  [r.type ?? "SHIFT", r.id, r.building ?? "Goldwater Care Maple Grove Health & Rehabilitation", (r.start ?? "").slice(0, 10), r.start, r.end, r.role ?? "", r.worker ?? "w1", r.first ?? "", r.last ?? "", r.status ?? "", r.by ?? "", r.by ? r.upd : "", r.cin ?? "", r.cout ?? "", r.brk ?? "", r.paid ?? "", r.rate ?? "", r.charge ?? "", r.upd ?? "2026-12-20T00:00:00Z"]
    .map((v) => (v ?? "").toString())
    .join(",");
const csv = (...rows: R[]) => [HEAD, ...rows.map(line)].join("\n");

let db: Db;
let orgId: string;
beforeAll(async () => {
  ({ db, orgId } = await demoDb());
});

async function futureShift(weeksAhead: number) {
  const sched = await actorFor(db, "scheduler@demo.test");
  const mgr = await facilityByCode(db, "MGR");
  const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 7 * weeksAhead);
  const { schedule } = await ensureWeek(db, sched, ctxFor(sched), mgr.id, week);
  const [shift] = await db.select().from(shifts).where(and(eq(shifts.scheduleId, schedule.id), gte(shifts.requiredCount, 2)));
  const [pos] = await db.select().from(positions).where(eq(positions.id, shift.positionId));
  return { sched, mgr, shift, role: pos.code.toUpperCase() };
}

describe("Clipboard SFTP feed", () => {
  it("reads the feed file (UTC times, masked names, newest version of a shift wins)", () => {
    const text = csv(
      { id: "a", start: "2026-12-13T00:00:00Z", end: "2026-12-13T12:00:00Z", role: "LVN", first: "<name>", last: "<name>", status: "BOOKED", upd: "2026-12-10T00:00:00Z" },
      { id: "a", start: "2026-12-13T00:00:00Z", end: "2026-12-13T12:00:00Z", role: "LVN", first: "Ana", last: "Diaz", status: "WORKED", paid: "11.5", charge: "533.02", upd: "2026-12-14T00:00:00Z" },
      { type: "WEEKLY_OVERTIME", id: "ot", start: "2026-12-06T06:00:00Z", end: "2026-12-13T05:59:59Z", charge: "172.65" },
    );
    expect(isFeedCsv(text)).toBe(true);
    const p = parseFeedCsv(text);
    expect(p.rows).toHaveLength(2);
    expect(p.rows.find((r) => r.shiftId === "a")).toMatchObject({ status: "WORKED", workerName: "Ana Diaz", paidHours: 11.5, totalCharge: 533.02 });
    expect(parseFeedCsv(csv({ id: "m", start: "2026-12-13T00:00:00Z", end: "2026-12-13T12:00:00Z", first: "<name>", last: "<name>", status: "BOOKED" })).rows[0].workerName).toBeNull();
  });

  it("puts bookings on the schedule, links hand-typed ones, takes cancellations off and respects a scheduler's removal", async () => {
    const { sched, mgr, shift, role } = await futureShift(5);
    const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
    const base = { start: iso(shift.startsAt), end: iso(shift.endsAt), role, status: "BOOKED" };
    const filled0 = await filledCountOf(db, shift.id);

    // A scheduler had already typed in "Jane D." from Clipboard: the feed links it instead of doubling.
    const manual = await bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, workerName: "Jane D." });
    let r = await applyFeed(db, orgId, parseFeedCsv(csv({ ...base, id: "b1", worker: "w-jane", first: "Jane", last: "Doe" }, { ...base, id: "b2", worker: "w-ken", first: "Ken", last: "Lo" })), "f1.csv");
    expect(r.placed).toBe(2);
    expect(await filledCountOf(db, shift.id)).toBe(filled0 + 2);
    const [f1] = await db.select().from(agencyFeedShifts).where(eq(agencyFeedShifts.externalId, "b1"));
    expect(f1.bookingId).toBe(manual);
    const [ken] = await db.select().from(agencyFeedShifts).where(eq(agencyFeedShifts.externalId, "b2"));
    const [kenBooking] = await db.select().from(agencyBookings).where(eq(agencyBookings.id, ken.bookingId!));
    expect(kenBooking).toMatchObject({ workerName: "Ken Lo", agency: "Clipboard", status: "booked", shiftId: shift.id, createdBy: null });

    // Same file again: nothing doubles.
    await applyFeed(db, orgId, parseFeedCsv(csv({ ...base, id: "b1", worker: "w-jane", first: "Jane", last: "Doe" }, { ...base, id: "b2", worker: "w-ken", first: "Ken", last: "Lo" })), "f1.csv");
    expect(await filledCountOf(db, shift.id)).toBe(filled0 + 2);

    // Clipboard cancels Ken: the opening reopens.
    r = await applyFeed(db, orgId, parseFeedCsv(csv({ ...base, id: "b2", worker: "w-ken", first: "Ken", last: "Lo", status: "CANCELLED", by: "WORKER", upd: "2026-12-21T00:00:00Z" })), "f2.csv");
    expect(r.removed).toBe(1);
    expect(await filledCountOf(db, shift.id)).toBe(filled0 + 1);
    expect((await db.select().from(agencyBookings).where(eq(agencyBookings.id, ken.bookingId!)))[0]).toMatchObject({ status: "cancelled", cancelReason: "Clipboard: cancelled by the worker" });
    expect((await unfilledShifts(db, sched, mgr.id, 60)).some((s) => s.id === shift.id)).toBe(true);

    // A scheduler removes Jane by hand: later files don't put her back.
    await cancelAgencyBooking(db, sched, ctxFor(sched), manual);
    await applyFeed(db, orgId, parseFeedCsv(csv({ ...base, id: "b1", worker: "w-jane", first: "Jane", last: "Doe", upd: "2026-12-22T00:00:00Z" })), "f3.csv");
    expect(await filledCountOf(db, shift.id)).toBe(filled0);
    expect((await db.select().from(agencyFeedShifts).where(eq(agencyFeedShifts.externalId, "b1")))[0].placement).toBe("removed");
  });

  it("the filled count is right in a query of the shifts table alone (not always 0)", async () => {
    const { sched, shift } = await futureShift(6);
    await bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, workerName: "Sam Fill" });
    const [row] = await db.select({ filled: filledSql() }).from(shifts).where(eq(shifts.id, shift.id));
    expect(row.filled).toBe(await filledCountOf(db, shift.id));
    expect(row.filled).toBeGreaterThan(0);
  });

  it("an agency booking for a shift already at budget is flagged as over budget on that shift", async () => {
    const { sched, shift, role } = await futureShift(7);
    const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
    // Fill every opening first (as if our own staff / other agency already cover the budget).
    while ((await filledCountOf(db, shift.id)) < shift.requiredCount) await bookAgency(db, sched, ctxFor(sched), { shiftId: shift.id, workerName: `Filler ${await filledCountOf(db, shift.id)}` });
    const r = await applyFeed(db, orgId, parseFeedCsv(csv({ id: "over1", start: iso(shift.startsAt), end: iso(shift.endsAt), role, worker: "w-over", first: "Olive", last: "Over", status: "BOOKED" })), "over.csv");
    expect(r.waiting).toBe(1);
    const items = await overbookedAgency(db, sched);
    const mine = items.find((i) => i.workerName === "Olive Over");
    expect(mine).toMatchObject({ shiftId: shift.id, required: shift.requiredCount, filled: shift.requiredCount, workDate: shift.workDate });
    // A spot frees up: the retry puts her on the schedule and the alert clears.
    const [one] = await db.select().from(agencyBookings).where(and(eq(agencyBookings.shiftId, shift.id), eq(agencyBookings.status, "booked")));
    await cancelAgencyBooking(db, sched, ctxFor(sched), one.id);
    expect((await retryWaiting(db, orgId)).placed).toBeGreaterThanOrEqual(1);
    expect((await overbookedAgency(db, sched)).some((i) => i.workerName === "Olive Over")).toBe(false);
  });

  it("waits when there's no schedule yet and places the booking once there is", async () => {
    const mgr = await facilityByCode(db, "MGR");
    const week = addDaysStr(weekStartOf(new Date().toISOString().slice(0, 10), 0), 7 * 9);
    const probe = await futureShift(8); // learn the times of a real shift template
    const day = Math.round((Date.parse(`${week}T12:00:00Z`) - Date.parse(`${probe.shift.workDate}T12:00:00Z`)) / 86_400_000);
    const start = new Date(probe.shift.startsAt.getTime() + day * 86_400_000);
    const end = new Date(probe.shift.endsAt.getTime() + day * 86_400_000);
    const row = { id: "later", start: start.toISOString(), end: end.toISOString(), role: probe.role, first: "Lee", last: "Park", status: "BOOKED" };
    let r = await applyFeed(db, orgId, parseFeedCsv(csv(row)), "w1.csv");
    expect(r.waiting).toBe(1);
    const st = await feedStatus(db, orgId);
    expect(st.waiting.map((w) => w.placement)).toContain("no_schedule");

    // Retried without a new file once the schedule exists.
    expect((await retryWaiting(db, orgId)).message).toMatch(/no schedule created yet for that day: 1 \(Maple Grove/);
    await ensureWeek(db, probe.sched, ctxFor(probe.sched), mgr.id, week);
    const rr = await retryWaiting(db, orgId);
    expect(rr.placed).toBe(1);
    r = await applyFeed(db, orgId, parseFeedCsv(csv(row)), "w2.csv");
    expect(r.placed).toBe(1);
    expect(r.waiting).toBe(0);
  });

  it("worked shifts and overtime charges go to the reports; the feed replaces the Hex email row of the same worked shift, and keeps Hex rows the feed doesn't have yet", async () => {
    const mgr = await facilityByCode(db, "MGR");
    const ctx = { organizationId: orgId, actorUserId: null };
    // Hex email first (no shift ids) for Dec 12.
    await saveAgencyRows(db, orgId, ctx, { rows: [{ workplace: mgr.name, workDate: "2026-12-12", clockIn: "2026-12-12 07:00", clockOut: "2026-12-12 15:00", lunchOut: null, lunchIn: null, hours: 8, rate: 27, charge: 216, workerKey: "w1", workerName: null, role: "CNA" }], problems: [] }, "mailbox:x");
    expect((await agencyShiftsFor(db, orgId, [mgr.id], "2026-12-12", "2026-12-12")).length).toBe(1);

    // Feed: the same day (evening shift 7p-7a New York = 00:00Z next day), plus a weekly overtime charge.
    const text = csv(
      { id: "w9", start: "2026-12-12T12:00:00Z", end: "2026-12-12T20:00:00Z", role: "CNA", first: "Bo", last: "Kim", status: "WORKED", cin: "2026-12-12T12:05:00Z", cout: "2026-12-12T20:00:00Z", brk: "0", paid: "7.92", rate: "27.81", charge: "220.25" },
      { id: "w10", start: "2026-12-13T00:00:00Z", end: "2026-12-13T12:00:00Z", role: "CNA", first: "Al", last: "Ng", status: "WORKED", cin: "2026-12-13T00:00:00Z", cout: "2026-12-13T12:00:00Z", brk: "30", paid: "11.5", rate: "27.81", charge: "319.82" },
      { type: "WEEKLY_OVERTIME", id: "ot1", start: "2026-12-06T05:00:00Z", end: "2026-12-13T04:59:59Z", worker: "w-al", charge: "95.39" },
    );
    const r = await applyFeed(db, orgId, parseFeedCsv(text), "f.csv");
    expect(r).toMatchObject({ worked: 2, overtime: 1 });
    const worked = await agencyShiftsFor(db, orgId, [mgr.id], "2026-12-12", "2026-12-13");
    // The Hex row for Bo Kim's shift (same worker, overlapping times) is replaced; the night shift is dated by its local start (Dec 12, 7 PM in New York).
    expect(worked.map((w) => [w.workDate, w.hours, w.charge, w.workerName]).sort()).toEqual([
      ["2026-12-12", 11.5, 319.82, "Al Ng"],
      ["2026-12-12", 7.92, 220.25, "Bo Kim"],
    ]);
    expect(localDate(new Date("2026-12-13T00:00:00Z"), mgr.timezone)).toBe("2026-12-12");
    // Overtime: dollars only, for the cost reports.
    const withCharges = await agencyShiftsFor(db, orgId, [mgr.id], "2026-12-06", "2026-12-13", { charges: true });
    expect(withCharges.find((w) => w.hours === 0)).toMatchObject({ workDate: "2026-12-06", charge: 95.39 });

    // A later Hex email for Dec 12 doesn't overwrite the feed's rows; a correction in the feed updates in place.
    // Its night worker isn't in the feed as worked yet (file made mid-shift): that Hex row stays.
    await saveAgencyRows(
      db,
      orgId,
      ctx,
      {
        rows: [
          { workplace: mgr.name, workDate: "2026-12-12", clockIn: "2026-12-12 07:00", clockOut: "2026-12-12 15:00", lunchOut: null, lunchIn: null, hours: 8, rate: 27, charge: 216, workerKey: "w1", workerName: null, role: "CNA" },
          { workplace: mgr.name, workDate: "2026-12-12", clockIn: "2026-12-12 18:00", clockOut: "2026-12-13 06:00", lunchOut: null, lunchIn: null, hours: 12, rate: 27, charge: 324, workerKey: "hex-night", workerName: null, role: "CNA" },
        ],
        problems: [],
      },
      "mailbox:y",
    );
    await applyFeed(db, orgId, parseFeedCsv(csv({ id: "w9", start: "2026-12-12T12:00:00Z", end: "2026-12-12T20:00:00Z", role: "CNA", first: "Bo", last: "Kim", status: "WORKED", cin: "2026-12-12T12:00:00Z", cout: "2026-12-12T20:00:00Z", paid: "8", rate: "27.81", charge: "222.48", upd: "2026-12-23T00:00:00Z" })), "g.csv");
    const after = await db.select().from(agencyShifts).where(and(eq(agencyShifts.facilityId, mgr.id), eq(agencyShifts.workDate, "2026-12-12")));
    expect(after.map((a) => Number(a.hours)).sort((a, b) => a - b)).toEqual([8, 11.5, 12]);
  });

  it("SFTP pickup: newest file only, skips a file already read, stops if the server's identity changes", async () => {
    Object.assign(process.env, { CLIPBOARD_SFTP_HOST: "sftp.test", CLIPBOARD_SFTP_USER: "u", CLIPBOARD_SFTP_PRIVATE_KEY_B64: Buffer.from("key").toString("base64") });
    const file = csv({ id: "s1", start: "2026-11-01T12:00:00Z", end: "2026-11-01T20:00:00Z", role: "CNA", first: "Sy", last: "Ro", status: "WORKED", paid: "8", charge: "200" });
    let hostKey = Buffer.from("host-key-1");
    const gets: string[] = [];
    const client = (): SftpLike => ({
      connect: async (o) => {
        if (!(o.hostVerifier as (k: Buffer) => boolean)(hostKey)) throw new Error("Host denied (verification failed)");
      },
      list: async () => [
        { name: "clipboard_goldwater_2026-12-21_06-00.csv", type: "-", size: file.length, modifyTime: 1 },
        { name: "clipboard_goldwater_2026-12-21_12-00.csv", type: "-", size: file.length, modifyTime: 2 },
      ],
      get: async (p) => {
        gets.push(p);
        return Buffer.from(file);
      },
      end: async () => undefined,
    });
    try {
      let r = await pullFeed(db, orgId, { client: client() });
      expect(r.ok).toBe(true);
      expect(gets).toEqual(["/clipboard_goldwater_2026-12-21_12-00.csv"]);
      r = await pullFeed(db, orgId, { client: client() });
      expect("skipped" in r && r.skipped).toBe(true);
      expect(gets).toHaveLength(1);
      hostKey = Buffer.from("someone-else");
      r = await pullFeed(db, orgId, { client: client(), force: true });
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/identity changed/);
      expect((await feedStatus(db, orgId)).last?.status).toBe("failed");
    } finally {
      for (const k of ["CLIPBOARD_SFTP_HOST", "CLIPBOARD_SFTP_USER", "CLIPBOARD_SFTP_PRIVATE_KEY_B64"]) delete process.env[k];
    }
  });
});
