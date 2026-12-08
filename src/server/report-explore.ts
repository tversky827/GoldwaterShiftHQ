/**
 * Explore (owner, 2026-12-08): every hour behind the reports, sliced any way and drillable down to
 * the individual punches and shifts. Same scope (`reports.view`), period and filters as the other
 * tabs (see report-filters.ts).
 *
 *   Budget h     staffing budget lines in force on each day (count x paid hours of the shift)
 *   Scheduled h  people assigned to shifts (paid hours of the shift)
 *   Open h       openings nobody fills yet (required - assigned) x paid hours
 *   Clocked h    worked hours from Attendance on Demand punches
 *   HPPD         clocked hours on days with a census / residents in house summed over those days.
 *                Grouped by building or by time, each group uses its own building-days; grouped by
 *                job, department or person, it uses every building-day in the filter.
 *
 * Budget and shifts have no person or punch-level department, so grouped by person they show only
 * scheduled and clocked hours.
 */
import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import type { Db } from "@/db";
import { departments, employeePositions, employees, positions, shiftAssignments, shifts, shiftTemplates, staffingBudgetRequirements, staffingBudgetTemplates, timekeepingRecords } from "@/db/schema";
import { addDaysStr, dayOfWeek, weekStartOf } from "@/lib/tz";
import { censusFor } from "./census";
import { paidHours } from "./facilities";
import { WEEKDAY_NAMES } from "./report-filters";
import { context, type ReportFilter } from "./reports";

export const EXPLORE_DIMS = ["facility", "job", "department", "employee", "date", "week", "month", "weekday", "shift"] as const;
export type ExploreDim = (typeof EXPLORE_DIMS)[number];
export const DIM_LABELS: Record<ExploreDim, string> = { facility: "Building", job: "Job type", department: "Department", employee: "Person", date: "Day", week: "Week", month: "Month", weekday: "Day of week", shift: "Shift" };
/** Drill order: clicking a row filters to it and opens the next level. */
const DRILL: ExploreDim[] = ["facility", "job", "department", "employee", "date"];

interface Fact {
  kind: "budget" | "scheduled" | "open" | "clocked";
  facilityId: string;
  date: string;
  jobId: string | null;
  jobLabel: string;
  dept: string | null;
  employeeId: string | null;
  employee: string | null;
  shift: string | null;
  hours: number;
  /** Clocked on a building-day that has a census (counts toward HPPD). */
  censusDay?: boolean;
}

