import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";
import { agencyShifts, positions } from "@/db/schema";
import { fetchAgencyFromMailbox, importAgencyFile, isAgencyCsv, parseAgencyCsv } from "@/server/agency";
import { laborReport } from "@/server/reports";
import { attendanceReport } from "@/server/report-attendance";
import { dailyLaborReport } from "@/server/report-daily";
import { positionDaysReport } from "@/server/report-position-days";
import { trendsReport } from "@/server/report-trends";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

// Synthetic rows in the layout of Clipboard's "Daily Verified Shifts" file (Hex). No real workers.
const HEAD = "WORKPLACE_NAME,SHIFT_STARTS_AT_LOCAL_TIME,CLOCK_IN_AT_LOCAL_TIME,LUNCH_IN_AT_LOCAL_TIME,LUNCH_OUT_AT_LOCAL_TIME,CLOCK_OUT_AT_LOCAL_TIME,SHIFT_LENGTH,CHARGE,NET_CHARGE,WORKER_ID,WORKER_NAME,WORKER_REQUIREMENT";
const D = "2025-06-10";
const row = (w: string, inT: string, outT: string, h: number, rate: number, id: string, role: string, date = D) =>
  `${w},${date} 00:00:00,${date} ${inT}:00,${date} 12:00:00,${date} 12:30:00,${date} ${outT}:00,${h},${rate},${(h * rate).toFixed(2)},${id},****MASKED****,${role}`;
const CSV = [
  HEAD,
  row("Goldwater Care Maple Grove Health & Rehabilitation", "06:00", "14:30", 8, 40, "aaaaaaaaaaaaaaaaaaaaaaa1", "CNA"),
  row("Goldwater Care Maple Grove Health & Rehabilitation", "06:00", "18:30", 12, 60, "aaaaaaaaaaaaaaaaaaaaaaa2", "LVN"),
  row("Goldwater Care Nowhere Manor", "06:00", "14:30", 8, 40, "aaaaaaaaaaaaaaaaaaaaaaa3", "CNA"),
  "Goldwater Care Maple Grove Health & Rehabilitation,,,,,,,,,,,",
].join("\n");

describe("agency file parsing", () => {
  it("recognises the file, masks names, maps the break, and skips bad lines", () => {
    expect(isAgencyCsv(CSV)).toBe(true);
    expect(isAgencyCsv("a,b,c\n1,2,3")).toBe(false);
    const p = parseAgencyCsv(CSV);
    expect(p.rows).toHaveLength(3);
    expect(p.problems).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ workDate: D, clockIn: `${D} 06:00`, clockOut: `${D} 14:30`, lunchOut: `${D} 12:00`, lunchIn: `${D} 12:30`, hours: 8, rate: 40, charge: 320, workerName: null, role: "CNA" });
    expect(() => parseAgencyCsv("x,y\n1,2")).toThrow(/Verified Shifts/);
  });
});

describe("Clipboard's portal export", () => {
  const EXPORT = [
    '"Facility Name","Work Date","Clock In","Lunch In","Lunch Out","Clock Out","Hours","Charge per Hour","Total Charge","Professional ID","Professional Name","Professional Type","Facility Start Date","Pay Type"',
    '"Goldwater Care Maple Grove Health & Rehabilitation","2025-06-10","18:00","","","00:00",6,40,240,"bbbbbbbbbbbbbbbbbbbbbbb1","Pat Example","LPN","2025-01-01","Contract"',
    '"Goldwater Care Maple Grove Health & Rehabilitation","2025-06-11","00:00","00:30","01:00","06:30",6,40,240,"bbbbbbbbbbbbbbbbbbbbbbb1","Pat Example","LPN","2025-01-01","Contract"',
    '"Goldwater Care Maple Grove Health & Rehabilitation","2025-06-11","06:00","","","14:30",8.5,27,229.5,"bbbbbbbbbbbbbbbbbbbbbbb2","Sam Example","CNA","2025-01-01","Contract"',
  ].join("\n");
  it("is recognised and joins overnight halves split at midnight into one shift", () => {
    expect(isAgencyCsv(EXPORT)).toBe(true);
    const p = parseAgencyCsv(EXPORT);
    expect(p.problems).toEqual([]);
    expect(p.rows).toHaveLength(2);
    expect(p.rows[0]).toMatchObject({ workDate: "2025-06-10", clockIn: "2025-06-10 18:00", clockOut: "2025-06-11 06:30", lunchOut: "2025-06-11 00:30", lunchIn: "2025-06-11 01:00", hours: 12, charge: 480, workerName: "Pat Example", role: "LPN" });
    expect(p.rows[1]).toMatchObject({ workDate: "2025-06-11", clockIn: "2025-06-11 06:00", clockOut: "2025-06-11 14:30", hours: 8.5 });
  });
});

