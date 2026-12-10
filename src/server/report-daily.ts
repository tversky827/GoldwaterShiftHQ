/**
 * Daily Labor Audit (owner, 2026-12-08; layout copied from the owner's "Daily Labor Audit" file):
 * staffing vs budget for one day, by building and shift, with CNAs and Nurses reported separately.
 * Agency staff (Clipboard's daily Verified Shifts file, see agency.ts) count like your own staff and
 * are marked Agency in "who worked".
 *
 *   Groups     The job types in each building's staffing budget (at Goldwater: CNA and Nurse). A punch
 *              counts toward a group if its job (the AOD job title, else the person's main job type) is
 *              that job type or fills it (RN and LPN fill Nurse; desk nursing roles don't).
 *   Shifts     Four columns: AM, PM, 6-10, NOC. Budget shifts map by name, else by start time.
 *              Punches bucket by clock-in time: AM 5:00-11:59a, PM 12:00-4:59p, evening/overnight is
 *              6-10 when the punch is 6 h or shorter, else NOC. Hours in a shift the building doesn't run
 *              (no budget) fold into its nearest real shift by start time.
 *   Budget     Staffing budget in force that day: people x paid hours of the shift.
 *   Actual     Clocked hours from Attendance on Demand for punches with that work date. People still
 *              clocked in aren't counted until they clock out.
 *   Shift-eq   Variance hours / the building's shift length. Day and 7-Day add the cells up.
 *   7-Day      Net over/under for the 7 days ending on the report date.
 */
import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import type { Db } from "@/db";
import { employeePositions, employees, shiftTemplates, staffingBudgetRequirements, staffingBudgetTemplates, timekeepingRecords } from "@/db/schema";
import { chainSegments } from "@/lib/punch-chains";
import { addDaysStr, dayOfWeek, isDateStr, localDate, localTime } from "@/lib/tz";
import { AppError } from "./errors";
import { paidHours } from "./facilities";
import type { Actor } from "./rbac/access";
import { context } from "./reports";

export const BUCKETS = ["AM", "PM", "6–10", "NOC"] as const;
const BUCKET_START = [6 * 60, 14 * 60, 18 * 60, 22 * 60]; // fallback starts when a building has no such shift
/** Hourly rates for the dollar estimate, by job type code. Override with DAILY_LABOR_RATES="CNA=27,Nurse=42". */
function rates(): Map<string, number> {
  const raw = process.env.DAILY_LABOR_RATES ?? "CNA=27,Nurse=42";
  return new Map(
    raw
      .split(",")
      .map((x) => x.split("=").map((y) => y.trim()))
      .filter(([k, v]) => k && Number(v) > 0)
      .map(([k, v]) => [k.toLowerCase(), Number(v)]),
  );
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const toMin = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
};
const circ = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1440;
  return Math.min(d, 1440 - d);
};

/** Bucket for a budget shift template: by name first, else start time and length. */
export function bucketForTemplate(t: { code: string; name: string; startTime: string; endTime: string }) {
  const n = `${t.code} ${t.name}`.toLowerCase().replace(/\s+/g, "");
  if (/noc|night/.test(n)) return 3;
  if (/6[-–]?10|6p[-–]?10p/.test(n)) return 2;
  if (/(^|[^a-z])am|day/.test(n)) return 0;
  if (/(^|[^a-z])pm|eve/.test(n)) return 1;
  const len = (toMin(t.endTime) - toMin(t.startTime) + 1440) % 1440 || 1440;
  return bucketForTime(toMin(t.startTime), len / 60);
}
/** Bucket for a clock-in time (minutes after midnight) and the hours worked. */
export function bucketForTime(inMin: number, hours: number | null) {
  if (inMin >= 5 * 60 && inMin < 12 * 60) return 0;
  if (inMin >= 12 * 60 && inMin < 17 * 60) return 1;
  return hours !== null && hours <= 6 ? 2 : 3;
}

export interface AuditCell {
  actual: number;
  budget: number;
  /** Budget shift length in hours (0 when the shift isn't run). */
  length: number;
  variance: number;
  shiftEq: number;
  /** No budget: a shift this building doesn't run (shown blacked out). */
  notRun: boolean;
}
export interface AuditPerson {
  bucket: number;
  name: string;
  role: string;
  in: string;
  out: string;
  hours: number;
  agency?: boolean;
}
export interface AuditRow {
  facilityId: string;
  name: string;
  code: string;
  cells: AuditCell[];
  day: AuditCell;
  week: AuditCell;
  people: AuditPerson[];
}
export interface AuditSection {
  jobId: string;
  title: string;
  note: string;
  rate: number | null;
  rows: AuditRow[];
  total: { cells: AuditCell[]; day: AuditCell; week: AuditCell };
}

