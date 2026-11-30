import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employeePositions, employees, positions } from "@/db/schema";
import { setPositionAlsoFills } from "@/server/facilities";
import { evaluateAssignment } from "@/server/scheduling/rules";
import { actorFor, ctxFor, demoDb, facilityByCode, makeShift } from "./helpers";

let db: Db;
let orgId: string;
beforeAll(async () => {
  ({ db, orgId } = await demoDb());
});

const qualificationFails = async (employeeId: string, shiftId: string) =>
  (await evaluateAssignment(db, { employeeId, shiftId })).results.some((r) => r.ruleType === "position_qualification");

describe("job types that also fill other job types", () => {
  it("an RN or LPN can fill a Nurse shift once RN/LPN 'also fill' Nurse; a CNA still can't", async () => {
    const corp = await actorFor(db, "corporate@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const [nurse] = await db.insert(positions).values({ organizationId: orgId, code: "NURSE", name: "Nurse (RN/LPN)", isClinical: true }).returning();
    const byCode = async (code: string) => (await db.select().from(positions).where(and(eq(positions.organizationId, orgId), eq(positions.code, code))))[0];
    const rn = await byCode("RN");
    const lpn = await byCode("LPN");
    const holder = async (positionId: string) =>
      (await db.select({ id: employees.id }).from(employees).innerJoin(employeePositions, eq(employeePositions.employeeId, employees.id)).where(and(eq(employeePositions.positionId, positionId), eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active"))))[0].id;
    const rnEmp = await holder(rn.id);
    const lpnEmp = await holder(lpn.id);
    const cnaEmp = await holder((await byCode("CNA")).id);
    const shift = await makeShift(db, orgId, mgr.id, new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10) + "T12:00:00.000Z", 12, 1, "NURSE");

    expect(await qualificationFails(rnEmp, shift.id)).toBe(true);
    await setPositionAlsoFills(db, corp, ctxFor(corp), rn.id, [nurse.id]);
    await setPositionAlsoFills(db, corp, ctxFor(corp), lpn.id, [nurse.id]);
    expect(await qualificationFails(rnEmp, shift.id)).toBe(false);
    expect(await qualificationFails(lpnEmp, shift.id)).toBe(false);
    expect(await qualificationFails(cnaEmp, shift.id)).toBe(true);
  });

  it("only classification managers can change it, and only to job types in the organization", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    const corp = await actorFor(db, "corporate@demo.test");
    const [p] = await db.select().from(positions).where(eq(positions.organizationId, orgId));
    await expect(setPositionAlsoFills(db, sched, ctxFor(sched), p.id, [])).rejects.toThrow();
    await expect(setPositionAlsoFills(db, corp, ctxFor(corp), p.id, ["00000000-0000-0000-0000-000000000000"])).rejects.toThrow(/this list/);
  });
});
