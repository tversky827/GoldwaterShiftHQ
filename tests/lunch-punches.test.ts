import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { timekeepingRecords } from "@/db/schema";
import { chainSegments } from "@/lib/punch-chains";
import { pairTransactions } from "@/server/integrations/aod/soap";
import { actorFor, demoDb, facilityByCode } from "./helpers";

const at = (s: string) => new Date(s);

describe("lunch clock-outs", () => {
  it("joins a shift split by lunch, but keeps a real double as two shifts", () => {
    const segs = [
      { p: "a", in: at("2026-11-24T00:00:00Z"), out: at("2026-11-24T07:00:00Z") },
      { p: "a", in: at("2026-11-24T07:30:00Z"), out: at("2026-11-24T12:00:00Z") }, // after lunch
      { p: "b", in: at("2026-11-24T12:00:00Z"), out: at("2026-11-25T00:00:00Z") }, // 12 h
      { p: "b", in: at("2026-11-25T00:05:00Z"), out: at("2026-11-25T04:00:00Z") }, // double: 16 h in all
      { p: "c", in: at("2026-11-24T12:00:00Z"), out: at("2026-11-24T15:00:00Z") },
      { p: "c", in: at("2026-11-24T18:00:00Z"), out: at("2026-11-24T20:00:00Z") }, // 3 h gap: not lunch
    ];
    const chains = chainSegments(segs, (s) => ({ person: s.p, in: s.in, out: s.out }));
    expect(chains.map((c) => `${c[0].p}${c.length}`).sort()).toEqual(["a2", "b1", "b1", "c1", "c1"]);
  });

  it("dates a night shift's after-midnight half by the evening it started", () => {
    const rows = [
      { EmpID: "1043", Filekey: "5002", TimeStamp: "2026-11-24 18:00:00:000", TransType: "0", WGDescr: "Maple Grove-Nursing-CNA-x" },
      { EmpID: "1043", Filekey: "5002", TimeStamp: "2026-11-25 01:00:00:000", TransType: "0", WGDescr: "Maple Grove-Nursing-CNA-x" },
      { EmpID: "1043", Filekey: "5002", TimeStamp: "2026-11-25 01:30:00:000", TransType: "0", WGDescr: "Maple Grove-Nursing-CNA-x" },
      { EmpID: "1043", Filekey: "5002", TimeStamp: "2026-11-25 06:00:00:000", TransType: "0", WGDescr: "Maple Grove-Nursing-CNA-x" },
    ];
    const segs = pairTransactions(rows as never, "America/Chicago");
    expect(segs.map((s) => [s.workDate, s.hours])).toEqual([
      ["2026-11-24", 7],
      ["2026-11-24", 4.5],
    ]);
  });
});

describe("daily labor with lunch clock-outs", () => {
  let db: Db;
  let orgId: string;
  beforeAll(async () => {
    ({ db, orgId } = await demoDb());
  });

  it("lists the person once, with the whole shift, on the day it started", async () => {
    const { dailyLaborReport } = await import("@/server/report-daily");
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const rec = (id: string, date: string, inAt: string, outAt: string, hours: number) => ({ organizationId: orgId, source: "aod" as const, externalId: id, externalEmployeeKey: "L1", facilityId: mgr.id, workDate: date, externalJob: "CNA", punchIn: at(inAt), punchOut: at(outAt), hours: String(hours) });
    // 6 p.m. - 1 a.m., lunch, 1:30 - 6:30 a.m. (New York). The second half was stored on the next day, as older imports did.
    await db.insert(timekeepingRecords).values([rec("l1", "2025-03-11", "2025-03-11T22:00:00Z", "2025-03-12T05:00:00Z", 7), rec("l2", "2025-03-12", "2025-03-12T05:30:00Z", "2025-03-12T10:30:00Z", 5)]);
    const day = await dailyLaborReport(db, corp, { date: "2025-03-11", facilityIds: [mgr.id] });
    const people = day.sections.flatMap((s) => s.rows.flatMap((r) => r.people)).filter((p) => p.name.includes("L1"));
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ in: "6:00p", out: "6:30a", hours: 12 });
    const next = await dailyLaborReport(db, corp, { date: "2025-03-12", facilityIds: [mgr.id] });
    expect(next.sections.flatMap((s) => s.rows.flatMap((r) => r.people)).filter((p) => p.name.includes("L1"))).toHaveLength(0);
  });
});
