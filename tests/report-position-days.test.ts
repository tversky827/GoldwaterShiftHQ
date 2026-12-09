import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employees, positions, timekeepingRecords } from "@/db/schema";
import { addDaysStr, localDate, weekStartOf } from "@/lib/tz";
import type { Actor } from "@/server/rbac/access";
import { positionDaysReport } from "@/server/report-position-days";
import { exportPositionDays } from "@/server/report-exports";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
let corp: Actor;
let mgr: { id: string };
let other: { id: string };
let daId: string;
const W = addDaysStr(weekStartOf(localDate(new Date(), "America/New_York"), 0), 98); // a clean future Sunday

beforeAll(async () => {
  let orgId: string;
  ({ db, orgId } = await demoDb());
  corp = await actorFor(db, "corporate@demo.test");
  mgr = await facilityByCode(db, "MGR");
  [other] = (await db.query.facilities.findMany()).filter((f) => f.id !== mgr.id);
  const [da] = await db.insert(positions).values({ organizationId: orgId, code: "Dietary Aide", name: "Dietary Aide" }).returning();
  daId = da.id;
  const [e] = await db.select().from(employees).where(and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active")));
  const punch = (id: string, day: number, fac: string, job: string, hours: number) => ({ organizationId: orgId, externalId: `pd-${id}`, employeeId: e.id, facilityId: fac, workDate: addDaysStr(W, day), externalJob: job, hours: String(hours), approved: true, source: "demo" as const, punchIn: new Date(`${addDaysStr(W, day)}T12:00:00Z`), punchOut: new Date(`${addDaysStr(W, day)}T${12 + Math.min(hours, 11)}:00:00Z`) });
  // 12 h × 3 days as a cook elsewhere (36 h), then 8 h Dietary Aide at MGR: 4 h of it is overtime.
  await db.insert(timekeepingRecords).values([punch("1", 0, other.id, "Cook", 12), punch("2", 1, other.id, "Cook", 12), punch("3", 2, other.id, "Cook", 12), punch("4", 3, mgr.id, "Dietary Aide", 8), punch("5", 4, mgr.id, "Dietary Aide", 6)]);
});

describe("hours by day for one position", () => {
  it("totals each day per building and puts overtime on the day it happened", async () => {
    const r = await positionDaysReport(db, corp, { jobId: daId, from: W, to: addDaysStr(W, 6) });
    expect(r.days).toHaveLength(7);
    const row = r.rows.find((x) => x.facilityId === mgr.id)!;
    expect(row.cells.map((c) => c.hours)).toEqual([0, 0, 0, 8, 6, 0, 0]);
    expect(row.cells.map((c) => c.overtime)).toEqual([0, 0, 0, 4, 6, 0, 0]);
    expect(row.total).toEqual({ hours: 14, overtime: 10 });
    // The other building's Cook hours aren't Dietary Aide hours.
    expect(r.rows.find((x) => x.facilityId === other.id)!.total.hours).toBe(0);
    expect(row.cells[3].people[0]).toMatchObject({ hours: 8, overtime: 4 });
  });

  it("asks for a position when none is chosen", async () => {
    const r = await positionDaysReport(db, corp, { from: W, to: W });
    expect(r.job).toBeNull();
    expect(r.rows).toHaveLength(0);
  });

  it("exports to Excel: hours grid, overtime grid and who worked", async () => {
    const out = await exportPositionDays(db, corp, ctxFor(corp), { jobIds: [daId], from: W, to: addDaysStr(W, 6), facilityIds: [mgr.id] });
    expect(out.filename).toMatch(/^shifthq-hours-by-day-dietary-aide-MGR-.*\.xlsx$/);
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out.body as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Hours", "Overtime", "Who worked", "About"]);
    expect(wb.getWorksheet("Hours")!.getRow(2).values).toEqual([undefined, "Dietary Aide", expect.any(String), 0, 0, 0, 8, 6, 0, 0, 14]);
    expect((wb.getWorksheet("Overtime")!.getRow(2).values as unknown[]).slice(-1)[0]).toBe(10);
    expect(wb.getWorksheet("Who worked")!.rowCount).toBe(3);
    await expect(exportPositionDays(db, corp, ctxFor(corp), { from: W, to: W })).rejects.toThrow(/position/);
    // Two positions: separate rows, never added together.
    const [cook] = await db.select().from(positions).where(eq(positions.code, "Cook"));
    const cookId = cook?.id ?? (await db.insert(positions).values({ organizationId: corp.organizationId, code: "Cook", name: "Cook" }).returning())[0].id;
    const two = await exportPositionDays(db, corp, ctxFor(corp), { jobIds: [daId, cookId], from: W, to: addDaysStr(W, 6), facilityIds: [other.id] });
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(two.body as unknown as ArrayBuffer);
    const hrs = wb2.getWorksheet("Hours")!;
    expect([2, 3].map((n) => (hrs.getRow(n).values as unknown[]).slice(1, 3))).toEqual([["Dietary Aide", expect.any(String)], ["Cook", expect.any(String)]]);
    expect((hrs.getRow(2).values as unknown[]).slice(-1)[0]).toBe(0);
    expect((hrs.getRow(3).values as unknown[]).slice(-1)[0]).toBe(36);
  });
});
