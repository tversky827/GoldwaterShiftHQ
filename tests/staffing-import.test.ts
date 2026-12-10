import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { positions, shiftTemplates, staffingBudgetRequirements, staffingBudgetTemplates } from "@/db/schema";
import { importStaffing, parseCsv, parseDays, parseTime, rowsFromTable, STANDARD_BUDGET_NAME } from "@/server/scheduling/staffing-import";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

describe("staffing file parsing", () => {
  it("reads times, days and quoted CSV", () => {
    expect(["6a", "6:00 AM", "18:00", "5:30a", "1:30 pm", "12am", "noon"].map(parseTime)).toEqual(["06:00", "06:00", "18:00", "05:30", "13:30", "00:00", "12:00"]);
    expect(parseTime("25:00")).toBeNull();
    expect(parseDays("")).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(parseDays("Mon-Fri")).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays("Sat, Sun")).toEqual([0, 6]);
    expect(parseDays("Fri-Mon")).toEqual([0, 1, 5, 6]);
    expect(parseCsv('a,b\n"x, y",2\r\n')).toEqual([["a", "b"], ["x, y", "2"]]);
  });

  it("reports every bad row with its row number, and refuses fractions", () => {
    const { rows, errors } = rowsFromTable([
      ["Facility", "Job type", "Shift", "Start", "End", "People"],
      ["Maple", "CNA", "AM", "6a", "6p", "8"],
      ["Maple", "Nurse", "AM", "6a", "6p", "2.25"],
      ["Maple", "", "AM", "x", "6p", "1"],
    ]);
    expect(rows).toHaveLength(1);
    expect(errors[0]).toMatch(/Row 3: .*whole number/);
    expect(errors[1]).toMatch(/Row 4: no job type; start time "x"/);
    expect(rowsFromTable([["Facility", "Shift"]]).errors[0]).toMatch(/Missing column/);
  });
});

describe("staffing import", () => {
  let db: Db;
  let orgId: string;
  beforeAll(async () => {
    ({ db, orgId } = await demoDb());
  });

  it("creates shift times, a Nurse job type filled by RN/LPN, and the Standard staffing budget; re-importing only updates numbers", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const table = [
      ["Facility", "Job type", "Shift", "Start", "End", "People", "Days", "Filled by"],
      ["MGR", "CNA", "AM 12", "6:00 AM", "6:00 PM", "8", "All", ""],
      ["MGR", "CNA", "6-10", "6p", "10p", "1", "All", ""],
      ["MGR", "Nurse", "AM 12", "6a", "6p", "3", "All", "RN, LPN"],
      ["MGR", "Nurse", "Short AM", "6a", "9a", "1", "Mon-Fri", "RN, LPN"],
    ];
    const first = await importStaffing(db, corp, ctxFor(corp), rowsFromTable(table).rows);
    expect(first.counts).toMatchObject({ facilities: 1, shiftsCreated: 3, jobTypesCreated: 1 });
    const [nurse] = await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.name, "Nurse")));
    const [rn] = await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, "RN")));
    expect(rn.alsoFills).toContain(nurse.id);
    const [tpl] = await db.select().from(staffingBudgetTemplates).where(and(eq(staffingBudgetTemplates.facilityId, mgr.id), eq(staffingBudgetTemplates.name, STANDARD_BUDGET_NAME)));
    const reqs = await db.select().from(staffingBudgetRequirements).where(eq(staffingBudgetRequirements.templateId, tpl.id));
    expect(reqs.filter((r) => r.positionId === nurse.id).reduce((n, r) => n + r.requiredCount, 0)).toBe(3 * 7 + 5);
    const st = await db.select().from(shiftTemplates).where(eq(shiftTemplates.facilityId, mgr.id));
    const short = st.find((s) => s.startTime.startsWith("06:00") && s.endTime.startsWith("09:00"))!;
    expect(short.unpaidBreakMinutes).toBe(0);

    // Second import: Nurse AM goes to 2, short shift removed -> set to 0; no new shifts or job types.
    const again = await importStaffing(db, corp, ctxFor(corp), rowsFromTable(table.slice(0, 3).concat([["MGR", "Nurse", "AM 12", "6a", "6p", "2", "All", "RN, LPN"]])).rows);
    expect(again.counts).toMatchObject({ shiftsCreated: 0, jobTypesCreated: 0 });
    const after = await db.select().from(staffingBudgetRequirements).where(eq(staffingBudgetRequirements.templateId, tpl.id));
    expect(after.filter((r) => r.positionId === nurse.id).reduce((n, r) => n + r.requiredCount, 0)).toBe(2 * 7);
  });

  it("keeps a nurse \"NOC 4\" apart from a CNA \"6-10\" at the same times, so each counts in its own column", async () => {
    const { bucketForTemplate } = await import("@/server/report-daily");
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const h = ["Facility", "Job type", "Shift", "Start", "End", "People", "Days", "Filled by"];
    await importStaffing(db, corp, ctxFor(corp), rowsFromTable([h, ["MGR", "CNA", "6-10", "6p", "10p", "1", "All", ""], ["MGR", "Nurse", "NOC 4", "6p", "10p", "1", "All", "RN, LPN"]]).rows);
    const st = (await db.select().from(shiftTemplates).where(eq(shiftTemplates.facilityId, mgr.id))).filter((s) => s.startTime.startsWith("18:00") && s.endTime.startsWith("22:00"));
    expect(st.map((s) => bucketForTemplate({ ...s, startTime: s.startTime.slice(0, 5), endTime: s.endTime.slice(0, 5) })).sort()).toEqual([2, 3]);
    // Importing again creates nothing new.
    const again = await importStaffing(db, corp, ctxFor(corp), rowsFromTable([h, ["MGR", "CNA", "6-10", "6p", "10p", "1", "All", ""], ["MGR", "Nurse", "NOC 4", "6p", "10p", "1", "All", "RN, LPN"]]).rows);
    expect(again.counts.shiftsCreated).toBe(0);
  });

  it("rejects unknown facilities, duplicate rows and non-administrators", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const sched = await actorFor(db, "scheduler@demo.test");
    const row = (fac: string, people = "1") => [fac, "CNA", "AM", "6a", "6p", people];
    const h = ["Facility", "Job type", "Shift", "Start", "End", "People"];
    await expect(importStaffing(db, corp, ctxFor(corp), rowsFromTable([h, row("Nowhere")]).rows)).rejects.toThrow(/don't exist yet: Nowhere/);
    await expect(importStaffing(db, corp, ctxFor(corp), rowsFromTable([h, row("MGR"), row("MGR", "2")]).rows)).rejects.toThrow(/appears twice/);
    await expect(importStaffing(db, sched, ctxFor(sched), rowsFromTable([h, row("MGR")]).rows)).rejects.toThrow(/corporate administrators/);
  });
});

