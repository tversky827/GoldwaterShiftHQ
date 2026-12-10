/**
 * Reporting (Phase 5). Every figure is labeled by where it comes from:
 *
 *   Budget     staffing budget templates (hours the facility planned for)
 *   Required   shifts actually built for the period (budget + extra/callout shifts)
 *   Scheduled  hours of people assigned to those shifts
 *   Clocked    hours punched in timekeeping (Attendance on Demand), plus agency (Clipboard) shifts
 *   Overtime   ESTIMATE: per person per workweek across all facilities, hours
 *              over the overtime rule's threshold (clocked hours for past days,
 *              scheduled for later), split across facilities by where they worked
 *   HPPD       hours per patient (resident) day = clocked hours on days with a census
 *              ÷ residents in house summed over those days. "Nursing" counts the job
 *              types that are scheduled (have staffing numbers, e.g. CNA and Nurse) and
 *              any job type that also fills them (RN, LPN); "Total" counts every job.
 *   Fill rate  filled openings / required openings
 *   Time to fill  from when an open shift was published to when a pick-up was approved
 *
 * Periods are facility-local calendar dates, inclusive. Scope: `reports.view`.
 */
import { and, asc, eq, gte, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import {
  callouts,
  employeePositions,
  employees,
  facilities,
  marketplaceListings,
  organizations,
  positions,
  shiftAssignments,
  shiftClaims,
  shifts,
  shiftTemplates,
  staffingBudgetRequirements,
  staffingBudgetTemplates,
  timekeepingRecords,
} from "@/db/schema";
import { addDaysStr, dayOfWeek, isDateStr, localDate, weekStartOf, zonedToUtc } from "@/lib/tz";
import { agencyShiftsFor } from "./agency";
import { censusFor } from "./census";
import { AppError, ForbiddenError } from "./errors";
import { paidHours } from "./facilities";
import { facilityScope, type Actor } from "./rbac/access";
import { matchers, type DimensionFilter } from "./report-filters";
import { weeklyHours, type WeekWindow } from "./scheduling/hours";
import { effectiveRules } from "./scheduling/rules";

export type PeriodPreset = "this_week" | "last_week" | "last_4_weeks" | "last_3_months" | "custom";

export interface ReportFilter extends DimensionFilter {
  preset?: PeriodPreset;
  from?: string;
  to?: string;
  /** One building (older links); same as facilityIds: [id]. */
  facilityId?: string;
}

export interface Period {
  from: string;
  to: string;
  preset: PeriodPreset;
  label: string;
  days: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const dates = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysStr(d, 1)) out.push(d);
  return out;
};
const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Resolves a preset or custom range in the organization's time zone and workweek. */
export function resolvePeriod(f: ReportFilter, timeZone: string, weekStartDay: number, now = new Date()): Period {
  const today = localDate(now, timeZone);
  const thisWeek = weekStartOf(today, weekStartDay);
  // Default: this week (what people check most); "Last week" etc. are one tap away.
  // Explicit dates win; with none, this week.
  let preset: PeriodPreset = f.preset ?? (f.from && f.to ? "custom" : "this_week");
  let from: string;
  let to: string;
  if (preset === "custom") {
    if (!isDateStr(f.from) || !isDateStr(f.to) || f.from > f.to) throw new AppError("Choose a start date before the end date.");
    from = f.from;
    to = f.to;
    if (dates(from, to).length > 370) throw new AppError("Reports cover at most about a year at a time.");
  } else if (preset === "this_week") {
    from = thisWeek;
    to = addDaysStr(thisWeek, 6);
  } else if (preset === "last_4_weeks") {
    from = addDaysStr(thisWeek, -28);
    to = addDaysStr(thisWeek, -1);
  } else if (preset === "last_3_months") {
    from = addDaysStr(thisWeek, -91);
    to = addDaysStr(thisWeek, -1);
  } else {
    preset = "last_week";
    from = addDaysStr(thisWeek, -7);
    to = addDaysStr(thisWeek, -1);
  }
  return { from, to, preset, label: `${fmtDate(from)} – ${fmtDate(to)}`, days: dates(from, to).length };
}

