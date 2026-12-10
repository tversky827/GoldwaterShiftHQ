/**
 * Hours by day (owner, 2026-12-09): pick one position and a date range; see clocked
 * hours for that position for every day, one row per building, with overtime.
 *
 *   Hours     clocked hours from Attendance on Demand for punches of that position
 *             (a slot type such as "Nurse" includes the types that fill it: RN, LPN),
 *             plus agency (Clipboard) shifts of that position (no overtime: the agency pays it)
 *   Overtime  hours past the weekly threshold, in time order: each person's punches
 *             across EVERY building and job are added up through the workweek, and the
 *             hours after the threshold is crossed count as overtime on the day (and
 *             building/position) they were worked. An estimate; payroll is the record.
 */
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Db } from "@/db";
import { employeePositions, employees, positions, timekeepingRecords } from "@/db/schema";
import { addDaysStr, isDateStr, weekStartOf } from "@/lib/tz";
import { AppError } from "./errors";
import type { Actor } from "./rbac/access";
import { context } from "./reports";

export interface DayPerson {
  name: string;
  job: string;
  punchIn: string | null;
  punchOut: string | null;
  hours: number;
  overtime: number;
}
export interface DayCell {
  hours: number;
  overtime: number;
  people: DayPerson[];
}
export interface PositionDaysReport {
  job: { id: string; code: string; name: string } | null;
  from: string;
  to: string;
  days: string[];
  timeZone: string;
  threshold: number | null;
  rows: { facilityId: string; code: string; name: string; cells: DayCell[]; total: { hours: number; overtime: number } }[];
  totals: { cells: { hours: number; overtime: number }[]; total: { hours: number; overtime: number } };
}