describe("schedule tabs", () => {
  it("shows one tab per job type that has staffing numbers, and nothing else", async () => {
    const { db, orgId } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    const { facilities } = await import("@/db/schema");
    const { scheduleTabs } = await import("@/server/scheduling/schedules");
    const [f] = await db.insert(facilities).values({ organizationId: orgId, name: "Tab Test", code: "TABT", timezone: "America/Chicago" }).returning();
    expect(await scheduleTabs(db, corp, f.id, "2026-12-06")).toEqual([]);
    const h = ["Facility", "Job type", "Shift", "Start", "End", "People", "Filled by"];
    await importStaffing(db, corp, ctxFor(corp), rowsFromTable([h, ["TABT", "CNA", "AM", "6a", "6p", "2", ""], ["TABT", "Nurse", "AM", "6a", "6p", "1", "RN, LPN"], ["TABT", "RN", "AM", "6a", "6p", "0", ""]]).rows);
    expect((await scheduleTabs(db, corp, f.id, "2026-12-06")).map((t) => t.name).sort()).toEqual(["Certified Nursing Assistant", "Nurse"]);
  });
});

describe("budget start date", () => {
  it("an import on Monday starts the budget on that week's Sunday, and fixes a budget started mid-week", async () => {
    const { db, orgId } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    const { facilities: fac } = await import("@/db/schema");
    const [f] = await db.insert(fac).values({ organizationId: orgId, name: "Start Test", code: "STRT", timezone: "America/Chicago" }).returning();
    const rows = rowsFromTable([["Facility", "Job type", "Shift", "Start", "End", "People"], ["STRT", "CNA", "AM", "6a", "6p", "2"]]).rows;
    await importStaffing(db, corp, ctxFor(corp), rows, { now: new Date("2026-11-30T18:00:00Z") }); // Monday
    const [tpl] = await db.select().from(staffingBudgetTemplates).where(eq(staffingBudgetTemplates.facilityId, f.id));
    expect(tpl.effectiveFrom).toBe("2026-11-29");
    await db.update(staffingBudgetTemplates).set({ effectiveFrom: "2026-12-01" }).where(eq(staffingBudgetTemplates.id, tpl.id));
    await importStaffing(db, corp, ctxFor(corp), rows, { now: new Date("2026-12-02T18:00:00Z") }); // Wednesday
    const [again] = await db.select().from(staffingBudgetTemplates).where(eq(staffingBudgetTemplates.id, tpl.id));
    expect(again.effectiveFrom).toBe("2026-11-29");
  });
});