export async function context(db: Db, actor: Actor, f: ReportFilter, now = new Date()) {
  const scope = facilityScope(actor, "reports.view");
  if (scope !== "all" && !scope.length) throw new ForbiddenError();
  const [org] = await db.select().from(organizations).where(eq(organizations.id, actor.organizationId));
  const all = await db.select().from(facilities).where(and(eq(facilities.organizationId, actor.organizationId), eq(facilities.isActive, true))).orderBy(asc(facilities.name));
  const allowed = scope === "all" ? all : all.filter((x) => scope.includes(x.id));
  const chosen = [...new Set([...(f.facilityIds ?? []), ...(f.facilityId ? [f.facilityId] : [])])];
  const facs = chosen.length ? allowed.filter((x) => chosen.includes(x.id)) : allowed;
  if (chosen.length && facs.length < chosen.length) throw new ForbiddenError();
  const { overtime } = await effectiveRules(db, actor.organizationId, facs[0]?.id ?? all[0]?.id ?? "00000000-0000-0000-0000-000000000000");
  const period = resolvePeriod(f, org.defaultTimezone, overtime?.workweekStartDay ?? 0, now);
  const m = await matchers(db, actor.organizationId, facs.map((x) => x.id), f);
  return { org, facs, allowed, overtime, period, m, start: zonedToUtc(period.from, "00:00", org.defaultTimezone), end: zonedToUtc(addDaysStr(period.to, 1), "00:00", org.defaultTimezone) };
}

export interface FacilityReportRow {
  id: string;
  code: string;
  name: string;
  budgetHours: number;
  requiredHours: number;
  scheduledHours: number;
  clockedHours: number;
  /** Clocked hours of the budgeted (nursing) job types only, comparable with budgetHours. */
  nursingClockedHours: number;
  /** Agency (Clipboard) hours, already included in the clocked hours. */
  agencyHours: number;
  /** Hours per patient day for each nursing job type (keyed by job type id; see hppdJobs). */
  hppdByJob: Record<string, number | null>;
  residentDays: number;
  censusDays: number;
  avgCensus: number | null;
  nursingHppd: number | null;
  totalHppd: number | null;
  approvedHours: number;
  requiredSlots: number;
  filledSlots: number;
  fillRate: number | null;
  scheduledVsBudget: number | null;
  clockedVsScheduled: number | null;
  overtimeHours: number;
  poolHours: number;
  listingsPublished: number;
  listingsFilled: number;
  medianHoursToFill: number | null;
  callouts: number;
  calloutsCovered: number;
  medianMinutesToCover: number | null;
}