describe("agency shifts in reports", () => {
  let db: Db;
  let orgId: string;
  beforeAll(async () => {
    ({ db, orgId } = await demoDb());
  });

  it("saves to the matching building, replaces a day on re-import, and only corporate may upload", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const r = await importAgencyFile(db, corp, ctxFor(corp), CSV, "file.csv");
    expect(r.saved).toBe(2);
    expect(r.unknown).toEqual(["Goldwater Care Nowhere Manor"]);
    const saved = await db.select().from(agencyShifts).where(eq(agencyShifts.facilityId, mgr.id));
    expect(saved).toHaveLength(2);
    const lpn = (await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, "LPN"))))[0];
    const lvn = saved.find((s) => s.role === "LVN")!;
    if (lpn) expect(lvn.positionId).toBe(lpn.id);
    expect(lvn.workerKey).not.toContain("aaaa"); // only a hash of the agency's worker id is stored
    // 06:00 New York (EDT) = 10:00 UTC
    expect(lvn.clockIn?.toISOString()).toBe(`${D}T10:00:00.000Z`);
    expect(lvn.breakMinutes).toBe(30);

    await importAgencyFile(db, corp, ctxFor(corp), [HEAD, row("Maple Grove Health & Rehabilitation", "06:00", "14:30", 8, 40, "aaaaaaaaaaaaaaaaaaaaaaa1", "CNA")].join("\n"));
    expect(await db.select().from(agencyShifts).where(eq(agencyShifts.facilityId, mgr.id))).toHaveLength(1);

    const sched = await actorFor(db, "scheduler@demo.test");
    await expect(importAgencyFile(db, sched, ctxFor(sched), CSV)).rejects.toThrow(/corporate administrators/);
    // put both rows back for the report checks below
    await importAgencyFile(db, corp, ctxFor(corp), CSV);
  });

  it("counts agency hours in Hours & PPD, Daily labor, Hours by day, Trends and Labor cost", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const lr = await laborReport(db, corp, { preset: "custom", from: D, to: D, facilityId: mgr.id });
    const fr = lr.facilities[0];
    expect(fr.agencyHours).toBe(20);
    expect(fr.clockedHours).toBeGreaterThanOrEqual(20);
    expect(lr.totals.agencyHours).toBe(20);

    const daily = await dailyLaborReport(db, corp, { date: D, facilityIds: [mgr.id] });
    const people = daily.sections.flatMap((s) => s.rows.flatMap((r) => r.people)).filter((p) => p.agency);
    expect(people.map((p) => p.role).sort()).toEqual(["CNA", "LVN"]);

    const cna = (await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, "CNA"))))[0];
    const pd = await positionDaysReport(db, corp, { jobId: cna.id, from: D, to: D, facilityIds: [mgr.id] });
    const cell = pd.rows.find((x) => x.facilityId === mgr.id)!.cells[0];
    expect(cell.people.filter((p) => p.job === "Agency CNA")).toHaveLength(1);
    expect(cell.hours).toBeGreaterThanOrEqual(8);

    const tr = await trendsReport(db, corp, { from: D, to: D, grain: "daily", facilityIds: [mgr.id] });
    const ag = tr.facilities[0].jobs.find((j) => j.job === "Agency")!;
    expect(ag.points.reduce((a, p) => a + p.hours, 0)).toBe(20);
    expect(ag.points.reduce((a, p) => a + (p.dollars ?? 0), 0)).toBe(1040);
    // The building's bars carry the agency part separately (drawn in its own colour).
    expect(tr.facilities[0].points.reduce((a, p) => a + p.agencyHours, 0)).toBe(20);
    expect(tr.facilities[0].points.reduce((a, p) => a + (p.agencyDollars ?? 0), 0)).toBe(1040);
    expect(tr.company.reduce((a, p) => a + p.agencyHours, 0)).toBe(20);

    const at = await attendanceReport(db, corp, { preset: "custom", from: D, to: D, facilityId: mgr.id });
    expect(at.laborCost?.totals).toMatchObject({ agencyHours: 20, agency: 1040 });
  });

  it("reads the file from the Shift HQ mailbox (allowed senders only)", async () => {
    vi.stubEnv("CENSUS_GRAPH_TENANT_ID", "t");
    vi.stubEnv("CENSUS_GRAPH_CLIENT_ID", "c");
    vi.stubEnv("CENSUS_GRAPH_CLIENT_SECRET", "s");
    vi.stubEnv("CENSUS_MAILBOX", "owner@example.com");
    const later = CSV.replaceAll(D, "2025-06-11");
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) return json({ access_token: "tok" });
      if (u.includes("/mailFolders?")) return json({ value: [{ id: "F1" }] });
      if (u.includes("/mailFolders/F1/messages")) {
        return json({
          value: [
            { id: "m1", subject: "Daily Verified Shifts has finished running", receivedDateTime: "2025-06-12T12:00:00Z", from: { emailAddress: { address: "notify@mail.hex.tech" } } },
            { id: "m2", subject: "Daily Verified Shifts", receivedDateTime: "2025-06-12T12:05:00Z", from: { emailAddress: { address: "someone@else.com" } } },
          ],
        });
      }
      if (u.includes("/messages/m1/attachments")) return json({ value: [{ name: "SQL 1.csv", size: later.length, contentBytes: Buffer.from(later).toString("base64") }] });
      if (u.includes("/messages/m2/attachments")) throw new Error("should not read other senders");
      return json({}, 404);
    }) as typeof fetch;
    try {
      const r = await fetchAgencyFromMailbox(db, orgId, { fetchImpl, now: new Date("2025-06-12T13:00:00Z") });
      expect(r).toMatchObject({ ok: true, dates: ["2025-06-11"] });
      expect(await db.select().from(agencyShifts).where(eq(agencyShifts.workDate, "2025-06-11"))).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("also finds a redirected copy that landed in Junk Email", async () => {
    vi.stubEnv("CENSUS_GRAPH_TENANT_ID", "t");
    vi.stubEnv("CENSUS_GRAPH_CLIENT_ID", "c");
    vi.stubEnv("CENSUS_GRAPH_CLIENT_SECRET", "s");
    vi.stubEnv("CENSUS_MAILBOX", "owner@example.com");
    const later = CSV.replaceAll(D, "2025-06-14");
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) return json({ access_token: "tok" });
      if (u.includes("/mailFolders?")) return json({ value: [{ id: "F1" }] });
      if (u.includes("/mailFolders/F1/messages")) return json({ value: [] });
      if (u.includes("/mailFolders/junkemail/messages")) return json({ value: [{ id: "j1", subject: "Daily Verified Shifts", receivedDateTime: "2025-06-15T15:00:00Z", from: { emailAddress: { address: "notify@mail.hex.tech" } } }] });
      if (u.includes("/messages/j1/attachments")) return json({ value: [{ name: "SQL 1.csv", size: later.length, contentBytes: Buffer.from(later).toString("base64") }] });
      return json({}, 404);
    }) as typeof fetch;
    try {
      const r = await fetchAgencyFromMailbox(db, orgId, { fetchImpl, now: new Date("2025-06-15T16:00:00Z") });
      expect(r).toMatchObject({ ok: true, dates: ["2025-06-14"] });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