export interface ExploreRow {
  key: string;
  label: string;
  sub?: string;
  /** Filter to apply when drilling into this row. */
  drill: Record<string, string>;
  budget: number;
  scheduled: number;
  open: number;
  clocked: number;
  people: number;
  punches: number;
  residentDays: number;
  hppd: number | null;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const monthKey = (d: string) => d.slice(0, 7);
const monthLabel = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const name = (e: { first: string | null; last: string | null; preferred: string | null }) => `${e.preferred ?? e.first ?? ""} ${e.last ?? ""}`.trim() || "Unknown";

export function nextDim(by: ExploreDim, filter: ReportFilter): ExploreDim | "records" {
  const used = new Set<ExploreDim>([by]);
  if (filter.facilityIds?.length === 1 || filter.facilityId) used.add("facility");
  if (filter.jobs?.length) used.add("job");
  if (filter.departments?.length) used.add("department");
  if (filter.employeeId) used.add("employee");
  if (filter.preset === "custom" && filter.from && filter.from === filter.to) used.add("date");
  if (["date", "week", "month", "weekday", "shift"].includes(by)) return "records";
  return DRILL.find((d) => !used.has(d)) ?? "records";
}

async function facts(db: Db, actor: Parameters<typeof context>[1], filter: ReportFilter, now: Date) {
  const ctx = await context(db, actor, filter, now);
  const { facs, period, m } = ctx;
  const ids = facs.map((f) => f.id);
  const out: Fact[] = [];
  if (!ids.length) return { ctx, facts: out, punches: [], assignments: [], residentDays: new Map<string, number>() };
  const jobLabel = (id: string | null) => (id ? (m.posById.get(id)?.code ?? "?") : "Unknown");
  const deptName = new Map((await db.select({ id: departments.id, name: departments.name }).from(departments).where(inArray(departments.facilityId, ids))).map((d) => [d.id, d.name]));

  // Budget
  if (!filter.employeeId) {
    const budgetRows = await db
      .select({ facilityId: staffingBudgetTemplates.facilityId, departmentId: staffingBudgetTemplates.departmentId, positionId: staffingBudgetRequirements.positionId, from: staffingBudgetTemplates.effectiveFrom, to: staffingBudgetTemplates.effectiveTo, dow: staffingBudgetRequirements.dayOfWeek, count: staffingBudgetRequirements.requiredCount, shift: shiftTemplates.name, start: shiftTemplates.startTime, end: shiftTemplates.endTime, brk: shiftTemplates.unpaidBreakMinutes })
      .from(staffingBudgetRequirements)
      .innerJoin(staffingBudgetTemplates, eq(staffingBudgetTemplates.id, staffingBudgetRequirements.templateId))
      .innerJoin(shiftTemplates, eq(shiftTemplates.id, staffingBudgetRequirements.shiftTemplateId))
      .where(and(inArray(staffingBudgetTemplates.facilityId, ids), eq(staffingBudgetTemplates.isActive, true), lte(staffingBudgetTemplates.effectiveFrom, period.to), or(isNull(staffingBudgetTemplates.effectiveTo), gte(staffingBudgetTemplates.effectiveTo, period.from))));
    const lines = budgetRows.filter((b) => b.count > 0 && m.jobId(b.positionId) && m.deptId(b.departmentId));
    for (let d = period.from; d <= period.to; d = addDaysStr(d, 1)) {
      if (!m.date(d)) continue;
      const dow = dayOfWeek(d);
      for (const b of lines)
        if (b.dow === dow && b.from <= d && (!b.to || b.to >= d))
          out.push({ kind: "budget", facilityId: b.facilityId, date: d, jobId: b.positionId, jobLabel: jobLabel(b.positionId), dept: b.departmentId ? (deptName.get(b.departmentId) ?? null) : null, employeeId: null, employee: null, shift: b.shift, hours: b.count * paidHours(b.start, b.end, b.brk) });
    }
  }

  // Shifts: assigned people and open openings
  const shiftRows = (
    await db
      .select({ id: shifts.id, facilityId: shifts.facilityId, date: shifts.workDate, positionId: shifts.positionId, departmentId: shifts.departmentId, required: shifts.requiredCount, paid: shifts.paidHours, shift: shiftTemplates.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt })
      .from(shifts)
      .leftJoin(shiftTemplates, eq(shiftTemplates.id, shifts.shiftTemplateId))
      .where(and(inArray(shifts.facilityId, ids), eq(shifts.status, "active"), gte(shifts.workDate, period.from), lte(shifts.workDate, period.to)))
  ).filter((s) => m.date(s.date) && m.jobId(s.positionId) && m.deptId(s.departmentId));
  const shiftById = new Map(shiftRows.map((s) => [s.id, s]));
  const asgRows: { id: string; shiftId: string; employeeId: string; first: string | null; last: string | null; preferred: string | null; status: string }[] = [];
  for (let i = 0; i < shiftRows.length; i += 1000) {
    const part = shiftRows.slice(i, i + 1000).map((s) => s.id);
    asgRows.push(
      ...(await db
        .select({ id: shiftAssignments.id, shiftId: shiftAssignments.shiftId, employeeId: shiftAssignments.employeeId, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName, status: shiftAssignments.status })
        .from(shiftAssignments)
        .innerJoin(employees, eq(employees.id, shiftAssignments.employeeId))
        .where(and(inArray(shiftAssignments.shiftId, part), inArray(shiftAssignments.status, ["assigned", "completed"])))),
    );
  }
  const filled = new Map<string, number>();
  for (const a of asgRows) filled.set(a.shiftId, (filled.get(a.shiftId) ?? 0) + 1);
  for (const s of shiftRows) {
    const base = { facilityId: s.facilityId, date: s.date, jobId: s.positionId, jobLabel: jobLabel(s.positionId), dept: s.departmentId ? (deptName.get(s.departmentId) ?? null) : null, shift: s.shift ?? "Extra shift" };
    const open = Math.max(0, s.required - (filled.get(s.id) ?? 0));
    if (open && !filter.employeeId) out.push({ ...base, kind: "open", employeeId: null, employee: null, hours: open * Number(s.paid) });
  }
  const assignments = asgRows
    .filter((a) => m.employee(a.employeeId))
    .map((a) => {
      const s = shiftById.get(a.shiftId)!;
      return { id: a.id, facilityId: s.facilityId, date: s.date, job: jobLabel(s.positionId), jobId: s.positionId, dept: s.departmentId ? (deptName.get(s.departmentId) ?? null) : null, employeeId: a.employeeId, employee: name(a), shift: s.shift ?? "Extra shift", startsAt: s.startsAt, endsAt: s.endsAt, hours: Number(s.paid) };
    });
  for (const a of assignments) out.push({ kind: "scheduled", facilityId: a.facilityId, date: a.date, jobId: a.jobId, jobLabel: a.job, dept: a.dept, employeeId: a.employeeId, employee: a.employee, shift: a.shift, hours: a.hours });

  // Punches
  const tk = await db
    .select({ id: timekeepingRecords.id, facilityId: timekeepingRecords.facilityId, date: timekeepingRecords.workDate, employeeId: timekeepingRecords.employeeId, key: timekeepingRecords.externalEmployeeKey, job: timekeepingRecords.externalJob, dept: timekeepingRecords.externalDepartment, homeDept: employees.homeDepartmentId, punchIn: timekeepingRecords.punchIn, punchOut: timekeepingRecords.punchOut, hours: timekeepingRecords.hours, approved: timekeepingRecords.approved, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName })
    .from(timekeepingRecords)
    .leftJoin(employees, eq(employees.id, timekeepingRecords.employeeId))
    .where(and(inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, period.from), lte(timekeepingRecords.workDate, period.to)))
    .orderBy(asc(timekeepingRecords.punchIn));
  const empIds = [...new Set(tk.map((t) => t.employeeId).filter((x): x is string => !!x))];
  const empJobs = new Map<string, string[]>();
  for (let i = 0; i < empIds.length; i += 1000)
    for (const r of await db.select({ e: employeePositions.employeeId, p: employeePositions.positionId, primary: employeePositions.isPrimary }).from(employeePositions).where(inArray(employeePositions.employeeId, empIds.slice(i, i + 1000))))
      empJobs.set(r.e, r.primary ? [r.p, ...(empJobs.get(r.e) ?? [])] : [...(empJobs.get(r.e) ?? []), r.p]);
  const census = (await censusFor(db, actor.organizationId, ids, period.from, period.to)).filter((c) => m.date(c.date));
  const residentDays = new Map(census.map((c) => [`${c.facilityId}|${c.date}`, c.residents]));
  const punches = tk
    .filter((t) => m.date(t.date) && m.punchJob(t.job, t.employeeId ? empJobs.get(t.employeeId) : []) && (t.dept ? m.dept(t.dept) : m.deptId(t.homeDept)) && m.employee(t.employeeId))
    .map((t) => {
      const pos = m.positionForTitle(t.job) ?? (t.employeeId && !t.job ? m.posById.get(empJobs.get(t.employeeId)?.[0] ?? "") : undefined);
      return {
        id: t.id,
        facilityId: t.facilityId!,
        date: t.date,
        jobId: pos?.id ?? null,
        job: t.job ?? pos?.code ?? "Unknown",
        dept: t.dept ?? (t.homeDept ? (deptName.get(t.homeDept) ?? null) : null),
        employeeId: t.employeeId,
        employee: t.employeeId ? name(t) : `Not matched (#${t.key ?? "?"})`,
        punchIn: t.punchIn,
        punchOut: t.punchOut,
        hours: t.hours === null ? null : Number(t.hours),
        approved: t.approved,
      };
    });
  for (const p of punches)
    if (p.hours !== null) out.push({ kind: "clocked", facilityId: p.facilityId, date: p.date, jobId: p.jobId, jobLabel: p.job, dept: p.dept, employeeId: p.employeeId, employee: p.employee, shift: null, hours: p.hours, censusDay: residentDays.has(`${p.facilityId}|${p.date}`) });
  return { ctx, facts: out, punches, assignments, residentDays };
}