function cell(actual: number, budget: number, length: number): AuditCell {
  const variance = actual - budget;
  return { actual: r2(actual), budget: r2(budget), length, variance: r2(variance), shiftEq: length ? r2(variance / length) : 0, notRun: budget === 0 };
}
function sumCells(cs: AuditCell[]): AuditCell {
  const actual = cs.reduce((a, c) => a + c.actual, 0);
  const budget = cs.reduce((a, c) => a + c.budget, 0);
  return { actual: r2(actual), budget: r2(budget), length: 0, variance: r2(actual - budget), shiftEq: r2(cs.reduce((a, c) => a + c.shiftEq, 0)), notRun: budget === 0 && actual === 0 };
}

type Raw = Map<string, { actual: number[]; budget: number[]; length: number[]; people: AuditPerson[] }>;

/** Budget and clocked hours per building x job group x bucket for each day in [from, to]. */
async function load(db: Db, organizationId: string, facs: { id: string; timezone: string }[], posInfo: Awaited<ReturnType<typeof context>>["m"], from: string, to: string, withPeople: string | null) {
  const ids = facs.map((f) => f.id);
  const budget = await db
    .select({ facilityId: staffingBudgetTemplates.facilityId, from: staffingBudgetTemplates.effectiveFrom, to: staffingBudgetTemplates.effectiveTo, positionId: staffingBudgetRequirements.positionId, shiftId: staffingBudgetRequirements.shiftTemplateId, dow: staffingBudgetRequirements.dayOfWeek, count: staffingBudgetRequirements.requiredCount })
    .from(staffingBudgetRequirements)
    .innerJoin(staffingBudgetTemplates, eq(staffingBudgetTemplates.id, staffingBudgetRequirements.templateId))
    .where(and(inArray(staffingBudgetTemplates.facilityId, ids), eq(staffingBudgetTemplates.isActive, true), or(isNull(staffingBudgetTemplates.effectiveTo), gte(staffingBudgetTemplates.effectiveTo, from))));
  const tpls = await db.select().from(shiftTemplates).where(inArray(shiftTemplates.facilityId, ids));
  const tplById = new Map(tpls.map((t) => [t.id, { ...t, bucket: bucketForTemplate(t), hours: paidHours(t.startTime, t.endTime, t.unpaidBreakMinutes) }]));
  const groupsByFac = new Map<string, Set<string>>();
  for (const b of budget) if (b.count > 0) (groupsByFac.get(b.facilityId) ?? groupsByFac.set(b.facilityId, new Set()).get(b.facilityId)!).add(b.positionId);
  // Bucket start time per building (for folding hours into the nearest real shift).
  const startOf = new Map<string, number[]>();
  for (const f of facs) {
    const st = [...BUCKET_START];
    for (const t of tplById.values()) if (t.facilityId === f.id && budget.some((b) => b.shiftId === t.id && b.count > 0)) st[t.bucket] = toMin(t.startTime);
    startOf.set(f.id, st);
  }

  const raw: Raw = new Map();
  const get = (k: string) => raw.get(k) ?? raw.set(k, { actual: [0, 0, 0, 0], budget: [0, 0, 0, 0], length: [0, 0, 0, 0], people: [] }).get(k)!;
  // Days before a building's first budget use that first budget: the budget is a standing weekly
  // template, so a recent (re-)import must not leave the earlier days of the 7-day window at 0.
  const firstFrom = new Map<string, string>();
  for (const b of budget) if (!firstFrom.has(b.facilityId) || b.from < firstFrom.get(b.facilityId)!) firstFrom.set(b.facilityId, b.from);
  for (let d = from; d <= to; d = addDaysStr(d, 1)) {
    const dow = dayOfWeek(d);
    for (const b of budget) {
      const first = firstFrom.get(b.facilityId)!;
      const inForce = d < first ? b.from === first : b.from <= d && (!b.to || b.to >= d);
      if (b.count <= 0 || b.dow !== dow || !inForce) continue;
      const t = tplById.get(b.shiftId);
      if (!t) continue;
      const x = get(`${d}|${b.facilityId}|${b.positionId}`);
      x.budget[t.bucket] += b.count * t.hours;
      x.length[t.bucket] = Math.max(x.length[t.bucket], t.hours);
    }
  }

  const tk = await db
    .select({ facilityId: timekeepingRecords.facilityId, date: timekeepingRecords.workDate, employeeId: timekeepingRecords.employeeId, key: timekeepingRecords.externalEmployeeKey, job: timekeepingRecords.externalJob, punchIn: timekeepingRecords.punchIn, punchOut: timekeepingRecords.punchOut, hours: timekeepingRecords.hours, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName })
    .from(timekeepingRecords)
    .leftJoin(employees, eq(employees.id, timekeepingRecords.employeeId))
    .where(and(eq(timekeepingRecords.organizationId, organizationId), inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, addDaysStr(from, -1)), lte(timekeepingRecords.workDate, addDaysStr(to, 1))));
  const empIds = [...new Set(tk.map((t) => t.employeeId).filter((x): x is string => !!x))];
  const mainJob = new Map<string, string>();
  for (let i = 0; i < empIds.length; i += 1000)
    for (const r of await db.select({ e: employeePositions.employeeId, p: employeePositions.positionId, primary: employeePositions.isPrimary }).from(employeePositions).where(inArray(employeePositions.employeeId, empIds.slice(i, i + 1000))))
      if (r.primary || !mainJob.has(r.e)) mainJob.set(r.e, r.p);

  const tz = new Map(facs.map((f) => [f.id, f.timezone]));
  // A lunch clock-out splits one shift into segments: join them so the shift is counted once,
  // dated and placed by its first clock-in (a night shift's after-midnight half stays with it).
  const done = tk.filter((p) => p.facilityId && p.punchIn && p.punchOut && p.hours !== null);
  const shifts = chainSegments(done, (p) => ({ person: p.employeeId ?? `k:${p.key ?? ""}`, in: p.punchIn!, out: p.punchOut }))
    .map((c) => ({ ...c[0], punchOut: c[c.length - 1].punchOut, hours: String(c.reduce((a, p) => a + Number(p.hours), 0)) }))
    .filter((p) => p.date >= from && p.date <= to);
  for (const p of shifts) {
    if (!p.facilityId || !p.punchIn || !p.punchOut || p.hours === null) continue;
    const groups = groupsByFac.get(p.facilityId);
    if (!groups) continue;
    const posId = posInfo.positionForTitle(p.job)?.id ?? (p.employeeId && !p.job ? mainJob.get(p.employeeId) : undefined);
    if (!posId) continue;
    const group = groups.has(posId) ? posId : (posInfo.posById.get(posId)?.alsoFills ?? []).find((x) => groups.has(x));
    if (!group) continue;
    const hours = Number(p.hours);
    const inMin = toMin(localTime(p.punchIn, tz.get(p.facilityId)!));
    const x = get(`${p.date}|${p.facilityId}|${group}`);
    let bucket = bucketForTime(inMin, hours);
    if (!x.budget[bucket]) {
      // Fold into the nearest shift this building runs for this group that day.
      const st = startOf.get(p.facilityId)!;
      const run = [0, 1, 2, 3].filter((i) => x.budget[i] > 0);
      if (run.length) bucket = run.reduce((best, i) => (circ(inMin, st[i]) < circ(inMin, st[best]) ? i : best), run[0]);
    }
    x.actual[bucket] += hours;
    if (withPeople === p.date) {
      const name = p.employeeId ? `${p.preferred ?? p.first ?? ""} ${p.last ?? ""}`.trim() : `Not matched (#${p.key ?? "?"})`;
      const t = (d: Date) => localTime(d, tz.get(p.facilityId!)!).replace(/^0?(\d+):(\d\d)$/, (_m, h: string, mm: string) => `${((Number(h) + 11) % 12) + 1}:${mm}${Number(h) < 12 ? "a" : "p"}`);
      x.people.push({ bucket, name, role: p.job ?? posInfo.posById.get(posId)?.code ?? "", in: t(p.punchIn), out: t(p.punchOut), hours: r2(hours) });
    }
  }
  // Agency shifts (Clipboard): same groups and buckets as punches.
  const { agencyShiftsFor, agencyLabel } = await import("./agency");
  for (const a of await agencyShiftsFor(db, organizationId, ids, from, to)) {
    if (!a.clockIn || !a.positionId) continue;
    const groups = groupsByFac.get(a.facilityId);
    if (!groups) continue;
    const group = groups.has(a.positionId) ? a.positionId : (posInfo.posById.get(a.positionId)?.alsoFills ?? []).find((x) => groups.has(x));
    if (!group) continue;
    const zone = tz.get(a.facilityId)!;
    const inMin = toMin(localTime(a.clockIn, zone));
    const x = get(`${a.workDate}|${a.facilityId}|${group}`);
    let bucket = bucketForTime(inMin, a.hours);
    if (!x.budget[bucket]) {
      const st = startOf.get(a.facilityId)!;
      const run = [0, 1, 2, 3].filter((i) => x.budget[i] > 0);
      if (run.length) bucket = run.reduce((best, i) => (circ(inMin, st[i]) < circ(inMin, st[best]) ? i : best), run[0]);
    }
    x.actual[bucket] += a.hours;
    if (withPeople === a.workDate) {
      const t = (d: Date | null) => (d ? localTime(d, zone).replace(/^0?(\d+):(\d\d)$/, (_m, h: string, mm: string) => `${((Number(h) + 11) % 12) + 1}:${mm}${Number(h) < 12 ? "a" : "p"}`) : "");
      x.people.push({ bucket, name: agencyLabel(a), role: a.role, in: t(a.clockIn), out: t(a.clockOut), hours: r2(a.hours), agency: true });
    }
  }
  return { raw, groupsByFac };
}

