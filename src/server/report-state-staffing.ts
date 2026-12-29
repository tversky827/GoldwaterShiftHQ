/**
 * State staffing (owner, 2026-12-29): Illinois minimum direct-care staffing
 * (210 ILCS 45/3-202.05 and 77 Ill. Adm. Code 300.1230) per building and day.
 *
 *   Required   3.8 h per skilled resident + 2.5 h per intermediate resident, each day
 *   Licensed   at least 25% of the required hours from RNs + LPNs
 *   RN         at least 10% of the required hours from RNs
 *   Counted    job types by category (src/lib/state-staffing.ts): RN/LPN/CNA/other direct care
 *              100%, Director of Nursing 50% (RN time), social services / activities director 30%.
 *              Settable per job type in Settings → Classifications.
 *   Skilled    straight Medicare A only: the daily census's MCR column (owner, 2026-12-29: that's
 *              what Goldwater reports as skilled days). Everyone else in house is intermediate.
 *              Env STATE_SKILLED_COLUMNS (comma list of census column names) overrides.
 *              No MCR column that day = everyone counted as skilled (the stricter reading).
 *
 * Past days ("past"): clocked hours from AOD (staff clock out for meals, so meals are already
 * out) + Clipboard agency paid hours. A day needs a census and some punches, else "no data".
 *
 * Coming days ("future"): census = trailing average of the last `basisDays` census days
 * (skilled and intermediate separately). Hours = filled schedule slots (staff, agency, fill-ins)
 * at the shift's paid hours minus an estimated meal (STATE_MEAL_MINUTES, default 30, for shifts
 * of 6 h or more), plus the job types that aren't on the schedule (DON, therapy, social
 * services...) at their average for that weekday over the last 4 weeks. "If every open slot is
 * filled" adds the openings.
 *
 * Staff who don't clock in (salaried DON, MDS...): a job type can have "set hours" per weekday
 * (positions.state_assumed_hours). Each active person whose main job is that type counts those hours
 * at their home building on Mon–Fri days they have no punches (past), or every weekday (coming days,
 * instead of their punch average).
 *
 * The state checks each quarter (federal fiscal quarters = calendar quarters) and only fines
 * categories that are more than 10% short, counting only the days that failed.
 */
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { agencyBookings, employeePositions, employees, facilityCensus, positions, shiftAssignments, shifts, timekeepingRecords } from "@/db/schema";
import { STATE_RULE, STATE_WEIGHT, agencyStateCategory, autoStateCategory, isLicensedTime, isRnTime, stateCategoryOf, type StateCategory } from "@/lib/state-staffing";
import { addDaysStr, dayOfWeek, isDateStr, localDate } from "@/lib/tz";
import { AppError } from "./errors";
import type { Actor } from "./rbac/access";
import { context } from "./reports";

export type StateMode = "past" | "future";
export type DayStatus = "ok" | "short" | "nodata";

export interface CountedHours {
  /** Counted (weighted) hours. */
  total: number;
  licensed: number;
  rn: number;
}
export interface JobLine {
  job: string;
  category: StateCategory;
  /** Hours worked / scheduled. */
  hours: number;
  /** Hours that count (hours × the category's share). */
  counted: number;
  /** Where the hours come from (future only): on the schedule, open slots, or the weekday average. */
  source?: "scheduled" | "open" | "average" | "agency" | "set";
}
export interface StateDay {
  date: string;
  status: DayStatus;
  /** Why there's no data (no census, no punches, no schedule). */
  note?: string;
  residents: number;
  skilled: number;
  intermediate: number;
  /** True when the census had no payer mix and everyone was counted as skilled. */
  assumedSkilled: boolean;
  required: number;
  licensedRequired: number;
  rnRequired: number;
  actual: CountedHours;
  /** Future only: counted hours if every open slot were filled too. */
  ifFilled?: CountedHours;
  /** Hours per resident per day (counted ÷ residents). */
  hprd: number | null;
  short: { total: number; licensed: number; rn: number };
  jobs: JobLine[];
}
export interface CategorySummary {
  required: number;
  actual: number;
  daysShort: number;
  /** Missing hours on the failing days. */
  missing: number;
  /** Missing ÷ required on the failing days only (how the state measures the 10%). */
  deviation: number | null;
  fineRisk: boolean;
}
export interface StateFacility {
  id: string;
  code: string;
  name: string;
  days: StateDay[];
  summary: { days: number; daysShort: number; total: CategorySummary; licensed: CategorySummary; rn: CategorySummary; avgHprd: number | null; avgRequiredHprd: number | null };
}
export interface StateStaffingReport {
  mode: StateMode;
  from: string;
  to: string;
  dates: string[];
  basisDays: number;
  mealMinutes: number;
  facilities: StateFacility[];
  /** Job titles with hours in the range that don't count, biggest first (to check the settings). */
  notCounted: { job: string; hours: number }[];
  /** Days where the census had no payer mix (counted all as skilled). */
  assumedSkilledDays: number;
}

