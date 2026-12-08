/**
 * Report filters shared by every report tab and export (owner, 2026-12-08):
 * period, days of the week, buildings, departments, job types, and (Explore only) one employee.
 *
 *   Job types   Choosing a job type also counts the job types that fill it (Nurse includes RN and
 *               LPN), so clocked hours, which carry the job actually worked, line up with schedules.
 *   Departments Matched by name across buildings. Punches use the department worked in AOD (else
 *               the person's home department). Budgets and shifts count only if they belong to that
 *               department; facility-wide budgets have none, so they drop out of a department filter.
 *   Days        Day of the week of the work date (facility-local).
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { departments, positions } from "@/db/schema";
import { dayOfWeek, isDateStr } from "@/lib/tz";

export interface DimensionFilter {
  /** Facility IDs (empty/undefined = every building in scope). */
  facilityIds?: string[];
  /** Department names, any case. */
  departments?: string[];
  /** Job type (position) IDs. */
  jobs?: string[];
  /** Days of the week, 0 = Sunday. */
  weekdays?: number[];
  /** Explore only: one employee. */
  employeeId?: string;
}

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const list = (q: URLSearchParams, k: string) => q.getAll(k).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);

/** Reads the shared filters from a URL (repeated keys or comma lists): fac, dept, job, dow, emp. */
export function parseDimensionFilter(q: URLSearchParams): DimensionFilter {
  const fac = [...list(q, "fac"), ...list(q, "facilityId")];
  const weekdays = list(q, "dow").map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  return {
    facilityIds: fac.length ? [...new Set(fac)] : undefined,
    departments: q.getAll("dept").map((d) => d.trim()).filter(Boolean).length ? q.getAll("dept").map((d) => d.trim()).filter(Boolean) : undefined,
    jobs: list(q, "job").length ? list(q, "job") : undefined,
    weekdays: weekdays.length && weekdays.length < 7 ? [...new Set(weekdays)].sort() : undefined,
    employeeId: q.get("emp") || undefined,
  };
}

/** The same filters as URL parameters (for links, drill-down and exports). */
export function dimensionParams(f: DimensionFilter): [string, string][] {
  return [
    ...(f.facilityIds ?? []).map((v) => ["fac", v] as [string, string]),
    ...(f.departments ?? []).map((v) => ["dept", v] as [string, string]),
    ...(f.jobs ?? []).map((v) => ["job", v] as [string, string]),
    ...(f.weekdays?.length ? [["dow", f.weekdays.join(",")] as [string, string]] : []),
    ...(f.employeeId ? [["emp", f.employeeId] as [string, string]] : []),
  ];
}

export function hasDimensionFilter(f: DimensionFilter) {
  return !!(f.departments?.length || f.jobs?.length || f.weekdays?.length || f.employeeId);
}

export type Matchers = Awaited<ReturnType<typeof matchers>>;

/**
 * Predicates for the filters. `jobOf` resolves a punch's job (AOD title, else the person's
 * job type) to a position; `deptName` resolves department IDs to names.
 */
export async function matchers(db: Db, organizationId: string, facilityIds: string[], f: DimensionFilter) {
  const pos = await db.select({ id: positions.id, code: positions.code, name: positions.name, alsoFills: positions.alsoFills }).from(positions).where(eq(positions.organizationId, organizationId));
  const posById = new Map(pos.map((p) => [p.id, p]));
  const posByName = new Map<string, (typeof pos)[number]>();
  for (const p of pos) {
    posByName.set(p.code.trim().toLowerCase(), p);
    if (!posByName.has(p.name.trim().toLowerCase())) posByName.set(p.name.trim().toLowerCase(), p);
  }
  const deptRows = facilityIds.length ? await db.select({ id: departments.id, name: departments.name }).from(departments).where(and(inArray(departments.facilityId, facilityIds))) : [];
  const deptName = new Map(deptRows.map((d) => [d.id, d.name]));

  // Selected job types plus the ones that fill them (Nurse -> RN, LPN).
  let jobIds: Set<string> | null = null;
  if (f.jobs?.length) {
    const chosen = new Set(f.jobs);
    jobIds = new Set([...chosen, ...pos.filter((p) => (p.alsoFills ?? []).some((x) => chosen.has(x))).map((p) => p.id)]);
  }
  const depts = f.departments?.length ? new Set(f.departments.map((d) => d.trim().toLowerCase())) : null;
  const dows = f.weekdays?.length ? new Set(f.weekdays) : null;

  const positionForTitle = (title: string | null | undefined) => (title ? posByName.get(title.trim().toLowerCase()) : undefined);
  return {
    active: !!(jobIds || depts || dows || f.employeeId),
    positions: pos,
    posById,
    positionForTitle,
    deptName,
    date: (d: string) => !dows || (isDateStr(d) && dows.has(dayOfWeek(d))),
    /** A shift or budget line with a known job type. */
    jobId: (id: string | null | undefined) => !jobIds || (!!id && jobIds.has(id)),
    /** A punch: the AOD job title if it maps to a job type, else the person's job types. */
    punchJob: (title: string | null | undefined, personJobIds: string[] = []) => {
      if (!jobIds) return true;
      const p = positionForTitle(title);
      return p ? jobIds.has(p.id) : !title && personJobIds.some((id) => jobIds!.has(id));
    },
    dept: (name: string | null | undefined) => !depts || (!!name && depts.has(name.trim().toLowerCase())),
    deptId: (id: string | null | undefined) => !depts || (!!id && depts.has((deptName.get(id) ?? "").trim().toLowerCase())),
    employee: (id: string | null | undefined) => !f.employeeId || id === f.employeeId,
  };
}