/** The whole report: one call computes everything the page and the exports use. */
export async function laborReport(db: Db, actor: Actor, filter: ReportFilter = {}, now = new Date()) {
  const ctx = await context(db, actor, filter, now);
  const { facs, period, start, end, org, overtime, m } = ctx;
  const ids = facs.map((x) => x.id);
  const empty = ids.length === 0;
  const days = dates(period.from, period.to).filter(m.date);

  // ---- Budget (templates in force on each date)
  const budgetRows = empty
    ? []
    : await db
        .select({ facilityId: staffingBudgetTemplates.facilityId, departmentId: staffingBudgetTemplates.departmentId, positionId: staffingBudgetRequirements.positionId, from: staffingBudgetTemplates.effectiveFrom, to: staffingBudgetTemplates.effectiveTo, dow: staffingBudgetRequirements.dayOfWeek, count: staffingBudgetRequirements.requiredCount, start: shiftTemplates.startTime, end: shiftTemplates.endTime, brk: shiftTemplates.unpaidBreakMinutes })
        .from(staffingBudgetRequirements)
        .innerJoin(staffingBudgetTemplates, eq(staffingBudgetTemplates.id, staffingBudgetRequirements.templateId))
        .innerJoin(shiftTemplates, eq(shiftTemplates.id, staffingBudgetRequirements.shiftTemplateId))
        .where(and(inArray(staffingBudgetTemplates.facilityId, ids), eq(staffingBudgetTemplates.isActive, true), or(isNull(staffingBudgetTemplates.effectiveTo), gte(staffingBudgetTemplates.effectiveTo, period.from))));
  // Days before a building's first budget use that first budget (same rule as Daily labor): the
  // budget is a standing weekly template, so a recent (re-)import must not zero the earlier days.
  const firstFrom = new Map<string, string>();
  for (const b of budgetRows) if (!firstFrom.has(b.facilityId) || b.from < firstFrom.get(b.facilityId)!) firstFrom.set(b.facilityId, b.from);
  const budget = new Map<string, number>();
  for (const d of days) {
    const dow = dayOfWeek(d);
    for (const b of budgetRows) {
      const first = firstFrom.get(b.facilityId)!;
      const inForce = d < first ? b.from === first : b.from <= d && (!b.to || b.to >= d);
      if (b.dow === dow && inForce && m.jobId(b.positionId) && m.deptId(b.departmentId)) budget.set(b.facilityId, (budget.get(b.facilityId) ?? 0) + b.count * paidHours(b.start, b.end, b.brk));
    }
  }

  // ---- Shifts and coverage
  const shiftRowsAll = empty
    ? []
    : await db
        .select({
          id: shifts.id,
          facilityId: shifts.facilityId,
          positionId: shifts.positionId,
          departmentId: shifts.departmentId,
          workDate: shifts.workDate,
          startsAt: shifts.startsAt,
          endsAt: shifts.endsAt,
          positionCode: positions.code,
          required: shifts.requiredCount,
          paid: shifts.paidHours,
          source: shifts.source,
          filled: sql<number>`(select count(*)::int from ${shiftAssignments} sa where sa.shift_id = ${shifts.id} and sa.status in ('assigned','completed'))`,
          poolFilled: sql<number>`(select count(*)::int from ${shiftAssignments} sa join ${employees} e on e.id = sa.employee_id where sa.shift_id = ${shifts.id} and sa.status in ('assigned','completed') and e.is_regional_pool)`,
        })
        .from(shifts)
        .innerJoin(positions, eq(positions.id, shifts.positionId))
        .where(and(inArray(shifts.facilityId, ids), eq(shifts.status, "active"), gte(shifts.workDate, period.from), lte(shifts.workDate, period.to)))
        .orderBy(asc(shifts.startsAt), asc(positions.code));
  const shiftRows = shiftRowsAll.filter((s) => m.date(s.workDate) && m.jobId(s.positionId) && m.deptId(s.departmentId));

  // ---- Clocked hours (per facility, day, person, job and department, then filtered)
  const tkDaysAll = empty
    ? []
    : await db
        .select({ facilityId: timekeepingRecords.facilityId, workDate: timekeepingRecords.workDate, employeeId: timekeepingRecords.employeeId, job: timekeepingRecords.externalJob, dept: timekeepingRecords.externalDepartment, homeDept: employees.homeDepartmentId, hours: sql<number>`coalesce(sum(${timekeepingRecords.hours}), 0)::float`, approved: sql<number>`coalesce(sum(${timekeepingRecords.hours}) filter (where ${timekeepingRecords.approved}), 0)::float` })
        .from(timekeepingRecords)
        .leftJoin(employees, eq(employees.id, timekeepingRecords.employeeId))
        .where(and(inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, period.from), lte(timekeepingRecords.workDate, period.to)))
        .groupBy(timekeepingRecords.facilityId, timekeepingRecords.workDate, timekeepingRecords.employeeId, timekeepingRecords.externalJob, timekeepingRecords.externalDepartment, employees.homeDepartmentId);
  // Agency shifts (Clipboard) count as clocked hours under their job type (no person record).
  const agencyRows = empty ? [] : await agencyShiftsFor(db, actor.organizationId, ids, period.from, period.to);
  const posCode = new Map((await db.select({ id: positions.id, code: positions.code }).from(positions).where(eq(positions.organizationId, actor.organizationId))).map((p) => [p.id, p.code]));
  for (const a of agencyRows) tkDaysAll.push({ facilityId: a.facilityId, workDate: a.workDate, employeeId: null, job: (a.positionId && posCode.get(a.positionId)) || a.role, dept: null, homeDept: null, hours: a.hours, approved: a.hours, agency: true } as (typeof tkDaysAll)[number]);
  const tkEmpIds = [...new Set(tkDaysAll.map((t) => t.employeeId).filter((x): x is string => !!x))];
  const empJobs = new Map<string, string[]>();
  if (tkEmpIds.length)
    for (const r of await db.select({ e: employeePositions.employeeId, p: employeePositions.positionId }).from(employeePositions).where(inArray(employeePositions.employeeId, tkEmpIds))) empJobs.set(r.e, [...(empJobs.get(r.e) ?? []), r.p]);
  const isAgency = (t: object) => "agency" in t;
  // Agency rows have no department; a department filter leaves them out, an employee filter too.
  const tkDays = tkDaysAll.filter((t) => m.date(t.workDate) && m.punchJob(t.job, t.employeeId ? empJobs.get(t.employeeId) : []) && (isAgency(t) ? !filter.departments?.length && !filter.employeeId : (t.dept ? m.dept(t.dept) : m.deptId(t.homeDept)) && m.employee(t.employeeId)));
  const agencyBy = new Map<string, number>();
  for (const t of tkDays) if (isAgency(t)) agencyBy.set(t.facilityId!, (agencyBy.get(t.facilityId!) ?? 0) + t.hours);
  const tkBy = new Map<string, { hours: number; approved: number }>();
  for (const t of tkDays) {
    const x = tkBy.get(t.facilityId!) ?? { hours: 0, approved: 0 };
    x.hours += t.hours;
    x.approved += t.approved;
    tkBy.set(t.facilityId!, x);
  }
  const tk = [...tkBy].map(([facilityId, v]) => ({ facilityId, ...v }));

  // ---- Hours per patient day (only days that have a census)
  const census = empty ? [] : (await censusFor(db, actor.organizationId, ids, period.from, period.to)).filter((c) => m.date(c.date));
  const nursing = empty ? { ids: new Set<string>(), names: new Set<string>(), byName: new Map<string, string>(), list: [] as { id: string; code: string; name: string }[] } : await nursingJobTypes(db, actor.organizationId, ids);
  const isNursing = (t: { job: string | null; employeeId: string | null }) => (t.job ? nursing.names.has(t.job.trim().toLowerCase()) : !!t.employeeId && (empJobs.get(t.employeeId) ?? []).some((p) => nursing.ids.has(p)));
  const nursingClocked = new Map<string, number>();
  for (const t of tkDays) if (isNursing(t)) nursingClocked.set(t.facilityId!, (nursingClocked.get(t.facilityId!) ?? 0) + t.hours);
  // Which nursing job type a punch counts as (its AOD title, else the person's nursing job type).
  const nursingJobOf = (t: { job: string | null; employeeId: string | null }) =>
    t.job ? nursing.byName.get(t.job.trim().toLowerCase()) : t.employeeId ? (empJobs.get(t.employeeId) ?? []).find((p) => nursing.ids.has(p)) : undefined;
  const ppd = new Map<string, { residentDays: number; censusDays: number; nursingHours: number; totalHours: number; byJob: Map<string, number> }>();
  const hppdJobIds = new Set<string>();
  for (const f of facs) {
    const days = new Map(census.filter((c) => c.facilityId === f.id).map((c) => [c.date, c.residents]));
    const hrs = tkDays.filter((t) => t.facilityId === f.id && days.has(t.workDate));
    const byJob = new Map<string, number>();
    for (const t of hrs) {
      const j = nursingJobOf(t);
      if (!j) continue;
      byJob.set(j, (byJob.get(j) ?? 0) + t.hours);
      if (t.hours > 0) hppdJobIds.add(j);
    }
    ppd.set(f.id, { residentDays: [...days.values()].reduce((a, b) => a + b, 0), censusDays: days.size, nursingHours: hrs.filter(isNursing).reduce((a, t) => a + t.hours, 0), totalHours: hrs.reduce((a, t) => a + t.hours, 0), byJob });
  }
  const hppd = (hours: number, residentDays: number) => (residentDays ? Math.round((hours / residentDays) * 100) / 100 : null);
  // One column per nursing job type that has hours (e.g. CNA, LPN, RN), in a stable order.
  const hppdJobs = nursing.list.filter((p) => hppdJobIds.has(p.id)).map((p) => ({ id: p.id, code: p.code, name: p.name }));

  // ---- Overtime estimate: each workweek touching the period, every person who worked in scope
  const threshold = overtime?.weeklyThresholdHours ? Number(overtime.weeklyThresholdHours) : null;
  const appliesTo = overtime?.appliesToEmploymentTypes ?? [];
  const weekStarts = [...new Set(days.map((d) => weekStartOf(d, overtime?.workweekStartDay ?? 0)))];
  const otRows: { employeeId: string; name: string; employeeNumber: string | null; weekStart: string; hours: number; overtime: number; byFacility: Record<string, number> }[] = [];
  const otByFacility = new Map<string, number>();
  if (!empty && threshold !== null) {
    const people = await db
      .selectDistinct({ id: shiftAssignments.employeeId })
      .from(shiftAssignments)
      .where(and(inArray(shiftAssignments.facilityId, ids), inArray(shiftAssignments.status, ["assigned", "completed"]), lt(shiftAssignments.startsAt, end), gte(shiftAssignments.endsAt, start)));
    const clocked = await db.selectDistinct({ id: timekeepingRecords.employeeId }).from(timekeepingRecords).where(and(inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, period.from), lte(timekeepingRecords.workDate, period.to)));
    let empIds = [...new Set([...people.map((p) => p.id), ...clocked.map((c) => c.id).filter((x): x is string => !!x)])];
    // With day/job/department filters, overtime covers the people whose hours are in the filter
    // (overtime itself is always the whole workweek).
    if (m.active) {
      const inFilter = new Set([...tkDays.map((t) => t.employeeId), ...(await assignedPeople(db, shiftRows.map((x) => x.id)))].filter((x): x is string => !!x));
      empIds = empIds.filter((id) => inFilter.has(id));
    }
    const emps = empIds.length ? await db.select({ id: employees.id, first: employees.firstName, last: employees.lastName, num: employees.employeeNumber, type: employees.employmentType }).from(employees).where(inArray(employees.id, empIds)) : [];
    const eligible = emps.filter((e) => !appliesTo.length || appliesTo.includes(e.type));
    for (const ws of weekStarts) {
      const week: WeekWindow = { startDate: ws, timeZone: org.defaultTimezone, start: zonedToUtc(ws, "00:00", org.defaultTimezone), end: zonedToUtc(addDaysStr(ws, 7), "00:00", org.defaultTimezone) };
      const hrs = await weeklyHours(db, eligible.map((e) => e.id), week, now);
      for (const e of eligible) {
        const h = hrs.get(e.id)!;
        const ot = h.projected - threshold;
        if (ot <= 0.05) continue;
        // Split by where the person worked that week (clocked where known, else scheduled).
        const weights: Record<string, number> = {};
        for (const [fid, v] of Object.entries(h.byFacility)) weights[fid] = Math.max(v.actual, v.scheduled);
        const total = Object.values(weights).reduce((s, x) => s + x, 0) || 1;
        const byFacility: Record<string, number> = {};
        for (const [fid, w] of Object.entries(weights)) {
          byFacility[fid] = (ot * w) / total;
          if (ids.includes(fid)) otByFacility.set(fid, (otByFacility.get(fid) ?? 0) + byFacility[fid]);
        }
        otRows.push({ employeeId: e.id, name: `${e.first} ${e.last}`, employeeNumber: e.num, weekStart: ws, hours: r1(h.projected), overtime: r1(ot), byFacility });
      }
    }
  }

  // ---- Marketplace: published in the period, and pick-ups approved in the period
  const listingsAll = empty
    ? []
    : await db
        .select({ id: marketplaceListings.id, facilityId: marketplaceListings.facilityId, status: marketplaceListings.status, publishAt: marketplaceListings.publishAt, shiftStart: shifts.startsAt, positionCode: positions.code, positionId: shifts.positionId, departmentId: shifts.departmentId, workDate: shifts.workDate })
        .from(marketplaceListings)
        .innerJoin(shifts, eq(shifts.id, marketplaceListings.shiftId))
        .innerJoin(positions, eq(positions.id, shifts.positionId))
        .where(and(inArray(marketplaceListings.facilityId, ids), gte(marketplaceListings.publishAt, start), lt(marketplaceListings.publishAt, end)));
  const fillsAll = empty
    ? []
    : await db
        .select({ facilityId: marketplaceListings.facilityId, publishAt: marketplaceListings.publishAt, decidedAt: shiftClaims.decidedAt, positionId: shifts.positionId, departmentId: shifts.departmentId, workDate: shifts.workDate, employeeId: shiftClaims.employeeId })
        .from(shiftClaims)
        .innerJoin(marketplaceListings, eq(marketplaceListings.id, shiftClaims.listingId))
        .innerJoin(shifts, eq(shifts.id, marketplaceListings.shiftId))
        .where(and(inArray(marketplaceListings.facilityId, ids), inArray(shiftClaims.status, ["approved", "auto_approved"]), gte(shiftClaims.decidedAt, start), lt(shiftClaims.decidedAt, end)));

  // ---- Callouts reported in the period
  const cosAll = empty
    ? []
    : await db
        .select({ id: callouts.id, facilityId: callouts.facilityId, status: callouts.status, createdAt: callouts.createdAt, resolvedAt: callouts.resolvedAt, escalationLevel: callouts.escalationLevel, reason: callouts.reason, startsAt: shifts.startsAt, positionCode: positions.code, first: employees.firstName, last: employees.lastName, positionId: shifts.positionId, departmentId: shifts.departmentId, workDate: shifts.workDate, employeeId: shiftAssignments.employeeId })
        .from(callouts)
        .innerJoin(shiftAssignments, eq(shiftAssignments.id, callouts.assignmentId))
        .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
        .innerJoin(positions, eq(positions.id, shifts.positionId))
        .innerJoin(employees, eq(employees.id, shiftAssignments.employeeId))
        .where(and(inArray(callouts.facilityId, ids), gte(callouts.createdAt, start), lt(callouts.createdAt, end)));

  const shiftOk = (x: { positionId: string; departmentId: string | null; workDate: string }) => m.date(x.workDate) && m.jobId(x.positionId) && m.deptId(x.departmentId);
  const listings = listingsAll.filter(shiftOk);
  const fills = fillsAll.filter((x) => shiftOk(x) && m.employee(x.employeeId));
  const cos = cosAll.filter((x) => shiftOk(x) && m.employee(x.employeeId));

  const rows: FacilityReportRow[] = facs.map((f) => {
    const sh = shiftRows.filter((s) => s.facilityId === f.id);
    const requiredHours = sh.reduce((s, x) => s + x.required * Number(x.paid), 0);
    const scheduledHours = sh.reduce((s, x) => s + Math.min(x.filled, x.required) * Number(x.paid), 0);
    const requiredSlots = sh.reduce((s, x) => s + x.required, 0);
    const filledSlots = sh.reduce((s, x) => s + Math.min(x.filled, x.required), 0);
    const t = tk.find((x) => x.facilityId === f.id);
    const ls = listings.filter((l) => l.facilityId === f.id);
    const fl = fills.filter((x) => x.facilityId === f.id && x.decidedAt);
    const co = cos.filter((c) => c.facilityId === f.id);
    const covered = co.filter((c) => c.status === "covered");
    const b = budget.get(f.id) ?? 0;
    return {
      id: f.id,
      code: f.code,
      name: f.name,
      budgetHours: r1(b),
      requiredHours: r1(requiredHours),
      scheduledHours: r1(scheduledHours),
      clockedHours: r1(t?.hours ?? 0),
      nursingClockedHours: r1(nursingClocked.get(f.id) ?? 0),
      agencyHours: r1(agencyBy.get(f.id) ?? 0),
      approvedHours: r1(t?.approved ?? 0),
      residentDays: ppd.get(f.id)?.residentDays ?? 0,
      censusDays: ppd.get(f.id)?.censusDays ?? 0,
      avgCensus: ppd.get(f.id)?.censusDays ? r1(ppd.get(f.id)!.residentDays / ppd.get(f.id)!.censusDays) : null,
      nursingHppd: ppd.get(f.id)?.residentDays ? Math.round((ppd.get(f.id)!.nursingHours / ppd.get(f.id)!.residentDays) * 100) / 100 : null,
      totalHppd: ppd.get(f.id)?.residentDays ? Math.round((ppd.get(f.id)!.totalHours / ppd.get(f.id)!.residentDays) * 100) / 100 : null,
      hppdByJob: Object.fromEntries(hppdJobs.map((j) => [j.id, hppd(ppd.get(f.id)?.byJob.get(j.id) ?? 0, ppd.get(f.id)?.residentDays ?? 0)])) as Record<string, number | null>,
      requiredSlots,
      filledSlots,
      fillRate: pct(filledSlots, requiredSlots),
      // Ratios only where a schedule exists for the period; otherwise "no schedule", not 0%.
      scheduledVsBudget: requiredSlots ? pct(scheduledHours, b) : null,
      clockedVsScheduled: scheduledHours ? pct(t?.hours ?? 0, scheduledHours) : null,
      overtimeHours: r1(otByFacility.get(f.id) ?? 0),
      poolHours: r1(sh.reduce((s, x) => s + x.poolFilled * Number(x.paid), 0)),
      listingsPublished: ls.length,
      listingsFilled: ls.filter((l) => l.status === "filled").length,
      medianHoursToFill: (() => {
        const m = median(fl.map((x) => (x.decidedAt!.getTime() - x.publishAt.getTime()) / 3_600_000).filter((x) => x >= 0));
        return m === null ? null : r1(m);
      })(),
      callouts: co.length,
      calloutsCovered: covered.length,
      medianMinutesToCover: (() => {
        const m = median(covered.filter((c) => c.resolvedAt).map((c) => (c.resolvedAt!.getTime() - c.createdAt.getTime()) / 60_000));
        return m === null ? null : Math.round(m);
      })(),
    };
  });

  const sum = (k: keyof FacilityReportRow, only?: (r: FacilityReportRow) => boolean) => rows.filter((r) => !only || only(r)).reduce((s, r) => s + ((r[k] as number) ?? 0), 0);
  const scheduledFacilities = (r: FacilityReportRow) => r.requiredSlots > 0;
  const allFills = fills.filter((x) => x.decidedAt).map((x) => (x.decidedAt!.getTime() - x.publishAt.getTime()) / 3_600_000).filter((x) => x >= 0);
  const allCovered = cos.filter((c) => c.status === "covered" && c.resolvedAt).map((c) => (c.resolvedAt!.getTime() - c.createdAt.getTime()) / 60_000);
  const totals = {
    budgetHours: r1(sum("budgetHours")),
    requiredHours: r1(sum("requiredHours")),
    scheduledHours: r1(sum("scheduledHours")),
    clockedHours: r1(sum("clockedHours")),
    nursingClockedHours: r1(sum("nursingClockedHours")),
    agencyHours: r1(sum("agencyHours")),
    approvedHours: r1(sum("approvedHours")),
    residentDays: sum("residentDays"),
    nursingHppd: (() => {
      const rd = [...ppd.values()].reduce((a, v) => a + v.residentDays, 0);
      return rd ? Math.round(([...ppd.values()].reduce((a, v) => a + v.nursingHours, 0) / rd) * 100) / 100 : null;
    })(),
    totalHppd: (() => {
      const rd = [...ppd.values()].reduce((a, v) => a + v.residentDays, 0);
      return rd ? Math.round(([...ppd.values()].reduce((a, v) => a + v.totalHours, 0) / rd) * 100) / 100 : null;
    })(),
    hppdByJob: (() => {
      const rd = [...ppd.values()].reduce((a, v) => a + v.residentDays, 0);
      return Object.fromEntries(hppdJobs.map((j) => [j.id, hppd([...ppd.values()].reduce((a, v) => a + (v.byJob.get(j.id) ?? 0), 0), rd)])) as Record<string, number | null>;
    })(),
    requiredSlots: sum("requiredSlots"),
    filledSlots: sum("filledSlots"),
    fillRate: pct(sum("filledSlots"), sum("requiredSlots")),
    // Compare like with like: only facilities that have a schedule for the period.
    scheduledVsBudget: pct(sum("scheduledHours"), sum("budgetHours", scheduledFacilities)),
    budgetHoursScheduledFacilities: r1(sum("budgetHours", scheduledFacilities)),
    clockedVsScheduled: pct(sum("clockedHours", (r) => r.scheduledHours > 0), sum("scheduledHours")),
    clockedHoursScheduledFacilities: r1(sum("clockedHours", (r) => r.scheduledHours > 0)),
    facilitiesScheduled: rows.filter(scheduledFacilities).length,
    facilitiesTotal: rows.length,
    overtimeHours: r1(sum("overtimeHours")),
    overtimePeople: new Set(otRows.filter((o) => Object.keys(o.byFacility).some((f) => ids.includes(f))).map((o) => o.employeeId)).size,
    poolHours: r1(sum("poolHours")),
    listingsPublished: sum("listingsPublished"),
    listingsFilled: sum("listingsFilled"),
    medianHoursToFill: (() => {
      const m = median(allFills);
      return m === null ? null : r1(m);
    })(),
    callouts: sum("callouts"),
    calloutsCovered: sum("calloutsCovered"),
    medianMinutesToCover: (() => {
      const m = median(allCovered);
      return m === null ? null : Math.round(m);
    })(),
  };

  return {
    period,
    facilities: rows,
    totals,
    overtime: otRows
      .filter((o) => Object.keys(o.byFacility).some((f) => ids.includes(f)))
      .sort((a, b) => b.overtime - a.overtime)
      .map((o) => ({ ...o, facilities: Object.keys(o.byFacility).map((fid) => ctx.allowed.find((x) => x.id === fid)?.code ?? "Other").join(", ") })),
    overtimeThreshold: threshold,
    hppdJobs,
    rulesConfirmed: !!overtime?.confirmedAt,
    timekeepingAvailable: tk.length > 0,
    detail: {
      shifts: shiftRows.map((s) => ({ ...s, facility: facs.find((x) => x.id === s.facilityId)!, paid: Number(s.paid) })),
      listings: listings.map((l) => ({ ...l, facility: facs.find((x) => x.id === l.facilityId)! })),
      callouts: cos.map((c) => ({ ...c, facility: facs.find((x) => x.id === c.facilityId)! })),
    },
    scope: { facilities: ctx.allowed.map((x) => ({ id: x.id, code: x.code, name: x.name })), selected: filter.facilityId ?? null },
    filtered: m.active,
    departmentFilterSkipsBudget: !!filter.departments?.length && budgetRows.some((b) => !b.departmentId),
    timeZone: org.defaultTimezone,
  };
}