const MAX_DAYS = 92;
const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const blank = (): CountedHours => ({ total: 0, licensed: 0, rn: 0 });
const addTo = (h: CountedHours, cat: StateCategory, hours: number) => {
  const c = hours * STATE_WEIGHT[cat];
  h.total += c;
  if (isLicensedTime(cat)) h.licensed += c;
  if (isRnTime(cat)) h.rn += c;
};
const roundHours = (h: CountedHours): CountedHours => ({ total: r1(h.total), licensed: r1(h.licensed), rn: r1(h.rn) });

/** Skilled residents from the census payer-mix columns (null = no payer mix in that census). */
export function skilledFromCensus(details: Record<string, number> | null | undefined, residents: number, spec = process.env.STATE_SKILLED_COLUMNS ?? ""): number | null {
  if (!details) return null;
  const entries = Object.entries(details);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const pick = (names: string[]) => {
    const want = new Set(names.map(norm));
    const hits = entries.filter(([k]) => want.has(norm(k)));
    return hits.length ? hits.reduce((a, [, v]) => a + v, 0) : null;
  };
  const custom = spec.split(",").map((s) => s.trim()).filter(Boolean);
  // Skilled = straight Medicare A only (the census's MCR column), as Goldwater reports skilled days.
  const v = pick(custom.length ? custom : ["MCR", "Medicare", "Medicare A", "Med A"]);
  return v === null ? null : Math.max(0, Math.min(residents, Math.round(v)));
}

/** Required hours for a day's census. */
export function requirementFor(skilled: number, intermediate: number) {
  const required = skilled * STATE_RULE.skilledHours + intermediate * STATE_RULE.intermediateHours;
  return { required, licensedRequired: required * STATE_RULE.licensedShare, rnRequired: required * STATE_RULE.rnShare };
}

/** The quarter (calendar quarter = federal fiscal quarter) containing `d`. */
export function quarterOf(d: string) {
  const y = Number(d.slice(0, 4));
  const q = Math.floor((Number(d.slice(5, 7)) - 1) / 3);
  const from = `${y}-${String(q * 3 + 1).padStart(2, "0")}-01`;
  const next = q === 3 ? `${y + 1}-01-01` : `${y}-${String(q * 3 + 4).padStart(2, "0")}-01`;
  return { from, to: addDaysStr(next, -1), label: `Q${q + 1} ${y}` };
}

function summarize(days: StateDay[]): StateFacility["summary"] {
  const data = days.filter((d) => d.status !== "nodata");
  const cat = (req: (d: StateDay) => number, act: (d: StateDay) => number): CategorySummary => {
    const failing = data.filter((d) => act(d) + 1e-9 < req(d));
    const reqF = failing.reduce((a, d) => a + req(d), 0);
    const missing = failing.reduce((a, d) => a + (req(d) - act(d)), 0);
    const deviation = reqF > 0 ? missing / reqF : null;
    return { required: r1(data.reduce((a, d) => a + req(d), 0)), actual: r1(data.reduce((a, d) => a + act(d), 0)), daysShort: failing.length, missing: r1(missing), deviation: deviation === null ? null : Math.round(deviation * 1000) / 10, fineRisk: deviation !== null && deviation > STATE_RULE.deviationAllowed };
  };
  const residents = data.reduce((a, d) => a + d.residents, 0);
  return {
    days: data.length,
    daysShort: data.filter((d) => d.status === "short").length,
    total: cat((d) => d.required, (d) => d.actual.total),
    licensed: cat((d) => d.licensedRequired, (d) => d.actual.licensed),
    rn: cat((d) => d.rnRequired, (d) => d.actual.rn),
    avgHprd: residents ? r2(data.reduce((a, d) => a + d.actual.total, 0) / residents) : null,
    avgRequiredHprd: residents ? r2(data.reduce((a, d) => a + d.required, 0) / residents) : null,
  };
}

