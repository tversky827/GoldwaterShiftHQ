/**
 * "Import facilities from AOD": builds facilities, their departments and the
 * organization's job types from the work groups of ACTIVE employees in
 * Attendance on Demand. Only organization structure is used (facility,
 * department and job names): no employee or supervisor names are stored.
 *
 * Safe to run again: existing facilities, departments and job types are
 * matched by name (case-insensitive) and reused, never duplicated or changed.
 * Facilities listed in AOD_IGNORE_FACILITIES are skipped.
 */
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { departments, employeePositions, employees, facilities, facilityPositions, positions } from "@/db/schema";
import { audit, type AuditContext } from "../../audit";
import { AppError } from "../../errors";
import { hasOrgWide, type Actor } from "../../rbac/access";
import { getAodConfig } from "../config";
import type { AodEmployee, AodSource } from "./types";

export interface StructurePlan {
  facilities: { name: string; departments: { name: string; jobs: string[] }[] }[];
}

const CLINICAL = /nurs|mds|therap|rehab|restorative|respiratory|\b(cna|lpn|rn|don|adon|cota)\b/i;

export function planStructure(emps: AodEmployee[], ignore: string[] = []): StructurePlan {
  const ign = new Set(ignore.map((x) => x.trim().toLowerCase()));
  const byFac = new Map<string, Map<string, Set<string>>>();
  for (const e of emps) {
    if (!e.active || !e.homeFacility || ign.has(e.homeFacility.toLowerCase())) continue;
    const deps = byFac.get(e.homeFacility) ?? new Map<string, Set<string>>();
    byFac.set(e.homeFacility, deps);
    if (!e.department) continue;
    const jobs = deps.get(e.department) ?? new Set<string>();
    deps.set(e.department, jobs);
    if (e.jobTitle) jobs.add(e.jobTitle);
  }
  return {
    facilities: [...byFac.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, deps]) => ({ name, departments: [...deps.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, jobs]) => ({ name: d, jobs: [...jobs].sort() })) })),
  };
}

/** Short unique code: "CNA" stays "CNA"; "Peoria Heights" -> "PH"; "Bloomington" -> "BLO". */
export function makeCode(name: string, taken: Set<string>, max = 10): string {
  const clean = name.toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").trim();
  const words = clean.split(/\s+/).filter(Boolean);
  let base = /^[A-Z0-9]{2,6}$/.test(name.trim()) ? name.trim().toUpperCase() : words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "X").slice(0, 3);
  if (base.length < 2) base = (words[0] ?? "XX").slice(0, 3).padEnd(2, "X");
  base = base.slice(0, max);
  let code = base;
  for (let n = 2; taken.has(code); n++) code = `${base.slice(0, max - String(n).length)}${n}`;
  taken.add(code);
  return code;
}

