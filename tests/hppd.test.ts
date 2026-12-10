import { describe, expect, it } from "vitest";
import { facilityCensus, timekeepingRecords } from "@/db/schema";
import { laborReport } from "@/server/reports";
import { actorFor, demoDb, facilityByCode } from "./helpers";

describe("hours per patient day", () => {
  it("divides clocked hours on census days by residents in house; nursing counts CNA/RN/LPN only", async () => {
    const { db, orgId } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const day = "2025-03-04"; // far from demo data
    await db.insert(facilityCensus).values({ organizationId: orgId, facilityId: mgr.id, censusDate: day, residents: 50, source: "manual" });
    const rec = (id: string, job: string, hours: number, date = day) => ({ organizationId: orgId, source: "aod" as const, externalId: id, facilityId: mgr.id, workDate: date, hours: String(hours), externalJob: job });
    await db.insert(timekeepingRecords).values([rec("h1", "CNA", 100), rec("h2", "RN", 40), rec("h3", "Cook", 60), rec("h4", "CNA", 99, "2025-03-05")]); // last one: no census that day
    const r = await laborReport(db, corp, { preset: "custom", from: day, to: "2025-03-05", facilityId: mgr.id });
    const f = r.facilities[0];
    expect(f.residentDays).toBe(50);
    expect(f.censusDays).toBe(1);
    expect(f.nursingHppd).toBe(2.8); // (100 + 40) / 50
    expect(f.totalHppd).toBe(4); // (100 + 40 + 60) / 50
    expect(r.totals.nursingHppd).toBe(2.8);
    // Each nursing job on its own (the cook isn't a column).
    const by = Object.fromEntries(r.hppdJobs.map((j) => [j.code, f.hppdByJob[j.id]]));
    expect(by).toEqual({ CNA: 2, RN: 0.8 });
    expect(Object.fromEntries(r.hppdJobs.map((j) => [j.code, r.totals.hppdByJob[j.id]]))).toEqual({ CNA: 2, RN: 0.8 });
  });

  it("shows no HPPD (not zero) without a census", async () => {
    const { db } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const r = await laborReport(db, corp, { preset: "custom", from: "2025-03-04", to: "2025-03-05", facilityId: mgr.id });
    expect(r.facilities[0].nursingHppd).toBeNull();
  });
});