function finishDay(base: Omit<StateDay, "status" | "hprd" | "short" | "required" | "licensedRequired" | "rnRequired">, status?: DayStatus): StateDay {
  const req = requirementFor(base.skilled, base.intermediate);
  const short = { total: Math.max(0, req.required - base.actual.total), licensed: Math.max(0, req.licensedRequired - base.actual.licensed), rn: Math.max(0, req.rnRequired - base.actual.rn) };
  const st: DayStatus = status ?? (short.total > 1e-9 || short.licensed > 1e-9 || short.rn > 1e-9 ? "short" : "ok");
  return {
    ...base,
    status: st,
    required: r1(req.required),
    licensedRequired: r1(req.licensedRequired),
    rnRequired: r1(req.rnRequired),
    actual: roundHours(base.actual),
    ifFilled: base.ifFilled ? roundHours(base.ifFilled) : undefined,
    hprd: base.residents && st !== "nodata" ? r2(base.actual.total / base.residents) : null,
    short: { total: r1(short.total), licensed: r1(short.licensed), rn: r1(short.rn) },
    jobs: base.jobs.map((j) => ({ ...j, hours: r1(j.hours), counted: r1(j.counted) })).sort((a, b) => b.counted - a.counted || b.hours - a.hours),
  };
}

/** Today in the organization's time zone (the State staffing day picker). */
export async function stateStaffingToday(db: Db, actor: Actor, now = new Date()) {
  const probe = await context(db, actor, { preset: "this_week" }, now);
  return localDate(now, probe.org.defaultTimezone);
}

