/**
 * Attendance and cost reports (owner's list, 2026-12-01). Same period and facility
 * scope as the labor report; scope `reports.view`; labor cost also needs `pay.view`.
 *
 *   Call-offs            callouts recorded in ShiftHQ ("I can't make it" / staff-recorded)
 *   Clocked, not scheduled   a CNA/Nurse punch with no overlapping assignment for that person
 *   Scheduled, no punch  a past assignment with no punch overlapping it, and no call-off
 *   Missed punch         clocked in, no clock-out after 16 hours
 *   Late / left early    first punch more than LATE_MINUTES after the scheduled start /
 *                        last punch more than LATE_MINUTES before the scheduled end
 *   Hours by job type    clocked hours by the job worked (AOD work group), else the person's job type
 *   Labor cost (est.)    agency charges (Clipboard) + clocked hours x base hourly rate (Paycor), plus 0.5 x rate for weekly
 *                        hours over the overtime threshold. Payroll remains the official record.
 *
 * Unscheduled-punch and no-show checks only cover job types that are scheduled
 * (CNA and Nurse), and only people matched to an employee record.
 */
import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, or } from "drizzle-orm";
import type { Db } from "@/db";
import { callouts, employeePayRates, employeePositions, employees, positions, shiftAssignments, shifts, timekeepingRecords, users } from "@/db/schema";
import { addDaysStr, weekStartOf } from "@/lib/tz";
import { can, type Actor } from "./rbac/access";
import { context, nursingJobTypes, type ReportFilter } from "./reports";

