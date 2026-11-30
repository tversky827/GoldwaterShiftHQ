import fs from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { facilities, positions, staffingBudgetRequirements, staffingBudgetTemplates } from "@/db/schema";
import { importStaffing, parseCsv, rowsFromTable } from "@/server/scheduling/staffing-import";
import { actorFor, ctxFor, demoDb } from "./helpers";

// Checks Goldwater's staffing file (docs/staffing/goldwater-staffing.csv) imports cleanly
// and matches the owner's table (people per day, after the agreed fraction handling).
const EXPECTED_PER_DAY: Record<string, { CNA: number; Nurse: number }> = {
  Bloomington: { CNA: 13, Nurse: 6 }, Clinton: { CNA: 20, Nurse: 8 }, Danville: { CNA: 14, Nurse: 5 }, "Gibson City": { CNA: 14, Nurse: 5 },
  Marseilles: { CNA: 9, Nurse: 4 }, "Peoria Heights": { CNA: 10, Nurse: 4 }, Pontiac: { CNA: 15, Nurse: 6 }, Princeton: { CNA: 17, Nurse: 5 },
  Roseville: { CNA: 7, Nurse: 4 }, "Spring Valley": { CNA: 18, Nurse: 6 }, Toluca: { CNA: 15, Nurse: 5 },
};

describe("Goldwater staffing file", () => {
  it("parses without errors and imports the agreed people per day for all 11 facilities", async () => {
    const { db, orgId } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    for (const [i, name] of Object.keys(EXPECTED_PER_DAY).entries()) await db.insert(facilities).values({ organizationId: orgId, name, code: `G${i}`, timezone: "America/Chicago" });
    const { rows, errors } = rowsFromTable(parseCsv(fs.readFileSync("docs/staffing/goldwater-staffing.csv", "utf8")));
    expect(errors).toEqual([]);
    const r = await importStaffing(db, corp, ctxFor(corp), rows);
    expect(r.counts.facilities).toBe(11);
    const pos = await db.select().from(positions).where(eq(positions.organizationId, orgId));
    const code = new Map(pos.map((p) => [p.id, p.name === "Nurse" ? "Nurse" : p.code]));
    for (const [name, want] of Object.entries(EXPECTED_PER_DAY)) {
      const [f] = await db.select().from(facilities).where(eq(facilities.name, name));
      const [tpl] = await db.select().from(staffingBudgetTemplates).where(eq(staffingBudgetTemplates.facilityId, f.id));
      const reqs = (await db.select().from(staffingBudgetRequirements).where(eq(staffingBudgetRequirements.templateId, tpl.id))).filter((x) => x.dayOfWeek === 3);
      const sum = (c: string) => reqs.filter((x) => code.get(x.positionId) === c).reduce((n, x) => n + x.requiredCount, 0);
      expect({ name, CNA: sum("CNA"), Nurse: sum("Nurse") }).toEqual({ name, ...want });
    }
  });
});