const MAX_DAYS = 62;
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function positionDaysReport(db: Db, actor: Actor, f: { jobId?: string; from: string; to: string; facilityIds?: string[] }): Promise<PositionDaysReport> {
  if (!isDateStr(f.from) || !isDateStr(f.to) || f.from > f.to) throw new AppError("Choose a start date before the end date.");
  const days: string[] = [];
  for (let d = f.from; d <= f.to; d = addDaysStr(d, 1)) {
    days.push(d);
    if (days.length > MAX_DAYS) throw new AppError(`Pick ${MAX_DAYS} days or fewer.`);
  }
  const ctx = await context(db, actor, { preset: "custom", from: f.from, to: f.to, facilityIds: f.facilityIds, jobs: f.jobId ? [f.jobId] : undefined });
  const { facs, m, org, overtime } = ctx;
  const tz = org.defaultTimezone;
  const [job] = f.jobId ? await db.select({ id: positions.id, code: positions.code, name: positions.name }).from(positions).where(and(eq(positions.id, f.jobId), eq(positions.organizationId, actor.organizationId))) : [];
  const empty = (): PositionDaysReport => ({ job: job ?? null, from: f.from, to: f.to, days, timeZone: tz, threshold: null, rows: [], totals: { cells: days.map(() => ({ hours: 0, overtime: 0 })), total: { hours: 0, overtime: 0 } } });
  if (!job || !facs.length) return empty();
  const ids = facs.map((x) => x.id);

  // Punches in scope for the range (all jobs; filtered to the position below).
  const cols = { id: timekeepingRecords.id, facilityId: timekeepingRecords.facilityId, employeeId: timekeepingRecords.employeeId, workDate: timekeepingRecords.workDate, punchIn: timekeepingRecords.punchIn, punchOut: timekeepingRecords.punchOut, hours: timekeepingRecords.hours, job: timekeepingRecords.externalJob };
  const scoped = await db.select(cols).from(timekeepingRecords).where(and(eq(timekeepingRecords.organizationId, actor.organizationId), inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, f.from), lte(timekeepingRecords.workDate, f.to)));
  const empIdsAll = [...new Set(scoped.map((t) => t.employeeId).filter((x): x is string => !!x))];
  const people = empIdsAll.length ? await db.select({ id: employees.id, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName, type: employees.employmentType }).from(employees).where(inArray(employees.id, empIdsAll)) : [];
  const person = new Map(people.map((p) => [p.id, p]));
  const empJobs = new Map<string, string[]>();
  if (empIdsAll.length) for (const r of await db.select({ e: employeePositions.employeeId, p: employeePositions.positionId }).from(employeePositions).where(inArray(employeePositions.employeeId, empIdsAll))) empJobs.set(r.e, [...(empJobs.get(r.e) ?? []), r.p]);
  const mine = scoped.filter((t) => m.punchJob(t.job, t.employeeId ? empJobs.get(t.employeeId) : []));

  // Overtime: every punch of those people, any building/job, from the first workweek's start.
  const threshold = overtime?.weeklyThresholdHours ? Number(overtime.weeklyThresholdHours) : null;
  const appliesTo = overtime?.appliesToEmploymentTypes ?? [];
  const wsd = overtime?.workweekStartDay ?? 0;
  const otById = new Map<string, number>();
  const otPeople = [...new Set(mine.map((t) => t.employeeId).filter((x): x is string => !!x))].filter((id) => !appliesTo.length || appliesTo.includes(person.get(id)?.type as never));
  if (threshold !== null && otPeople.length) {
    const all = await db.select(cols).from(timekeepingRecords).where(and(eq(timekeepingRecords.organizationId, actor.organizationId), inArray(timekeepingRecords.employeeId, otPeople), gte(timekeepingRecords.workDate, weekStartOf(f.from, wsd)), lte(timekeepingRecords.workDate, f.to))).orderBy(asc(timekeepingRecords.workDate), asc(timekeepingRecords.punchIn));
    const cum = new Map<string, number>();
    for (const t of all) {
      const h = Number(t.hours ?? 0);
      if (!h) continue;
      const k = `${t.employeeId}|${weekStartOf(t.workDate, wsd)}`;
      const before = cum.get(k) ?? 0;
      cum.set(k, before + h);
      const ot = Math.max(0, Math.min(h, before + h - threshold));
      if (ot > 0) otById.set(t.id, ot);
    }
  }

  const name = (id: string | null) => {
    const p = id ? person.get(id) : undefined;
    return p ? `${p.preferred || p.first} ${p.last}` : "Not matched to an employee";
  };
  const rows = facs.map((x) => ({ facilityId: x.id, code: x.code, name: x.name, cells: days.map((): DayCell => ({ hours: 0, overtime: 0, people: [] })), total: { hours: 0, overtime: 0 } }));
  const rowOf = new Map(rows.map((r) => [r.facilityId, r]));
  const dayIdx = new Map(days.map((d, i) => [d, i]));
  for (const t of mine) {
    const r = rowOf.get(t.facilityId!);
    const i = dayIdx.get(t.workDate);
    if (!r || i === undefined || !m.date(t.workDate)) continue;
    const h = Number(t.hours ?? 0);
    const ot = otById.get(t.id) ?? 0;
    const c = r.cells[i];
    c.hours += h;
    c.overtime += ot;
    c.people.push({ name: name(t.employeeId), job: t.job ?? job.code, punchIn: t.punchIn?.toISOString() ?? null, punchOut: t.punchOut?.toISOString() ?? null, hours: r2(h), overtime: r2(ot) });
  }
  // Agency shifts (Clipboard) of this position: hours only (the agency pays its own overtime).
  const { agencyShiftsFor, agencyLabel } = await import("./agency");
  for (const a of await agencyShiftsFor(db, actor.organizationId, ids, f.from, f.to)) {
    const r = rowOf.get(a.facilityId);
    const i = dayIdx.get(a.workDate);
    if (!r || i === undefined || !m.date(a.workDate) || !a.positionId || !m.jobId(a.positionId)) continue;
    r.cells[i].hours += a.hours;
    r.cells[i].people.push({ name: agencyLabel(a), job: `Agency ${a.role}`, punchIn: a.clockIn?.toISOString() ?? null, punchOut: a.clockOut?.toISOString() ?? null, hours: r2(a.hours), overtime: 0 });
  }
  const totals = { cells: days.map(() => ({ hours: 0, overtime: 0 })), total: { hours: 0, overtime: 0 } };
  for (const r of rows) {
    r.cells.forEach((c, i) => {
      c.hours = r2(c.hours);
      c.overtime = r2(c.overtime);
      c.people.sort((a, b) => (a.punchIn ?? "").localeCompare(b.punchIn ?? ""));
      r.total.hours += c.hours;
      r.total.overtime += c.overtime;
      totals.cells[i].hours += c.hours;
      totals.cells[i].overtime += c.overtime;
    });
    r.total = { hours: r2(r.total.hours), overtime: r2(r.total.overtime) };
  }
  totals.cells = totals.cells.map((c) => ({ hours: r2(c.hours), overtime: r2(c.overtime) }));
  totals.total = { hours: r2(rows.reduce((s, r) => s + r.total.hours, 0)), overtime: r2(rows.reduce((s, r) => s + r.total.overtime, 0)) };
  return { job, from: f.from, to: f.to, days, timeZone: tz, threshold, rows, totals };
}
