import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";
import { auditLogs, departments, facilities, facilityPositions, positions } from "@/db/schema";
import { parseAodWorkgroup } from "@/server/integrations/aod/soap";
import { importStructureFromAod, makeCode, planStructure } from "@/server/integrations/aod/structure";
import type { AodEmployee, AodSource } from "@/server/integrations/aod/types";
import { actorFor, ctxFor, demoDb } from "./helpers";

const emp_ = (wg: string, active = true): AodEmployee =>
  emp(wg, active);
const emp = (wg: string, active = true): AodEmployee => ({ aodId: wg, firstName: "x", lastName: "y", active, isMock: false, ...(() => { const p = parseAodWorkgroup(wg); return { homeFacility: p.facility, department: p.department, jobTitle: p.jobTitle }; })() });
const source = (emps: AodEmployee[]): AodSource => ({ label: "AOD (test)", isDemo: false, testConnection: async () => ({ ok: true, message: "" }), fetchEmployees: async () => emps, fetchAttendance: async () => [] });

describe("AOD work groups", () => {
  it("drops the supervisor and keeps hyphenated job titles", () => {
    expect(parseAodWorkgroup("Peoria Heights-Nursing-LPN-**No Supervisor Assigned**")).toEqual({ facility: "Peoria Heights", department: "Nursing", jobTitle: "LPN" });
    expect(parseAodWorkgroup("Danville-Nursing Support Services-RN/LPN In-service Director-Doe, Jo")).toEqual({ facility: "Danville", department: "Nursing Support Services", jobTitle: "RN/LPN In-service Director" });
    expect(parseAodWorkgroup("**Default**-**Default**-**Default**-**Default**")).toEqual({ facility: undefined, department: undefined, jobTitle: undefined });
  });

  it("plans facilities from active employees only, skipping ignored facilities", () => {
    const plan = planStructure([emp("Toluca-Nursing-RN-A, B"), emp("Toluca-Nursing-CNA-C, D"), emp("Toluca-Office-Receptionist-E, F", false), emp("Estates of Clinton-Office-Receptionist-G, H")], ["estates of clinton"]);
    expect(plan).toEqual({ facilities: [{ name: "Toluca", departments: [{ name: "Nursing", jobs: ["CNA", "RN"] }] }] });
  });

  it("makes short unique codes", () => {
    const taken = new Set<string>(["HD"]);
    expect(makeCode("CNA", taken)).toBe("CNA");
    expect(makeCode("Peoria Heights", taken)).toBe("PH");
    expect(makeCode("Bloomington", taken)).toBe("BLO");
    expect(makeCode("Housekeeping Director", taken)).toBe("HD2");
  });
});

describe("Import facilities from AOD", () => {
  let db: Db;
  beforeAll(async () => {
    ({ db } = await demoDb());
  });

  it("creates facilities, departments and job types once; running again adds nothing; never stores supervisor names", async () => {
    vi.stubEnv("AOD_IGNORE_FACILITIES", "Estates of Clinton");
    const corp = await actorFor(db, "corporate@demo.test");
    const emps = [emp("Gibson City-Nursing-LPN-Smith, Pat"), emp("Gibson City-Nursing Assistants-CNA-**No Supervisor Assigned**"), emp("Gibson City-Dietary Department-Dietary Aide-Lee, Sam"), emp("Estates of Clinton-Office-Receptionist-X, Y")];
    try {
      const first = await importStructureFromAod(db, corp, ctxFor(corp), source(emps));
      expect(first.counts).toMatchObject({ facilitiesCreated: 1, departmentsCreated: 3 });
      const [gc] = await db.select().from(facilities).where(eq(facilities.name, "Gibson City"));
      expect(gc.timezone).toBe("America/Chicago");
      expect((await db.select().from(facilities).where(eq(facilities.name, "Estates of Clinton"))).length).toBe(0);
      const deps = (await db.select().from(departments).where(eq(departments.facilityId, gc.id))).map((d) => d.name).sort();
      expect(deps).toEqual(["Dietary Department", "Nursing", "Nursing Assistants"]);
      const links = await db.select({ code: positions.code, name: positions.name }).from(facilityPositions).innerJoin(positions, eq(positions.id, facilityPositions.positionId)).where(eq(facilityPositions.facilityId, gc.id));
      // An existing job type with the same name OR code is reused (the demo already has CNA / LPN).
      expect(links.map((l) => l.code).sort()).toEqual(["CNA", "DA", "LPN"]);
      expect((await db.select().from(positions).where(eq(positions.code, "CNA"))).length).toBe(1);

      const again = await importStructureFromAod(db, corp, ctxFor(corp), source(emps));
      expect(again.counts).toMatchObject({ facilitiesCreated: 0, facilitiesExisting: 1, departmentsCreated: 0, jobTypesCreated: 0, links: 0 });

      const logs = JSON.stringify(await db.select().from(auditLogs));
      expect(logs).not.toContain("Smith");
      expect(logs).not.toContain("Lee, Sam");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("gives employees with no job type the job from their AOD work group (matched by employee number), never replacing one", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const { employees: emp, employeePositions: ep, organizations } = await import("@/db/schema");
    const [org] = await db.select().from(organizations);
    const [a] = await db.insert(emp).values({ organizationId: org.id, firstName: "No", lastName: "Job", employeeNumber: "004321", employmentStatus: "active", source: "paycor" }).returning();
    const withJob = (await db.select({ id: ep.employeeId }).from(ep).limit(1))[0].id;
    const [b] = await db.select().from(emp).where(eq(emp.id, withJob));
    const before = await db.select().from(ep).where(eq(ep.employeeId, b.id));
    const src = source([{ ...emp_("Gibson City-Nursing-LPN-X, Y"), employeeNumber: "4321" }, { ...emp_("Gibson City-Nursing Assistants-CNA-X, Y"), employeeNumber: b.employeeNumber ?? "none" }]);
    const r = await importStructureFromAod(db, corp, ctxFor(corp), src);
    expect(r.counts.employeesGivenJobType).toBe(1);
    const [got] = await db.select({ code: positions.code }).from(ep).innerJoin(positions, eq(positions.id, ep.positionId)).where(eq(ep.employeeId, a.id));
    expect(got.code).toBe("LPN");
    expect(await db.select().from(ep).where(eq(ep.employeeId, b.id))).toEqual(before);
  });

  it("refuses demonstration data and non-administrators", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const sched = await actorFor(db, "scheduler@demo.test");
    await expect(importStructureFromAod(db, corp, ctxFor(corp), { ...source([]), isDemo: true })).rejects.toThrow(/live Attendance on Demand/);
    await expect(importStructureFromAod(db, sched, ctxFor(sched), source([emp("A-B-C-D")]))).rejects.toThrow(/corporate administrators/);
  });
});