export async function exploreReport(db: Db, actor: Parameters<typeof context>[1], filter: ReportFilter, by: ExploreDim | "records" = "facility", now = new Date(), opts: { maxRecords?: number } = {}) {
  const { ctx, facts: fs, punches, assignments, residentDays } = await facts(db, actor, filter, now);
  const code = new Map(ctx.facs.map((f) => [f.id, f]));
  const timeDims = new Set<ExploreDim>(["facility", "date", "week", "month", "weekday"]);
  const ws = ctx.overtime?.workweekStartDay ?? 0;

  const keyOf = (f: Fact, dim: ExploreDim): { key: string; label: string; sub?: string; drill: Record<string, string>; sort: string } => {
    switch (dim) {
      case "facility": {
        const x = code.get(f.facilityId);
        return { key: f.facilityId, label: x?.name ?? "Unknown", sub: x?.code, drill: { fac: f.facilityId }, sort: x?.name ?? "" };
      }
      case "job":
        return f.jobId ? { key: f.jobId, label: f.jobLabel, drill: { job: f.jobId }, sort: f.jobLabel } : { key: `t:${f.jobLabel}`, label: f.jobLabel, sub: "not a job type in Shift HQ", drill: {}, sort: `~${f.jobLabel}` };
      case "department":
        return f.dept ? { key: f.dept.toLowerCase(), label: f.dept, drill: { dept: f.dept }, sort: f.dept } : { key: "-", label: "No department", sub: f.kind === "clocked" ? undefined : "building-wide budget and shifts", drill: {}, sort: "~" };
      case "employee":
        return f.employeeId ? { key: f.employeeId, label: f.employee ?? "Unknown", drill: { emp: f.employeeId }, sort: f.employee ?? "" } : f.kind === "clocked" ? { key: `x:${f.employee}`, label: f.employee ?? "Not matched", drill: {}, sort: `~${f.employee}` } : { key: "-", label: f.kind === "open" ? "Open (nobody assigned)" : "Budget", drill: {}, sort: "~~" };
      case "date":
        return { key: f.date, label: dayLabel(f.date), drill: { preset: "custom", from: f.date, to: f.date }, sort: f.date };
      case "week": {
        const w = weekStartOf(f.date, ws);
        return { key: w, label: `Week of ${dayLabel(w)}`, drill: { preset: "custom", from: w < ctx.period.from ? ctx.period.from : w, to: addDaysStr(w, 6) > ctx.period.to ? ctx.period.to : addDaysStr(w, 6) }, sort: w };
      }
      case "month": {
        const mk = monthKey(f.date);
        const first = `${mk}-01`;
        const last = addDaysStr(`${monthKey(addDaysStr(first, 32))}-01`, -1);
        return { key: mk, label: monthLabel(mk), drill: { preset: "custom", from: first < ctx.period.from ? ctx.period.from : first, to: last > ctx.period.to ? ctx.period.to : last }, sort: mk };
      }
      case "weekday": {
        const d = dayOfWeek(f.date);
        return { key: String(d), label: WEEKDAY_NAMES[d], drill: { dow: String(d) }, sort: String((d - ws + 7) % 7) };
      }
      case "shift":
        return { key: f.shift ?? "-", label: f.shift ?? "Not tied to a shift", sub: f.shift ? undefined : "punches", drill: {}, sort: f.shift ?? "~" };
    }
  };

  // Building-days in the filter (for HPPD when grouped by job, department or person).
  const allDays = new Set<string>();
  for (const f of ctx.facs) for (let d = ctx.period.from; d <= ctx.period.to; d = addDaysStr(d, 1)) if (ctx.m.date(d) && residentDays.has(`${f.id}|${d}`)) allDays.add(`${f.id}|${d}`);
  const sumDays = (keys: Iterable<string>) => [...keys].reduce((a, k) => a + (residentDays.get(k) ?? 0), 0);

  let rows: (ExploreRow & { sort: string })[] = [];
  if (by !== "records") {
    const groups = new Map<string, ExploreRow & { sort: string; peopleSet: Set<string>; days: Set<string>; censusHours: number }>();
    for (const f of fs) {
      const k = keyOf(f, by);
      let g = groups.get(k.key);
      if (!g) groups.set(k.key, (g = { key: k.key, label: k.label, sub: k.sub, drill: k.drill, sort: k.sort, budget: 0, scheduled: 0, open: 0, clocked: 0, people: 0, punches: 0, residentDays: 0, hppd: null, peopleSet: new Set(), days: new Set(), censusHours: 0 }));
      if (f.kind === "budget") g.budget += f.hours;
      else if (f.kind === "scheduled") g.scheduled += f.hours;
      else if (f.kind === "open") g.open += f.hours;
      else {
        g.clocked += f.hours;
        g.punches++;
        if (f.employeeId || f.employee) g.peopleSet.add(f.employeeId ?? f.employee!);
        if (f.censusDay) g.censusHours += f.hours;
      }
      if (timeDims.has(by)) {
        const dk = `${f.facilityId}|${f.date}`;
        if (residentDays.has(dk)) g.days.add(dk);
      }
    }
    // Time and building groups: include census days even with no punches yet.
    if (timeDims.has(by))
      for (const dk of allDays) {
        const [fid, d] = dk.split("|");
        const k = keyOf({ kind: "budget", facilityId: fid, date: d, jobId: null, jobLabel: "", dept: null, employeeId: null, employee: null, shift: null, hours: 0 }, by);
        groups.get(k.key)?.days.add(dk);
      }
    rows = [...groups.values()].map((g) => {
      const rd = timeDims.has(by) ? sumDays(g.days) : sumDays(allDays);
      return { key: g.key, label: g.label, sub: g.sub, drill: g.drill, sort: g.sort, budget: r1(g.budget), scheduled: r1(g.scheduled), open: r1(g.open), clocked: r1(g.clocked), people: g.peopleSet.size, punches: g.punches, residentDays: rd, hppd: rd ? Math.round((g.censusHours / rd) * 100) / 100 : null };
    });
    rows.sort((a, b) => (by === "facility" || by === "job" || by === "department" || by === "employee" || by === "shift" ? b.clocked + b.scheduled + b.budget - (a.clocked + a.scheduled + a.budget) || a.sort.localeCompare(b.sort) : a.sort.localeCompare(b.sort)));
  }
  const sum = (k: "budget" | "scheduled" | "open" | "clocked") => r1(fs.filter((f) => f.kind === k).reduce((a, f) => a + f.hours, 0));
  const allRd = sumDays(allDays);
  const totals = {
    budget: sum("budget"),
    scheduled: sum("scheduled"),
    open: sum("open"),
    clocked: r1(fs.filter((f) => f.kind === "clocked").reduce((a, f) => a + f.hours, 0)),
    people: new Set(fs.filter((f) => f.kind === "clocked").map((f) => f.employeeId ?? f.employee)).size,
    punches: punches.length,
    residentDays: allRd,
    hppd: allRd ? Math.round((fs.filter((f) => f.kind === "clocked" && f.censusDay).reduce((a, f) => a + f.hours, 0) / allRd) * 100) / 100 : null,
  };
  const max = opts.maxRecords ?? 500;
  const facLabel = (id: string) => code.get(id)?.code ?? "";
  return {
    period: ctx.period,
    timeZone: ctx.org.defaultTimezone,
    by,
    next: by === "records" ? null : nextDim(by, filter),
    rows: rows.map(({ sort: _s, ...r }) => r),
    totals,
    records:
      by === "records"
        ? {
            punches: { rows: punches.slice(0, max).map((p) => ({ ...p, facility: facLabel(p.facilityId), punchIn: p.punchIn?.toISOString() ?? null, punchOut: p.punchOut?.toISOString() ?? null })), total: punches.length },
            assignments: { rows: assignments.slice(0, max).map((a) => ({ ...a, facility: facLabel(a.facilityId), startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString() })), total: assignments.length },
          }
        : null,
    departmentFilterSkipsBudget: !!filter.departments?.length,
  };
}
export type ExploreReport = Awaited<ReturnType<typeof exploreReport>>;