export async function dailyLaborReport(db: Db, actor: Actor, input: { date?: string; facilityIds?: string[] } = {}, now = new Date()) {
  const ctx = await context(db, actor, { preset: "this_week", facilityIds: input.facilityIds }, now);
  const yesterday = addDaysStr(localDate(now, ctx.org.defaultTimezone), -1);
  const date = input.date ?? yesterday;
  if (!isDateStr(date)) throw new AppError("Choose a valid date.");
  const weekFrom = addDaysStr(date, -6);
  const dates = Array.from({ length: 30 }, (_, i) => addDaysStr(yesterday, -i));
  const facs = ctx.facs;
  if (!facs.length) return { date, yesterday, dates, weekFrom, sections: [] as AuditSection[], timekeepingAvailable: false };

  const { raw, groupsByFac } = await load(db, actor.organizationId, facs, ctx.m, weekFrom, date, date);
  const groupIds = [...new Set([...groupsByFac.values()].flatMap((s) => [...s]))];
  const rateMap = rates();
  const sections: AuditSection[] = [];
  const zero = () => ({ actual: [0, 0, 0, 0], budget: [0, 0, 0, 0], length: [0, 0, 0, 0], people: [] as AuditPerson[] });
  for (const gid of groupIds) {
    const pos = ctx.m.posById.get(gid);
    const code = pos?.code ?? "?";
    const fillers = ctx.m.positions.filter((p) => (p.alsoFills ?? []).includes(gid)).map((p) => p.code);
    const rows: AuditRow[] = [];
    for (const f of facs) {
      if (!groupsByFac.get(f.id)?.has(gid)) continue;
      const today = raw.get(`${date}|${f.id}|${gid}`) ?? zero();
      const cells = [0, 1, 2, 3].map((i) => cell(today.actual[i], today.budget[i], today.length[i]));
      const weekCells: AuditCell[] = [];
      for (let d = weekFrom; d <= date; d = addDaysStr(d, 1)) {
        const x = raw.get(`${d}|${f.id}|${gid}`);
        if (x) for (let i = 0; i < 4; i++) weekCells.push(cell(x.actual[i], x.budget[i], x.length[i]));
      }
      rows.push({ facilityId: f.id, name: f.name, code: f.code, cells, day: sumCells(cells), week: sumCells(weekCells), people: today.people.sort((a, b) => a.bucket - b.bucket || toMin12(a.in) - toMin12(b.in) || a.name.localeCompare(b.name)) });
    }
    if (!rows.length) continue;
    rows.sort((a, b) => a.name.localeCompare(b.name));
    const totalCells = [0, 1, 2, 3].map((i) => {
      const c = sumCells(rows.map((r) => r.cells[i]));
      return { ...c, notRun: rows.every((r) => r.cells[i].notRun) };
    });
    sections.push({
      jobId: gid,
      title: fillers.length ? `${plural(code)} (${fillers.join(" + ")})` : plural(code),
      note: fillers.length ? `Direct-care ${fillers.join(" and ")} only (the job types set to fill ${code} in Settings → Classifications); charge, MDS, DON and other desk nursing roles are excluded.` : "",
      rate: rateMap.get(code.toLowerCase()) ?? null,
      rows,
      total: { cells: totalCells, day: sumCells(rows.map((r) => r.day)), week: sumCells(rows.map((r) => r.week)) },
    });
  }
  sections.sort((a, b) => a.title.localeCompare(b.title));
  return { date, yesterday, dates, weekFrom, sections, timekeepingAvailable: [...raw.values()].some((x) => x.actual.some((v) => v > 0)) };
}
export type DailyLaborReport = Awaited<ReturnType<typeof dailyLaborReport>>;

const plural = (s: string) => (/s$/i.test(s) ? s : `${s}s`);
function toMin12(t: string) {
  const m = /^(\d+):(\d+)([ap])$/.exec(t);
  return m ? ((Number(m[1]) % 12) + (m[3] === "p" ? 12 : 0)) * 60 + Number(m[2]) : 0;
}