export async function importStructureFromAod(db: Db, actor: Actor, ctx: AuditContext, source: AodSource) {
  if (!hasOrgWide(actor, "facilities.manage") || !hasOrgWide(actor, "integrations.manage")) throw new AppError("Only corporate administrators can import facilities.", "FORBIDDEN", 403);
  if (source.isDemo) throw new AppError("Connect the live Attendance on Demand account first (AOD_MODE=soap). Demonstration data has no real work groups.");
  const emps = await source.fetchEmployees();
  const plan = planStructure(emps, getAodConfig().ignoreFacilities);
  if (!plan.facilities.length) throw new AppError("AOD returned no active employees with a work group, so there was nothing to import.");
  const tz = getAodConfig().timeZone;
  const counts = { facilitiesCreated: 0, facilitiesExisting: 0, departmentsCreated: 0, jobTypesCreated: 0, links: 0, employeesGivenJobType: 0 };

  await db.transaction(async (tx) => {
    const facRows = await tx.select().from(facilities).where(eq(facilities.organizationId, actor.organizationId));
    const posRows = await tx.select().from(positions).where(eq(positions.organizationId, actor.organizationId));
    const facCodes = new Set(facRows.map((f) => f.code));
    const posCodes = new Set(posRows.map((p) => p.code));
    const posByName = new Map(posRows.map((p) => [p.name.toLowerCase(), p.id]));
    for (const p of posRows) posByName.set(p.code.toLowerCase(), p.id);
    let sort = posRows.length;

    for (const f of plan.facilities) {
      let fac = facRows.find((x) => x.name.toLowerCase() === f.name.toLowerCase());
      if (fac) counts.facilitiesExisting++;
      else {
        [fac] = await tx.insert(facilities).values({ organizationId: actor.organizationId, name: f.name, code: makeCode(f.name, facCodes), timezone: tz, createdBy: actor.userId, updatedBy: actor.userId }).returning();
        counts.facilitiesCreated++;
        await audit(tx, ctx, { action: "facility.created", entityType: "facility", entityId: fac.id, facilityId: fac.id, after: { name: fac.name, code: fac.code, source: "aod_import" } });
      }
      const depRows = await tx.select().from(departments).where(eq(departments.facilityId, fac.id));
      let dSort = depRows.length;
      for (const d of f.departments) {
        if (!depRows.some((x) => x.name.toLowerCase() === d.name.toLowerCase())) {
          await tx.insert(departments).values({ facilityId: fac.id, name: d.name, isClinical: CLINICAL.test(d.name), sortOrder: dSort++, createdBy: actor.userId, updatedBy: actor.userId });
          counts.departmentsCreated++;
        }
        for (const job of d.jobs) {
          let pid = posByName.get(job.toLowerCase());
          if (!pid) {
            const [p] = await tx.insert(positions).values({ organizationId: actor.organizationId, name: job, code: makeCode(job, posCodes), isClinical: CLINICAL.test(job) || CLINICAL.test(d.name), sortOrder: sort++ }).returning();
            pid = p.id;
            posByName.set(job.toLowerCase(), pid);
            counts.jobTypesCreated++;
          }
          const r = await tx.insert(facilityPositions).values({ facilityId: fac.id, positionId: pid }).onConflictDoNothing().returning();
          counts.links += r.length;
        }
      }
    }
    // Backup source for job types: anyone in ShiftHQ with no job type gets the job from their
    // AOD work group (AOD EmpID = Paycor employee number). Paycor-mapped job types are never replaced.
    const norm = (v?: string | null) => (v ?? "").trim().replace(/^0+(?=\d)/, "").toUpperCase();
    const jobByNumber = new Map<string, string>();
    for (const e of emps) if (e.active && e.employeeNumber && e.jobTitle) jobByNumber.set(norm(e.employeeNumber), e.jobTitle);
    const people = await tx.select({ id: employees.id, number: employees.employeeNumber }).from(employees).where(eq(employees.organizationId, actor.organizationId));
    const withJob = new Set((await tx.select({ id: employeePositions.employeeId }).from(employeePositions).innerJoin(employees, eq(employees.id, employeePositions.employeeId)).where(eq(employees.organizationId, actor.organizationId))).map((r) => r.id));
    for (const p of people) {
      if (withJob.has(p.id) || !p.number) continue;
      const title = jobByNumber.get(norm(p.number));
      const pid = title ? posByName.get(title.toLowerCase()) : undefined;
      if (!pid) continue;
      await tx.insert(employeePositions).values({ employeeId: p.id, positionId: pid, isPrimary: true, source: "aod" });
      counts.employeesGivenJobType++;
    }
    await audit(tx, ctx, { action: "integration.aod.structure_imported", entityType: "integration", after: counts });
  });

  const parts = [
    `${counts.facilitiesCreated} facilities added${counts.facilitiesExisting ? ` (${counts.facilitiesExisting} already existed)` : ""}`,
    `${counts.departmentsCreated} departments`,
    `${counts.jobTypesCreated} job types`,
    ...(counts.employeesGivenJobType ? [`job type filled in from AOD for ${counts.employeesGivenJobType} employees`] : []),
  ];
  return { counts, message: `Imported from Attendance on Demand: ${parts.join(", ")}. Review them under Facilities and Settings → Classifications.` };
}

// Exported for the integration overview: is a structure import possible right now?
export const aodStructureImportAvailable = () => getAodConfig().mode === "soap";
