/**
 * Trends (owner, 2026-12-09, modelled on the owner's "Payroll Trends" file):
 * clocked hours and estimated labor dollars per building, period by period,
 * grouped by day, workweek, two-week pay period or calendar month.
 *
 *   Hours     clocked hours from Attendance on Demand (every job unless filtered)
 *   Dollars   ESTIMATE, `pay.view` only: hours × each person's Paycor base rate on
 *             that day, plus half-time for weekly hours over the overtime threshold
 *             (spread across the week's hours). Payroll remains the official record.
 *   Agency    Clipboard agency shifts are added as an "Agency" series: their hours, and
 *             dollars = what the agency charged (not an estimate)
 *   Per patient-day  ÷ residents in house summed over the period's census days
 *
 * Biweekly periods are 14-day blocks counted from PAY_PERIOD_ANCHOR (a period's
 * first day, default 2026-01-04, a Sunday).
 */
import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { employeePayRates, employeePositions, employees, positions, timekeepingRecords } from "@/db/schema";
import { addDaysStr, isDateStr, localDate, weekStartOf } from "@/lib/tz";
import { censusFor } from "./census";
import { AppError } from "./errors";
import { can, type Actor } from "./rbac/access";
import type { DimensionFilter } from "./report-filters";
import { context } from "./reports";

export const GRAINS = ["daily", "weekly", "biweekly", "monthly"] as const;
export type Grain = (typeof GRAINS)[number];

export interface TrendPoint {
  hours: number;
  dollars: number | null;
  /** The agency part of `hours` / `dollars` (shown as its own colour in the bars). */
  agencyHours: number;
  agencyDollars: number | null;
  residentDays: number;
}
export interface TrendPeriod {
  from: string;
  to: string;
  label: string;
  /** Cut short by the chosen dates, or still in progress. */
  partial: boolean;
}
export interface TrendsReport {
  grain: Grain;
  from: string;
  to: string;
  label: string;
  periods: TrendPeriod[];
  dollarsAvailable: boolean;
  /** Share of hours that had a pay rate (dollars only count those). */
  ratedShare: number | null;
  company: TrendPoint[];
  /** Each building's own periods (Biweekly follows its pay group; otherwise the same as `periods`). */
  facilities: { id: string; code: string; name: string; periods: TrendPeriod[]; points: TrendPoint[]; jobs: { job: string; points: TrendPoint[] }[] }[];
}

const DEFAULT_COUNT: Record<Grain, number> = { daily: 14, weekly: 8, biweekly: 6, monthly: 6 };
const MAX_PERIODS = 62;
const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const short = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const fmtLong = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function defaultAnchor() {
  const a = process.env.PAY_PERIOD_ANCHOR;
  return a && isDateStr(a) ? a : "2026-01-04";
}

/**
 * Pay groups for the Biweekly view. PAY_GROUPS = "<first day of any pay period>=<buildings>;..."
 * with buildings as names or codes separated by commas, or * for everyone not listed, e.g.
 * "2026-11-22=Peoria Heights,Toluca;2026-11-29=*". Unlisted buildings use PAY_PERIOD_ANCHOR.
 */
export function payAnchorFor(f: { name: string; code: string }, spec = process.env.PAY_GROUPS ?? ""): string {
  let star: string | null = null;
  for (const part of spec.split(";")) {
    const [d, list] = part.split("=");
    if (!isDateStr(d?.trim()) || !list) continue;
    const names = list.split(",").map((x) => x.trim().toLowerCase());
    if (names.includes("*")) star = d.trim();
    if (names.includes(f.name.toLowerCase()) || names.includes(f.code.toLowerCase())) return d.trim();
  }
  return star ?? defaultAnchor();
}

/** First day of the period containing `d`. */
export function periodStart(d: string, grain: Grain, weekStartDay: number, anchor = defaultAnchor()): string {
  if (grain === "daily") return d;
  if (grain === "weekly") return weekStartOf(d, weekStartDay);
  if (grain === "monthly") return `${d.slice(0, 8)}01`;
  const off = ((daysBetween(anchor, d) % 14) + 14) % 14;
  return addDaysStr(d, -off);
}
function periodEnd(start: string, grain: Grain): string {
  if (grain === "daily") return start;
  if (grain === "weekly") return addDaysStr(start, 6);
  if (grain === "biweekly") return addDaysStr(start, 13);
  const y = Number(start.slice(0, 4));
  const m = Number(start.slice(5, 7));
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return addDaysStr(next, -1);
}