export const LATE_MINUTES = 7;
const MISSED_PUNCH_HOURS = 16;
const MAX_ROWS = 500;

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function attendanceReport(db: Db, actor: Actor, filter: ReportFilter = {}, now = new Date(), opts: { maxRows?: number } = {}) {
  const { facs, period, start, end, overtime, org, m } = await context(db, actor, filter, now);
  const ids = facs.map((f) => f.id);
  const code = new Map(facs.map((f) => [f.id, f.code]));
  const empty = !ids.length;
  const nursing = empty ? { ids: new Set<string>(), names: new Set<string>() } : await nursingJobTypes(db, actor.organizationId, ids);
  const name = (e: { first: string | null; last: string | null; preferred?: string | null }) => `${e.preferred ?? e.first ?? ""} ${e.last ?? ""}`.trim() || "Unknown";

  // ---------------------------------------------------------- data
  const [tk, asg, cos] = empty
    ? [[], [], []]
    : await Promise.all([
        db
          .select({ id: timekeepingRecords.id, facilityId: timekeepingRecords.facilityId, employeeId: timekeepingRecords.employeeId, job: timekeepingRecords.externalJob, dept: timekeepingRecords.externalDepartment, homeDept: employees.homeDepartmentId, workDate: timekeepingRecords.workDate, punchIn: timekeepingRecords.punchIn, punchOut: timekeepingRecords.punchOut, hours: timekeepingRecords.hours, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName })
          .from(timekeepingRecords)
          .leftJoin(employees, eq(employees.id, timekeepingRecords.employeeId))
          .where(and(inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, addDaysStr(period.from, -1)), lte(timekeepingRecords.workDate, period.to)))
          .orderBy(asc(timekeepingRecords.punchIn)),
        db
          .select({ id: shiftAssignments.id, employeeId: shiftAssignments.employeeId, facilityId: shiftAssignments.facilityId, startsAt: shiftAssignments.startsAt, endsAt: shiftAssignments.endsAt, status: shiftAssignments.status, job: positions.code, positionId: shifts.positionId, departmentId: shifts.departmentId, workDate: shifts.workDate, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName })
          .from(shiftAssignments)
          .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
          .innerJoin(positions, eq(positions.id, shifts.positionId))
          .innerJoin(employees, eq(employees.id, shiftAssignments.employeeId))
          .where(and(inArray(shiftAssignments.facilityId, ids), inArray(shiftAssignments.status, ["assigned", "completed", "called_out"]), lt(shiftAssignments.startsAt, end), gte(shiftAssignments.endsAt, start))),
        db
          .select({ id: callouts.id, facilityId: callouts.facilityId, status: callouts.status, reason: callouts.reason, createdAt: callouts.createdAt, resolvedAt: callouts.resolvedAt, assignmentId: callouts.assignmentId, startsAt: shiftAssignments.startsAt, endsAt: shiftAssignments.endsAt, employeeId: shiftAssignments.employeeId, positionId: shifts.positionId, departmentId: shifts.departmentId, workDate: shifts.workDate, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName, job: positions.code, reportedBy: users.displayName })
          .from(callouts)
          .innerJoin(shiftAssignments, eq(shiftAssignments.id, callouts.assignmentId))
          .innerJoin(employees, eq(employees.id, shiftAssignments.employeeId))
          .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
          .innerJoin(positions, eq(positions.id, shifts.positionId))
          .leftJoin(users, eq(users.id, callouts.reportedBy))
          .where(and(inArray(callouts.facilityId, ids), ne(callouts.status, "cancelled"), lt(shiftAssignments.startsAt, end), gte(shiftAssignments.startsAt, start)))
          .orderBy(asc(shiftAssignments.startsAt)),
      ]);
  // Filters (days, job types, departments, person). Matching punches to shifts uses everything;
  // the lists only show what's in the filter.
  const shiftOk = (x: { positionId: string; departmentId: string | null; workDate: string; employeeId: string }) => m.date(x.workDate) && m.jobId(x.positionId) && m.deptId(x.departmentId) && m.employee(x.employeeId);
  const inPeriod = <T extends { workDate: string; job: string | null; dept: string | null; homeDept: string | null; employeeId: string | null }>(r: T) =>
    r.workDate >= period.from && r.workDate <= period.to && m.date(r.workDate) && m.punchJob(r.job, r.employeeId ? (empJobs.get(r.employeeId) ?? []).map((p) => p.id) : []) && (r.dept ? m.dept(r.dept) : m.deptId(r.homeDept)) && m.employee(r.employeeId);
  const empIds = [...new Set([...tk.map((t) => t.employeeId), ...asg.map((a) => a.employeeId)].filter((x): x is string => !!x))];
  const empJobs = new Map<string, { id: string; code: string }[]>();
  if (empIds.length)
    for (const r of await db.select({ e: employeePositions.employeeId, id: positions.id, code: positions.code, primary: employeePositions.isPrimary }).from(employeePositions).innerJoin(positions, eq(positions.id, employeePositions.positionId)).where(inArray(employeePositions.employeeId, empIds)).orderBy(asc(employeePositions.employeeId)))
      empJobs.set(r.e, r.primary ? [{ id: r.id, code: r.code }, ...(empJobs.get(r.e) ?? [])] : [...(empJobs.get(r.e) ?? []), { id: r.id, code: r.code }]);
  const isNursing = (t: { job: string | null; employeeId: string | null }) => (t.job ? nursing.names.has(t.job.trim().toLowerCase()) : !!t.employeeId && (empJobs.get(t.employeeId) ?? []).some((p) => nursing.ids.has(p.id)));
  const overlaps = (a: { s: Date; e: Date }, b: { s: Date; e: Date }) => a.s < b.e && b.s < a.e;
  const punchesBy = new Map<string, typeof tk>();
  for (const t of tk) if (t.employeeId && t.punchIn) punchesBy.set(t.employeeId, [...(punchesBy.get(t.employeeId) ?? []), t]);
  const asgBy = new Map<string, typeof asg>();
  for (const a of asg) if (a.status !== "called_out") asgBy.set(a.employeeId, [...(asgBy.get(a.employeeId) ?? []), a]);
  const calledOut = new Set(cos.map((c) => c.assignmentId));

  // ---------------------------------------------------------- call-offs
  const callOffs = cos.filter(shiftOk).map((c) => ({
    id: c.id,
    facility: code.get(c.facilityId!) ?? "",
    employee: name(c),
    job: c.job,
    startsAt: c.startsAt.toISOString(),
    reason: c.reason,
    status: c.status,
    noticeHours: r1((c.startsAt.getTime() - c.createdAt.getTime()) / 3_600_000),
    minutesToCover: c.status === "covered" && c.resolvedAt ? Math.round((c.resolvedAt.getTime() - c.createdAt.getTime()) / 60_000) : null,
  }));
  const callOffsByPerson = [...callOffs.reduce((m, c) => m.set(c.employee, (m.get(c.employee) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([employee, count]) => ({ employee, count }));

  // ---------------------------------------------------------- punches vs schedule
  const unscheduled = [] as { facility: string; employee: string; job: string; punchIn: string; punchOut: string | null; hours: number | null }[];
  let unmatchedNursingPunches = 0;
  for (const t of tk.filter(inPeriod)) {
    if (!t.punchIn || !isNursing(t)) continue;
    if (!t.employeeId) {
      unmatchedNursingPunches++;
      continue;
    }
    const seg = { s: t.punchIn, e: t.punchOut ?? new Date(t.punchIn.getTime() + 3_600_000) };
    if ((asgBy.get(t.employeeId) ?? []).some((a) => a.facilityId === t.facilityId && overlaps(seg, { s: a.startsAt, e: a.endsAt }))) continue;
    unscheduled.push({ facility: code.get(t.facilityId!) ?? "", employee: name(t), job: t.job ?? empJobs.get(t.employeeId)?.[0]?.code ?? "", punchIn: t.punchIn.toISOString(), punchOut: t.punchOut?.toISOString() ?? null, hours: t.hours === null ? null : Number(t.hours) });
  }

  const noShows = [] as { facility: string; employee: string; job: string; startsAt: string; endsAt: string }[];
  const late = [] as { facility: string; employee: string; job: string; startsAt: string; punchIn: string; minutes: number }[];
  const leftEarly = [] as { facility: string; employee: string; job: string; endsAt: string; punchOut: string; minutes: number }[];
  for (const a of asg) {
    if (a.status === "called_out" || calledOut.has(a.id) || a.startsAt < start || a.startsAt >= end || !shiftOk(a)) continue;
    const mine = (punchesBy.get(a.employeeId) ?? []).filter((p) => overlaps({ s: p.punchIn!, e: p.punchOut ?? new Date(p.punchIn!.getTime() + 3_600_000) }, { s: new Date(a.startsAt.getTime() - 2 * 3_600_000), e: new Date(a.endsAt.getTime() + 2 * 3_600_000) }));
    const base = { facility: code.get(a.facilityId) ?? "", employee: name(a), job: a.job };
    if (!mine.length) {
      if (a.endsAt < now) noShows.push({ ...base, startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString() });
      continue;
    }
    const firstIn = mine.reduce((m, p) => (p.punchIn! < m ? p.punchIn! : m), mine[0].punchIn!);
    const lateBy = (firstIn.getTime() - a.startsAt.getTime()) / 60_000;
    if (lateBy > LATE_MINUTES) late.push({ ...base, startsAt: a.startsAt.toISOString(), punchIn: firstIn.toISOString(), minutes: Math.round(lateBy) });
    const outs = mine.map((p) => p.punchOut).filter((x): x is Date => !!x);
    if (outs.length && a.endsAt < now) {
      const lastOut = outs.reduce((m, x) => (x > m ? x : m));
      const earlyBy = (a.endsAt.getTime() - lastOut.getTime()) / 60_000;
      if (earlyBy > LATE_MINUTES) leftEarly.push({ ...base, endsAt: a.endsAt.toISOString(), punchOut: lastOut.toISOString(), minutes: Math.round(earlyBy) });
    }
  }

  const missedPunches = tk
    .filter(inPeriod)
    .filter((t) => t.punchIn && !t.punchOut && now.getTime() - t.punchIn.getTime() > MISSED_PUNCH_HOURS * 3_600_000)
    .map((t) => ({ facility: code.get(t.facilityId!) ?? "", employee: t.employeeId ? name(t) : "Not matched to an employee", job: t.job ?? (t.employeeId ? empJobs.get(t.employeeId)?.[0]?.code ?? "" : ""), punchIn: t.punchIn!.toISOString() }));

  // ---------------------------------------------------------- hours by job type
  const byJob = new Map<string, Map<string, number>>(); // job -> facility -> hours
  for (const t of tk.filter(inPeriod)) {
    if (t.hours === null) continue;
    const job = t.job ?? (t.employeeId ? empJobs.get(t.employeeId)?.[0]?.code : undefined) ?? "Unknown";
    const m = byJob.get(job) ?? new Map<string, number>();
    m.set(t.facilityId!, (m.get(t.facilityId!) ?? 0) + Number(t.hours));
    byJob.set(job, m);
  }
  const hoursByJob = [...byJob.entries()]
    .map(([job, m]) => ({ job, nursing: nursing.names.has(job.toLowerCase()), total: r1([...m.values()].reduce((a, b) => a + b, 0)), byFacility: Object.fromEntries([...m].map(([f, h]) => [code.get(f) ?? f, r1(h)])) }))
    .sort((a, b) => Number(b.nursing) - Number(a.nursing) || b.total - a.total);

  // ---------------------------------------------------------- labor cost (pay.view only)
  type CostRow = { hours: number; ratedHours: number; regular: number; overtimePremium: number; agencyHours: number; agency: number; total: number };
  let laborCost: null | { facilities: ({ facility: string } & CostRow)[]; totals: CostRow } = null;
  if (can(actor, "pay.view") && !empty) {
    const rated = tk.filter((t) => t.employeeId && t.hours !== null);
    const rateRows = empIds.length ? await db.select().from(employeePayRates).where(and(inArray(employeePayRates.employeeId, empIds), lte(employeePayRates.effectiveFrom, period.to), or(isNull(employeePayRates.effectiveTo), gte(employeePayRates.effectiveTo, period.from)))) : [];
    const rateOn = (emp: string, d: string) => rateRows.filter((r) => r.employeeId === emp && r.effectiveFrom <= d && (!r.effectiveTo || r.effectiveTo >= d)).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
    const threshold = overtime?.weeklyThresholdHours ? Number(overtime.weeklyThresholdHours) : null;
    const per = new Map<string, { hours: number; ratedHours: number; regular: number; overtimePremium: number }>();
    const get = (f: string) => per.get(f) ?? (per.set(f, { hours: 0, ratedHours: 0, regular: 0, overtimePremium: 0 }), per.get(f)!);
    const weekly = new Map<string, { hours: number; cost: Map<string, { h: number; rate: number }> }>();
    for (const t of tk.filter(inPeriod)) if (t.hours !== null) get(t.facilityId!).hours += Number(t.hours);
    for (const t of rated.filter(inPeriod)) {
      const rate = rateOn(t.employeeId!, t.workDate);
      if (!rate) continue;
      const h = Number(t.hours);
      const p = get(t.facilityId!);
      p.ratedHours += h;
      p.regular += h * Number(rate.hourlyRate);
      const k = `${t.employeeId}|${weekStartOf(t.workDate, overtime?.workweekStartDay ?? 0)}`;
      const w = weekly.get(k) ?? { hours: 0, cost: new Map() };
      w.hours += h;
      const c = w.cost.get(t.facilityId!) ?? { h: 0, rate: Number(rate.hourlyRate) };
      c.h += h;
      w.cost.set(t.facilityId!, c);
      weekly.set(k, w);
    }
    if (threshold !== null)
      for (const w of weekly.values()) {
        const ot = w.hours - threshold;
        if (ot <= 0) continue;
        for (const [f, c] of w.cost) get(f).overtimePremium += ot * (c.h / w.hours) * c.rate * 0.5;
      }
    // Agency (Clipboard): what the agency charged, per building (no department or person on them).
    const { agencyShiftsFor } = await import("./agency");
    const agency = new Map<string, { h: number; c: number }>();
    if (!filter.departments?.length && !filter.employeeId)
      for (const s of await agencyShiftsFor(db, actor.organizationId, facs.map((f) => f.id), period.from, period.to, { charges: true })) {
        if (!m.date(s.workDate) || (m.active && !(s.positionId && m.jobId(s.positionId)))) continue;
        const x = agency.get(s.facilityId) ?? { h: 0, c: 0 };
        x.h += s.hours;
        x.c += s.charge ?? 0;
        agency.set(s.facilityId, x);
      }
    const facilitiesCost = facs.map((f) => {
      const p = per.get(f.id) ?? { hours: 0, ratedHours: 0, regular: 0, overtimePremium: 0 };
      const ag = agency.get(f.id) ?? { h: 0, c: 0 };
      return { facility: f.code, hours: r1(p.hours), ratedHours: r1(p.ratedHours), regular: r2(p.regular), overtimePremium: r2(p.overtimePremium), agencyHours: r1(ag.h), agency: r2(ag.c), total: r2(p.regular + p.overtimePremium + ag.c) };
    });
    const sum = (k: keyof CostRow) => r2(facilitiesCost.reduce((a, f) => a + f[k], 0));
    laborCost = { facilities: facilitiesCost, totals: { hours: sum("hours"), ratedHours: sum("ratedHours"), regular: sum("regular"), overtimePremium: sum("overtimePremium"), agencyHours: sum("agencyHours"), agency: sum("agency"), total: sum("total") } };
  }

  const cap = <T>(xs: T[]) => ({ rows: xs.slice(0, opts.maxRows ?? MAX_ROWS), total: xs.length });
  return {
    period,
    timeZone: org.defaultTimezone,
    lateMinutes: LATE_MINUTES,
    timekeepingAvailable: tk.length > 0,
    callOffs: cap(callOffs),
    callOffsByPerson,
    unscheduled: cap(unscheduled),
    unmatchedNursingPunches,
    noShows: cap(noShows),
    late: cap(late),
    leftEarly: cap(leftEarly),
    missedPunches: cap(missedPunches),
    hoursByJob,
    facilityCodes: facs.map((f) => f.code),
    laborCost,
  };
}
export type AttendanceReport = Awaited<ReturnType<typeof attendanceReport>>;