/** Everything the filter bar can offer: buildings, departments (by name), job types in use. */
export async function filterOptions(db: Db, actor: Parameters<typeof context>[1], filter: ReportFilter) {
  const ctx = await context(db, actor, { preset: filter.preset, from: filter.from, to: filter.to });
  const ids = ctx.allowed.map((f) => f.id);
  const deptRows = ids.length ? await db.selectDistinct({ name: departments.name }).from(departments).where(and(inArray(departments.facilityId, ids), eq(departments.isActive, true))) : [];
  const names = new Map<string, string>();
  for (const d of deptRows) if (!names.has(d.name.trim().toLowerCase())) names.set(d.name.trim().toLowerCase(), d.name.trim());
  const used = ids.length
    ? await db
        .selectDistinct({ id: positions.id, code: positions.code, name: positions.name })
        .from(positions)
        .innerJoin(employeePositions, eq(employeePositions.positionId, positions.id))
        .where(eq(positions.organizationId, actor.organizationId))
    : [];
  const budgeted = ids.length
    ? await db
        .selectDistinct({ id: staffingBudgetRequirements.positionId })
        .from(staffingBudgetRequirements)
        .innerJoin(staffingBudgetTemplates, eq(staffingBudgetTemplates.id, staffingBudgetRequirements.templateId))
        .where(inArray(staffingBudgetTemplates.facilityId, ids))
    : [];
  const jobIds = new Set([...used.map((u) => u.id), ...budgeted.map((b) => b.id)]);
  const jobs = ctx.m.positions.filter((p) => jobIds.has(p.id)).map((p) => ({ id: p.id, code: p.code, name: p.name, fills: ctx.m.positions.filter((q) => (q.alsoFills ?? []).includes(p.id)).map((q) => q.code) })).sort((a, b) => a.code.localeCompare(b.code));
  let employee: { id: string; name: string } | null = null;
  if (filter.employeeId) {
    const [e] = await db.select({ id: employees.id, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName }).from(employees).where(and(eq(employees.id, filter.employeeId), eq(employees.organizationId, actor.organizationId)));
    if (e) employee = { id: e.id, name: name(e) };
  }
  return { facilities: ctx.allowed.map((f) => ({ id: f.id, code: f.code, name: f.name })), departments: [...names.values()].sort(), jobs, employee };
}