/** The periods covering [from, to], clipped to it. */
export function trendPeriods(from: string, to: string, grain: Grain, weekStartDay: number, today: string, anchor?: string): TrendPeriod[] {
  const out: TrendPeriod[] = [];
  for (let s = periodStart(from, grain, weekStartDay, anchor); s <= to; s = addDaysStr(periodEnd(s, grain), 1)) {
    const e = periodEnd(s, grain);
    const pf = s < from ? from : s;
    const pt = e > to ? to : e;
    const label = grain === "monthly" ? `${MONTHS[Number(s.slice(5, 7)) - 1]}${s.slice(0, 4) !== to.slice(0, 4) || s.slice(0, 4) !== from.slice(0, 4) ? ` ’${s.slice(2, 4)}` : ""}` : grain === "daily" ? short(s) : short(e);
    out.push({ from: pf, to: pt, label, partial: pf !== s || pt !== e || e >= today });
    if (out.length > MAX_PERIODS) throw new AppError(`That's more than ${MAX_PERIODS} bars. Pick fewer dates or a longer grouping (for example Weekly or Monthly).`);
  }
  return out;
}

export async function trendsReport(db: Db, actor: Actor, f: DimensionFilter & { from?: string; to?: string; grain?: Grain }, now = new Date()): Promise<TrendsReport> {
  const grain: Grain = GRAINS.includes(f.grain as Grain) ? (f.grain as Grain) : "weekly";
  // A first look for the organization's time zone and workweek.
  const probe = await context(db, actor, { ...f, preset: "this_week" }, now);
  const tz = probe.org.defaultTimezone;
  const wsd = probe.overtime?.workweekStartDay ?? 0;
  const today = localDate(now, tz);
  if (isDateStr(f.from) && isDateStr(f.to) && f.from > f.to) throw new AppError("Choose a start date before the end date.");
  const picked = isDateStr(f.from) && isDateStr(f.to);
  // Periods for one pay-period anchor (only Biweekly differs between pay groups).
  const periodsFor = (anchor: string) => {
    if (picked) return trendPeriods(f.from!, f.to!, grain, wsd, today, anchor);
    // Default: the last few COMPLETE periods (the current one is still coming in).
    const end = addDaysStr(periodStart(today, grain, wsd, anchor), -1);
    let s = periodStart(end, grain, wsd, anchor);
    for (let i = 1; i < DEFAULT_COUNT[grain]; i++) s = periodStart(addDaysStr(s, -1), grain, wsd, anchor);
    return trendPeriods(s, end, grain, wsd, today, anchor);
  };
  const allowed = probe.facs;
  const anchorOf = (x: { name: string; code: string }) => (grain === "biweekly" ? payAnchorFor(x) : defaultAnchor());
  const groupPeriods = new Map<string, TrendPeriod[]>();
  for (const x of allowed) if (!groupPeriods.has(anchorOf(x))) groupPeriods.set(anchorOf(x), periodsFor(anchorOf(x)));
  if (!groupPeriods.size) groupPeriods.set(defaultAnchor(), periodsFor(defaultAnchor()));
  // Line the groups up from the most recent period (as the owner's Payroll Trends file pairs pay groups).
  const N = Math.max(...[...groupPeriods.values()].map((p) => p.length));
  const NONE: TrendPeriod = { from: "9999-12-31", to: "0000-01-01", label: "", partial: true };
  for (const [k, p] of groupPeriods) groupPeriods.set(k, [...Array(N - p.length).fill(NONE), ...p]);
  const lists = [...groupPeriods.values()];
  const periods: TrendPeriod[] = Array.from({ length: N }, (_, i) => {
    const ps = lists.map((l) => l[i]).filter((p) => p !== NONE);
    const to = ps.reduce((a, p) => (p.to > a ? p.to : a), "0000-01-01");
    return { from: ps.reduce((a, p) => (p.from < a ? p.from : a), "9999-12-31"), to, label: ps.find((p) => p.to === to)?.label ?? "", partial: ps.some((p) => p.partial) };
  });
  const from = periods.reduce((a, p) => (p.from < a ? p.from : a), "9999-12-31");
  const to = periods.reduce((a, p) => (p.to > a ? p.to : a), "0000-01-01");
  const ctx = await context(db, actor, { ...f, preset: "custom", from, to }, now);
  const { facs, m, overtime } = ctx;
  const ids = facs.map((x) => x.id);
  const facPeriods = new Map(facs.map((x) => [x.id, groupPeriods.get(anchorOf(x)) ?? periods]));
  const dollarsAvailable = can(actor, "pay.view");
  const empty = (): TrendPoint => ({ hours: 0, dollars: dollarsAvailable ? 0 : null, agencyHours: 0, agencyDollars: dollarsAvailable ? 0 : null, residentDays: 0 });

  // Punch hours per facility, day, person, job and department (as in the other reports).
  const tk = ids.length
    ? await db
        .select({ facilityId: timekeepingRecords.facilityId, workDate: timekeepingRecords.workDate, employeeId: timekeepingRecords.employeeId, job: timekeepingRecords.externalJob, dept: timekeepingRecords.externalDepartment, homeDept: employees.homeDepartmentId, hours: sql<number>`coalesce(sum(${timekeepingRecords.hours}), 0)::float` })
        .from(timekeepingRecords)
        .leftJoin(employees, eq(employees.id, timekeepingRecords.employeeId))
        .where(and(inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, from), lte(timekeepingRecords.workDate, to)))
        .groupBy(timekeepingRecords.facilityId, timekeepingRecords.workDate, timekeepingRecords.employeeId, timekeepingRecords.externalJob, timekeepingRecords.externalDepartment, employees.homeDepartmentId)
    : [];
  const empIds = [...new Set(tk.map((t) => t.employeeId).filter((x): x is string => !!x))];
  const empJobs = new Map<string, { id: string; code: string; primary: boolean }[]>();
  if (empIds.length)
    for (const r of await db.select({ e: employeePositions.employeeId, id: positions.id, code: positions.code, primary: employeePositions.isPrimary }).from(employeePositions).innerJoin(positions, eq(positions.id, employeePositions.positionId)).where(inArray(employeePositions.employeeId, empIds)))
      empJobs.set(r.e, [...(empJobs.get(r.e) ?? []), { id: r.id, code: r.code, primary: r.primary }]);
  const rows = tk.filter((t) => m.date(t.workDate) && m.punchJob(t.job, t.employeeId ? (empJobs.get(t.employeeId) ?? []).map((p) => p.id) : []) && (t.dept ? m.dept(t.dept) : m.deptId(t.homeDept)) && m.employee(t.employeeId));
  const jobOf = (t: (typeof rows)[number]) => t.job?.trim() || (t.employeeId ? ((empJobs.get(t.employeeId) ?? []).sort((a, b) => Number(b.primary) - Number(a.primary))[0]?.code ?? "Unknown") : "Unknown");

  // Dollars: the rate on each day, plus the weekly overtime premium spread over that week's hours.
  const cost = new Map<number, number>(); // row index -> dollars
  let ratedHours = 0;
  let allHours = 0;
  if (dollarsAvailable && empIds.length) {
    const rates = await db.select().from(employeePayRates).where(and(inArray(employeePayRates.employeeId, empIds), lte(employeePayRates.effectiveFrom, to), or(isNull(employeePayRates.effectiveTo), gte(employeePayRates.effectiveTo, from))));
    const rateOn = (emp: string, d: string) => rates.filter((r) => r.employeeId === emp && r.effectiveFrom <= d && (!r.effectiveTo || r.effectiveTo >= d)).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
    const threshold = overtime?.weeklyThresholdHours ? Number(overtime.weeklyThresholdHours) : null;
    const weeks = new Map<string, { hours: number; idx: { i: number; h: number; rate: number }[] }>();
    rows.forEach((t, i) => {
      allHours += t.hours;
      if (!t.employeeId) return;
      const rate = rateOn(t.employeeId, t.workDate);
      if (!rate) return;
      ratedHours += t.hours;
      cost.set(i, t.hours * Number(rate.hourlyRate));
      const k = `${t.employeeId}|${weekStartOf(t.workDate, wsd)}`;
      const w = weeks.get(k) ?? { hours: 0, idx: [] };
      w.hours += t.hours;
      w.idx.push({ i, h: t.hours, rate: Number(rate.hourlyRate) });
      weeks.set(k, w);
    });
    if (threshold !== null)
      for (const w of weeks.values()) {
        const ot = w.hours - threshold;
        if (ot > 0) for (const x of w.idx) cost.set(x.i, (cost.get(x.i) ?? 0) + ot * (x.h / w.hours) * x.rate * 0.5);
      }
  } else for (const t of rows) allHours += t.hours;

  const periodOf = (facilityId: string, d: string) => (facPeriods.get(facilityId) ?? periods).findIndex((p) => p.from <= d && p.to >= d);
  const fac = new Map(facs.map((x) => [x.id, { points: periods.map(empty), jobs: new Map<string, TrendPoint[]>() }]));
  rows.forEach((t, i) => {
    const pi = periodOf(t.facilityId!, t.workDate);
    const F = fac.get(t.facilityId!);
    if (pi < 0 || !F) return;
    const job = jobOf(t);
    const J = F.jobs.get(job) ?? (F.jobs.set(job, periods.map(empty)), F.jobs.get(job)!);
    for (const p of [F.points[pi], J[pi]]) {
      p.hours += t.hours;
      if (p.dollars !== null) p.dollars += cost.get(i) ?? 0;
    }
  });
  // Agency shifts (Clipboard): their hours, and dollars = what the agency charged. One "Agency" series per building.
  const { agencyShiftsFor } = await import("./agency");
  const noAgency = !!(f.departments?.length || f.employeeId);
  for (const a of ids.length && !noAgency ? await agencyShiftsFor(db, actor.organizationId, ids, from, to, { charges: true }) : []) {
    if (!m.date(a.workDate) || (m.active && !(a.positionId && m.jobId(a.positionId)))) continue;
    const pi = periodOf(a.facilityId, a.workDate);
    const F = fac.get(a.facilityId);
    if (pi < 0 || !F) continue;
    const J = F.jobs.get("Agency") ?? (F.jobs.set("Agency", periods.map(empty)), F.jobs.get("Agency")!);
    for (const p of [F.points[pi], J[pi]]) {
      p.hours += a.hours;
      p.agencyHours += a.hours;
      if (p.dollars !== null) p.dollars += a.charge ?? 0;
      if (p.agencyDollars !== null) p.agencyDollars += a.charge ?? 0;
    }
  }
  for (const c of ids.length ? await censusFor(db, actor.organizationId, ids, from, to) : []) {
    const pi = periodOf(c.facilityId, c.date);
    const F = fac.get(c.facilityId);
    if (pi >= 0 && F && m.date(c.date)) F.points[pi].residentDays += c.residents;
  }

  const round = (p: TrendPoint): TrendPoint => ({ hours: r1(p.hours), dollars: p.dollars === null ? null : r2(p.dollars), agencyHours: r1(p.agencyHours), agencyDollars: p.agencyDollars === null ? null : r2(p.agencyDollars), residentDays: p.residentDays });
  const company = periods.map((_, i) => {
    const c = empty();
    for (const F of fac.values()) {
      c.hours += F.points[i].hours;
      if (c.dollars !== null) c.dollars += F.points[i].dollars ?? 0;
      c.agencyHours += F.points[i].agencyHours;
      if (c.agencyDollars !== null) c.agencyDollars += F.points[i].agencyDollars ?? 0;
      c.residentDays += F.points[i].residentDays;
    }
    return round(c);
  });
  return {
    grain,
    from,
    to,
    label: `${fmtLong(from)} – ${fmtLong(to)}`,
    periods,
    dollarsAvailable,
    ratedShare: dollarsAvailable && allHours ? Math.round((ratedHours / allHours) * 1000) / 10 : null,
    company,
    facilities: facs.map((x) => {
      const F = fac.get(x.id)!;
      const jobs = [...F.jobs].map(([job, pts]) => ({ job, points: pts.map(round) })).sort((a, b) => b.points.reduce((s, p) => s + p.hours, 0) - a.points.reduce((s, p) => s + p.hours, 0));
      return { id: x.id, code: x.code, name: x.name, periods: facPeriods.get(x.id) ?? periods, points: F.points.map(round), jobs };
    }),
  };
}