export type LaborReport = Awaited<ReturnType<typeof laborReport>>;

async function assignedPeople(db: Db, shiftIds: string[]) {
  const out: string[] = [];
  for (let i = 0; i < shiftIds.length; i += 1000) {
    const part = shiftIds.slice(i, i + 1000);
    for (const r of await db.selectDistinct({ id: shiftAssignments.employeeId }).from(shiftAssignments).where(and(inArray(shiftAssignments.shiftId, part), inArray(shiftAssignments.status, ["assigned", "completed"])))) out.push(r.id);
  }
  return out;
}

/** This week at a glance, for the Overview page (same definitions as the report). */
export async function weekAtAGlance(db: Db, actor: Actor, now = new Date()) {
  if (facilityScope(actor, "reports.view") !== "all" && !(facilityScope(actor, "reports.view") as string[]).length) return null;
  const r = await laborReport(db, actor, { preset: "this_week" }, now);
  return { period: r.period, totals: r.totals, overtimeThreshold: r.overtimeThreshold };
}

/** Job types counted as nursing for HPPD: those scheduled at these facilities (staffing numbers > 0) plus any that also fill them. */
export async function nursingJobTypes(db: Db, organizationId: string, facilityIds: string[]) {
  const budgeted = await db
    .selectDistinct({ id: staffingBudgetRequirements.positionId })
    .from(staffingBudgetRequirements)
    .innerJoin(staffingBudgetTemplates, eq(staffingBudgetTemplates.id, staffingBudgetRequirements.templateId))
    .where(and(inArray(staffingBudgetTemplates.facilityId, facilityIds), eq(staffingBudgetTemplates.isActive, true), sql`${staffingBudgetRequirements.requiredCount} > 0`));
  const core = new Set(budgeted.map((b) => b.id));
  const all = await db.select({ id: positions.id, code: positions.code, name: positions.name, alsoFills: positions.alsoFills }).from(positions).where(eq(positions.organizationId, organizationId));
  const ids = new Set(all.filter((p) => core.has(p.id) || (p.alsoFills ?? []).some((x) => core.has(x))).map((p) => p.id));
  const list = all.filter((p) => ids.has(p.id)).sort((a, b) => a.code.localeCompare(b.code));
  const names = new Set(list.flatMap((p) => [p.code.trim().toLowerCase(), p.name.trim().toLowerCase()]));
  // AOD title -> job type (code first, then name), like the report filters.
  const byName = new Map<string, string>();
  for (const p of list) byName.set(p.code.trim().toLowerCase(), p.id);
  for (const p of list) if (!byName.has(p.name.trim().toLowerCase())) byName.set(p.name.trim().toLowerCase(), p.id);
  return { ids, names, byName, list };
}