export async function stateStaffingReport(
  db: Db,
  actor: Actor,
  f: { facilityIds?: string[]; mode?: StateMode; from?: string; to?: string; days?: number; basisDays?: number },
  now = new Date(),
): Promise<StateStaffingReport> {
  const mode: StateMode = f.mode === "future" ? "future" : "past";
  const probe = await context(db, actor, { facilityIds: f.facilityIds, preset: "this_week" }, now);
  const tz = probe.org.defaultTimezone;
  const today = localDate(now, tz);
  const yesterday = addDaysStr(today, -1);
  let from: string;
  let to: string;
  if (mode === "past") {
    // Default: this quarter so far (the period the state will judge).
    from = isDateStr(f.from) ? f.from : quarterOf(yesterday).from;
    to = isDateStr(f.to) ? f.to : yesterday;
    if (to > yesterday) to = yesterday;
    // A time frame that starts today (e.g. a scheduled email) has no past days yet: show yesterday.
    if (from > to && !isDateStr(f.to)) from = to;
    if (from > to && isDateStr(f.from) && f.from > yesterday) from = to;
  } else {
    const n = Math.max(1, Math.min(62, Math.round(f.days ?? 14)));
    from = today;
    to = addDaysStr(today, n - 1);
  }
  if (from > to) throw new AppError(mode === "past" ? "Choose a start date before the end date (and no later than yesterday)." : "Choose how many days ahead.");
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDaysStr(d, 1)) {
    dates.push(d);
    if (dates.length > MAX_DAYS) throw new AppError(`Pick ${MAX_DAYS} days or fewer.`);
  }
  const basisDays = Math.max(3, Math.min(56, Math.round(f.basisDays ?? 14)));
  const mealMinutes = Math.max(0, Math.min(120, Number(process.env.STATE_MEAL_MINUTES ?? 30) || 0));
  const facs = probe.facs;
  const ids = facs.map((x) => x.id);
  const orgId = actor.organizationId;

  // Job types and their categories.
  const pos = await db.select({ id: positions.id, code: positions.code, name: positions.name, alsoFills: positions.alsoFills, stateStaffing: positions.stateStaffing, assumed: positions.stateAssumedHours }).from(positions).where(eq(positions.organizationId, orgId));
  const posById = new Map(pos.map((p) => [p.id, p]));
  const posByName = new Map<string, (typeof pos)[number]>();
  for (const p of pos) {
    posByName.set(p.code.trim().toLowerCase(), p);
    if (!posByName.has(p.name.trim().toLowerCase())) posByName.set(p.name.trim().toLowerCase(), p);
  }
  const catOfPos = (id: string) => {
    const p = posById.get(id);
    return p ? stateCategoryOf(p) : "none";
  };
  const RANK: StateCategory[] = ["rn", "lpn", "aide", "other", "don", "part30", "none"];
  /** A slot's category: its own, or for slot types like "Nurse" the most cautious of the jobs that fill it (LPN before RN). */
  const slotCategory = (positionId: string): StateCategory => {
    const own = catOfPos(positionId);
    if (own !== "none") return own;
    const fillers = pos.filter((p) => (p.alsoFills ?? []).includes(positionId)).map((p) => stateCategoryOf(p));
    for (const c of ["lpn", "aide", "other", "rn"] as StateCategory[]) if (fillers.includes(c)) return c;
    return "none";
  };

  // Census for the range (future: the trailing basis window).
  const censusFrom = mode === "past" ? from : addDaysStr(today, -basisDays - 7);
  const censusTo = mode === "past" ? to : yesterday;
  const census = ids.length
    ? await db
        .select({ facilityId: facilityCensus.facilityId, date: facilityCensus.censusDate, residents: facilityCensus.residents, details: facilityCensus.details })
        .from(facilityCensus)
        .where(and(eq(facilityCensus.organizationId, orgId), inArray(facilityCensus.facilityId, ids), gte(facilityCensus.censusDate, censusFrom), lte(facilityCensus.censusDate, censusTo)))
    : [];
  const censusOf = new Map(census.map((c) => [`${c.facilityId}|${c.date}`, c]));
  const split = (c: { residents: number; details: unknown }) => {
    const sk = skilledFromCensus(c.details as Record<string, number> | null, c.residents);
    return { residents: c.residents, skilled: sk ?? c.residents, intermediate: sk === null ? 0 : c.residents - sk, assumed: sk === null };
  };

  // Punches (past: the range; future: the last 4 weeks for the weekday averages).
  const tkFrom = mode === "past" ? from : addDaysStr(today, -28);
  const tkTo = mode === "past" ? to : yesterday;
  const tk = ids.length
    ? await db
        .select({ facilityId: timekeepingRecords.facilityId, workDate: timekeepingRecords.workDate, employeeId: timekeepingRecords.employeeId, job: timekeepingRecords.externalJob, hours: sql<number>`coalesce(sum(${timekeepingRecords.hours}), 0)::float` })
        .from(timekeepingRecords)
        .where(and(inArray(timekeepingRecords.facilityId, ids), gte(timekeepingRecords.workDate, tkFrom), lte(timekeepingRecords.workDate, tkTo)))
        .groupBy(timekeepingRecords.facilityId, timekeepingRecords.workDate, timekeepingRecords.employeeId, timekeepingRecords.externalJob)
    : [];
  const empIds = [...new Set(tk.map((t) => t.employeeId).filter((x): x is string => !!x))];
  const primaryJob = new Map<string, string>();
  const empJobs = new Map<string, string[]>();
  for (let i = 0; i < empIds.length; i += 5000) {
    const chunk = empIds.slice(i, i + 5000);
    for (const r of await db.select({ e: employeePositions.employeeId, p: employeePositions.positionId, primary: employeePositions.isPrimary }).from(employeePositions).where(inArray(employeePositions.employeeId, chunk))) {
      empJobs.set(r.e, [...(empJobs.get(r.e) ?? []), r.p]);
      if (r.primary || !primaryJob.has(r.e)) primaryJob.set(r.e, r.p);
    }
  }
  /** A punch's job: the AOD title's job type, else the person's main job type, else the title itself. */
  const punchJob = (title: string | null, employeeId: string | null): { label: string; category: StateCategory; positionId: string | null } => {
    const t = title?.trim();
    const p = t ? posByName.get(t.toLowerCase()) : undefined;
    if (p) return { label: p.name, category: stateCategoryOf(p), positionId: p.id };
    if (t) return { label: t, category: autoStateCategory("", t), positionId: null };
    const pj = employeeId ? primaryJob.get(employeeId) : undefined;
    const pp = pj ? posById.get(pj) : undefined;
    return pp ? { label: pp.name, category: stateCategoryOf(pp), positionId: pp.id } : { label: "Unknown job", category: "none", positionId: null };
  };

  // Staff who don't clock in: people whose main job has set weekday hours.
  const setPos = pos.filter((p) => Number(p.assumed ?? 0) > 0);
  const setPeople = setPos.length && ids.length
    ? await db
        .select({ id: employees.id, facilityId: employees.homeFacilityId, status: employees.employmentStatus, hire: employees.hireDate, term: employees.terminationDate, positionId: employeePositions.positionId })
        .from(employees)
        .innerJoin(employeePositions, and(eq(employeePositions.employeeId, employees.id), eq(employeePositions.isPrimary, true)))
        .where(and(eq(employees.organizationId, orgId), inArray(employees.homeFacilityId, ids), inArray(employeePositions.positionId, setPos.map((p) => p.id))))
    : [];
  const setIds = new Set(setPeople.map((p) => p.id));
  const punchedDays = new Set(tk.filter((t) => t.employeeId && setIds.has(t.employeeId) && t.hours).map((t) => `${t.employeeId}|${t.workDate}`));
  /** Set-hours lines for a building and day (`skipPunched`: only people without punches that day). */
  const setLines = (fid: string, d: string, skipPunched: boolean) => {
    const dw = dayOfWeek(d);
    if (dw === 0 || dw === 6) return [];
    const out: JobLine[] = [];
    for (const e of setPeople) {
      if (e.facilityId !== fid) continue;
      if (e.hire && e.hire > d) continue;
      if (e.term ? e.term < d : e.status !== "active") continue;
      if (skipPunched && punchedDays.has(`${e.id}|${d}`)) continue;
      const p = posById.get(e.positionId)!;
      const hours = Number(p.assumed);
      const cat = stateCategoryOf(p);
      const l = out.find((x) => x.job === p.name);
      if (l) {
        l.hours += hours;
        l.counted += hours * STATE_WEIGHT[cat];
      } else out.push({ job: p.name, category: cat, hours, counted: hours * STATE_WEIGHT[cat], source: "set" });
    }
    return out;
  };

  const agency = ids.length ? await (await import("./agency")).agencyShiftsFor(db, orgId, ids, tkFrom, tkTo) : [];
  const notCounted = new Map<string, number>();

  // Per facility-day job lines from punches + agency.
  type Acc = { jobs: Map<string, JobLine>; punches: number };
  const actuals = new Map<string, Acc>();
  const acc = (fid: string, d: string) => {
    const k = `${fid}|${d}`;
    let a = actuals.get(k);
    if (!a) actuals.set(k, (a = { jobs: new Map(), punches: 0 }));
    return a;
  };
  const addLine = (a: Acc, job: string, category: StateCategory, hours: number, source?: JobLine["source"]) => {
    const key = `${job}|${source ?? ""}`;
    const l = a.jobs.get(key) ?? { job, category, hours: 0, counted: 0, source };
    l.hours += hours;
    l.counted += hours * STATE_WEIGHT[category];
    a.jobs.set(key, l);
  };
  const scheduledPositionIds = new Set<string>();
  for (const t of tk) {
    if (!t.facilityId || !t.hours) continue;
    const j = punchJob(t.job, t.employeeId);
    const a = acc(t.facilityId, t.workDate);
    a.punches++;
    addLine(a, j.label, j.category, t.hours);
    if (j.category === "none" && dates.includes(t.workDate)) notCounted.set(j.label, (notCounted.get(j.label) ?? 0) + t.hours);
  }
  for (const s of agency) {
    const cat = agencyStateCategory(s.role);
    addLine(acc(s.facilityId, s.workDate), `Agency ${s.role}`, cat, s.hours, "agency");
  }
  const toCounted = (lines: Iterable<JobLine>) => {
    const h = blank();
    for (const l of lines) addTo(h, l.category, l.hours);
    return h;
  };

  const out: StateFacility[] = [];
  let assumedSkilledDays = 0;

  if (mode === "past") {
    for (const fac of facs) {
      const days = dates.map((d) => {
        const c = censusOf.get(`${fac.id}|${d}`);
        const a = actuals.get(`${fac.id}|${d}`);
        const sp = c ? split(c) : { residents: 0, skilled: 0, intermediate: 0, assumed: false };
        if (c && sp.assumed) assumedSkilledDays++;
        const jobs = a ? [...a.jobs.values(), ...setLines(fac.id, d, true)] : [];
        const base = { date: d, residents: sp.residents, skilled: sp.skilled, intermediate: sp.intermediate, assumedSkilled: sp.assumed, actual: toCounted(jobs), jobs };
        if (!c) return finishDay({ ...base, note: "No census for this day" }, "nodata");
        if (!a || !a.punches) return finishDay({ ...base, note: "No punches imported for this day" }, "nodata");
        return finishDay(base);
      });
      out.push({ id: fac.id, code: fac.code, name: fac.name, days, summary: summarize(days) });
    }
  } else {
    // Schedule: shifts in the range with their filled slots.
    const sh = ids.length
      ? await db
          .select({ id: shifts.id, facilityId: shifts.facilityId, positionId: shifts.positionId, workDate: shifts.workDate, startsAt: shifts.startsAt, endsAt: shifts.endsAt, paidHours: shifts.paidHours, requiredCount: shifts.requiredCount })
          .from(shifts)
          .where(and(inArray(shifts.facilityId, ids), eq(shifts.status, "active"), gte(shifts.workDate, from), lte(shifts.workDate, to)))
      : [];
    const shiftIds = sh.map((s) => s.id);
    const asg = shiftIds.length ? await db.select({ shiftId: shiftAssignments.shiftId, employeeId: shiftAssignments.employeeId }).from(shiftAssignments).where(and(inArray(shiftAssignments.shiftId, shiftIds), eq(shiftAssignments.status, "assigned"))) : [];
    const book = shiftIds.length ? await db.select({ shiftId: agencyBookings.shiftId, kind: agencyBookings.kind }).from(agencyBookings).where(and(inArray(agencyBookings.shiftId, shiftIds), eq(agencyBookings.status, "booked"))) : [];
    const asgEmp = [...new Set(asg.map((a) => a.employeeId).filter((e) => !empJobs.has(e)))];
    for (let i = 0; i < asgEmp.length; i += 5000)
      for (const r of await db.select({ e: employeePositions.employeeId, p: employeePositions.positionId }).from(employeePositions).where(inArray(employeePositions.employeeId, asgEmp.slice(i, i + 5000)))) empJobs.set(r.e, [...(empJobs.get(r.e) ?? []), r.p]);
    const asgBy = new Map<string, string[]>();
    for (const a of asg) asgBy.set(a.shiftId, [...(asgBy.get(a.shiftId) ?? []), a.employeeId]);
    const bookBy = new Map<string, string[]>();
    for (const b of book) bookBy.set(b.shiftId, [...(bookBy.get(b.shiftId) ?? []), b.kind]);
    // Job types that are on the schedule (and the ones that fill them): their punches aren't added again as averages.
    for (const s of sh) scheduledPositionIds.add(s.positionId);
    for (const p of pos) if ((p.alsoFills ?? []).some((x) => scheduledPositionIds.has(x))) scheduledPositionIds.add(p.id);
    /** An assigned person's category on a shift: the job of theirs that fills it (RN before LPN), else the slot's. */
    const personCategory = (employeeId: string, shiftPositionId: string): StateCategory => {
      const jobs = (empJobs.get(employeeId) ?? []).filter((id) => id === shiftPositionId || (posById.get(id)?.alsoFills ?? []).includes(shiftPositionId)).map(catOfPos);
      for (const c of RANK) if (jobs.includes(c) && c !== "none") return c;
      return slotCategory(shiftPositionId);
    };
    const meal = mealMinutes / 60;
    const slotHours = (s: (typeof sh)[number]) => {
      const len = (s.endsAt.getTime() - s.startsAt.getTime()) / 3_600_000;
      const paid = Number(s.paidHours);
      // Only take the meal off when the shift's paid hours still include it.
      return len >= 6 && paid >= len - 0.01 ? Math.max(0, paid - meal) : paid;
    };

    // Weekday averages of the job types that aren't on the schedule (last 4 weeks with punches).
    const avgLines = new Map<string, Map<string, JobLine>>(); // `${fid}|${dow}` -> lines (summed; divided below)
    const avgDays = new Map<string, Set<string>>();
    for (const [k, a] of actuals) {
      const [fid, d] = k.split("|");
      if (!a.punches) continue;
      const dk = `${fid}|${dayOfWeek(d)}`;
      avgDays.set(dk, (avgDays.get(dk) ?? new Set()).add(d));
    }
    for (const t of tk) {
      if (!t.facilityId || !t.hours) continue;
      if (t.employeeId && setIds.has(t.employeeId)) continue; // counted at their set hours instead
      const j = punchJob(t.job, t.employeeId);
      if (j.category === "none" || (j.positionId && scheduledPositionIds.has(j.positionId))) continue;
      const dk = `${t.facilityId}|${dayOfWeek(t.workDate)}`;
      const m = avgLines.get(dk) ?? new Map<string, JobLine>();
      const l = m.get(j.label) ?? { job: j.label, category: j.category, hours: 0, counted: 0, source: "average" as const };
      l.hours += t.hours;
      m.set(j.label, l);
      avgLines.set(dk, m);
    }

    for (const fac of facs) {
      // Trailing census average (skilled and intermediate separately).
      const recent = census.filter((c) => c.facilityId === fac.id && c.date <= yesterday).sort((a, b) => b.date.localeCompare(a.date)).slice(0, basisDays);
      const n = recent.length;
      const sum = recent.reduce((a, c) => {
        const s = split(c);
        if (s.assumed) assumedSkilledDays++;
        return { residents: a.residents + s.residents, skilled: a.skilled + s.skilled, intermediate: a.intermediate + s.intermediate, assumed: a.assumed || s.assumed };
      }, { residents: 0, skilled: 0, intermediate: 0, assumed: false });
      const fsh = sh.filter((s) => s.facilityId === fac.id);
      const days = dates.map((d) => {
        const jobs = new Map<string, JobLine>();
        const put = (job: string, category: StateCategory, hours: number, source: JobLine["source"]) => {
          const key = `${job}|${source}`;
          const l = jobs.get(key) ?? { job, category, hours: 0, counted: 0, source };
          l.hours += hours;
          l.counted += hours * STATE_WEIGHT[category];
          jobs.set(key, l);
        };
        const dayShifts = fsh.filter((s) => s.workDate === d);
        for (const s of dayShifts) {
          const h = slotHours(s);
          const people = asgBy.get(s.id) ?? [];
          const booked = bookBy.get(s.id) ?? [];
          for (const e of people) {
            const c = personCategory(e, s.positionId);
            put(STATE_LABEL_SCHEDULED[c] ?? "Scheduled", c, h, "scheduled");
          }
          const slotCat = slotCategory(s.positionId);
          for (const k of booked) put(k === "staff" ? `Fill-in (${posById.get(s.positionId)?.name ?? "staff"})` : `Agency (${posById.get(s.positionId)?.name ?? "slot"})`, slotCat, h, k === "staff" ? "scheduled" : "agency");
          const open = Math.max(0, s.requiredCount - people.length - booked.length);
          if (open) put(`Open ${posById.get(s.positionId)?.name ?? "slots"}`, slotCat, h * open, "open");
        }
        const dk = `${fac.id}|${dayOfWeek(d)}`;
        const nd = avgDays.get(dk)?.size ?? 0;
        for (const l of avgLines.get(dk)?.values() ?? []) if (nd) put(l.job, l.category, l.hours / nd, "average");
        for (const l of setLines(fac.id, d, false)) put(l.job, l.category, l.hours, "set");
        const lines = [...jobs.values()];
        const actual = toCounted(lines.filter((l) => l.source !== "open"));
        const ifFilled = toCounted(lines);
        const residents = n ? sum.residents / n : 0;
        const base = { date: d, residents: r1(residents), skilled: n ? r1(sum.skilled / n) : 0, intermediate: n ? r1(sum.intermediate / n) : 0, assumedSkilled: sum.assumed, actual, ifFilled, jobs: lines };
        if (!n) return finishDay({ ...base, note: "No recent census to forecast from" }, "nodata");
        if (!dayShifts.length) return finishDay({ ...base, note: "No schedule for this day yet" }, "nodata");
        return finishDay(base);
      });
      out.push({ id: fac.id, code: fac.code, name: fac.name, days, summary: summarize(days) });
    }
  }

  return {
    mode,
    from,
    to,
    dates,
    basisDays,
    mealMinutes,
    facilities: out,
    notCounted: [...notCounted].map(([job, hours]) => ({ job, hours: r1(hours) })).sort((a, b) => b.hours - a.hours).slice(0, 15),
    assumedSkilledDays,
  };
}

const STATE_LABEL_SCHEDULED: Partial<Record<StateCategory, string>> = { rn: "Scheduled RNs", lpn: "Scheduled LPNs", aide: "Scheduled CNAs", other: "Scheduled other direct care" };
