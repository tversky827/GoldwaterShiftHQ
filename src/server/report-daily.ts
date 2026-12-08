/**
 * Daily labor (owner, 2026-12-08): yesterday's worked (clocked) hours for the scheduled job types
 * (at Goldwater: CNA and Nurse) by building, by shift, by job type, against the staffing budget,
 * so overages stand out.
 *
 *   Job types  The slots in each building's staffing budget. A punch counts toward a slot if its job
 *              (the AOD job title, else the person's main job type) is that slot or fills it
 *              (RN and LPN fill Nurse). Other jobs (dietary, housekeeping...) are left out.
 *   Shift      Each punch is matched to the building's shift whose start is closest to the clock-in
 *              (within 3 hours), preferring the shift whose length is closest to the time worked
 *              (so a 6p-6a worker lands on NOC, not 6-10). Anything else is "Other times".
 *   Budget     Staffing budget lines in force that day: people x paid hours of the shift.
 *   Worked     Clocked hours from Attendance on Demand, for punches with that work date.
 */
import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import type { Db } from "@/db";
import { employeePositions, shiftTemplates, staffingBudgetRequirements, staffingBudgetTemplates, timekeepingRecords } from "@/db/schema";
import { AppError } from "./errors";
import { compareShiftTemplates } from "@/lib/shift-order";
import { addDaysStr, dayOfWeek, isDateStr, localDate, localTime } from "@/lib/tz";
import { paidHours } from "./facilities";
import type { Actor } from "./rbac/access";
import { context } from "./reports";

const r2 = (n: number) => Math.round(n * 100) / 100;
const MATCH_WINDOW_MIN = 180;
const toMin = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

export interface DailyRow {
  shiftId: string | null;
  shift: string;
  time: string | null;
  jobId: string;
  job: string;
  budgetPeople: number;
  budgetHours: number;
  workedPeople: number;
  workedHours: number;
  /** Worked minus budget (positive = over). */
  variance: number;
  /** Punches still open (no clock-out yet): not in worked hours. */
  openPunches: number;
}

export interface DailyFacility {
  id: string;
  code: string;
  name: string;
  rows: DailyRow[];
  totals: Omit<DailyRow, "shiftId" | "shift" | "time" | "jobId" | "job">;
  byJob: { jobId: string; job: string; budgetHours: number; workedHours: number; variance: number }[];
}

export async function dailyLaborReport(db: Db, actor: Actor, input: { date?: string; facilityIds?: string[] } = {}, now = new Date()) {
  const ctx0 = await context(db, actor, { preset: "this_week", facilityIds: input.facilityIds }, now);
  const yesterday = addDaysStr(localDate(now, ctx0.org.defaultTimezone), -1);
  const date = input.date ?? yesterday;
  if (!isDateStr(date)) throw new AppError("Choose a valid date.");
  const { facs, m } = ctx0;
  const ids = facs.map((f) => f.id);
  const dow = dayOfWeek(date);
  const out: DailyFacility[] = [];
  if (!ids.length) return { date, yesterday, facilities: out, totals: emptyTotals(), timekeepingAvailable: false };

  const budget = await db
    .select({ facilityId: staffingBudgetTemplates.facilityId, positionId: staffingBudgetRequirements.positionId, shiftId: staffingBudgetRequirements.shiftTemplateId, count: staffingBudgetRequirements.requiredCount })
    .from(staffingBudgetRequirements)
    .innerJoin(staffingBudgetTemplates, eq(staffingBudgetTemplates.id, staffingBudgetRequirements.templateId))
    .where(and(inArray(staffingBudgetTemplates.facilityId, ids), eq(staffingBudgetTemplates.isActive, true), eq(staffingBudgetRequirements.dayOfWeek, dow), lte(staffingBudgetTemplates.effectiveFrom, date), or(isNull(staffingBudgetTemplates.effectiveTo), gte(staffingBudgetTemplates.effectiveTo, date))));
  const templates = (await db.select().from(shiftTemplates).where(inArray(shiftTemplates.facilityId, ids))).sort(compareShiftTemplates);
  const tk = await db
    .select({ facilityId: timekeepingRecords.facilityId, employeeId: timekeepingRecords.employeeId, key: timekeepingRecords.externalEmployeeKey, job: timekeepingRecords.externalJob, punchIn: timekeepingRecords.punchIn, punchOut: timekeepingRecords.punchOut, hours: timekeepingRecords.hours })
    .from(timekeepingRecords)
    .where(and(inArray(timekeepingRecords.facilityId, ids), eq(timekeepingRecords.workDate, date)));
  const empIds = [...new Set(tk.map((t) => t.employeeId).filter((x): x is string => !!x))];
  const mainJob = new Map<string, string>();
  for (let i = 0; i < empIds.length; i += 1000)
    for (const r of await db.select({ e: employeePositions.employeeId, p: employeePositions.positionId, primary: employeePositions.isPrimary }).from(employeePositions).where(inArray(employeePositions.employeeId, empIds.slice(i, i + 1000))))
      if (r.primary || !mainJob.has(r.e)) mainJob.set(r.e, r.p);

  const jobLabel = (id: string) => m.posById.get(id)?.code ?? "?";
  for (const f of facs) {
    const lines = budget.filter((b) => b.facilityId === f.id && b.count > 0);
    const slots = new Set(lines.map((b) => b.positionId));
    const slotFor = (posId: string | undefined) => {
      if (!posId) return undefined;
      if (slots.has(posId)) return posId;
      return (m.posById.get(posId)?.alsoFills ?? []).find((x) => slots.has(x));
    };
    const tpls = templates.filter((t) => t.facilityId === f.id && t.isActive);
    const budgetShiftIds = new Set(lines.map((b) => b.shiftId));
    const candidates = tpls.filter((t) => budgetShiftIds.has(t.id));
    const rows = new Map<string, DailyRow & { people: Set<string> }>();
    const row = (shiftId: string | null, jobId: string) => {
      const k = `${shiftId ?? "other"}|${jobId}`;
      let r = rows.get(k);
      if (!r) {
        const t = shiftId ? tpls.find((x) => x.id === shiftId) : undefined;
        rows.set(k, (r = { shiftId, shift: t?.name ?? "Other times", time: t ? `${t.startTime.slice(0, 5)}–${t.endTime.slice(0, 5)}` : null, jobId, job: jobLabel(jobId), budgetPeople: 0, budgetHours: 0, workedPeople: 0, workedHours: 0, variance: 0, openPunches: 0, people: new Set() }));
      }
      return r;
    };
    for (const b of lines) {
      const t = tpls.find((x) => x.id === b.shiftId);
      if (!t) continue;
      const r = row(t.id, b.positionId);
      r.budgetPeople += b.count;
      r.budgetHours += b.count * paidHours(t.startTime, t.endTime, t.unpaidBreakMinutes);
    }
    for (const p of tk.filter((x) => x.facilityId === f.id)) {
      const pos = m.positionForTitle(p.job)?.id ?? (p.employeeId && !p.job ? mainJob.get(p.employeeId) : undefined);
      const slot = slotFor(pos);
      if (!slot) continue;
      let shiftId: string | null = null;
      if (p.punchIn) {
        const inMin = toMin(localTime(p.punchIn, f.timezone));
        const worked = p.hours !== null ? Number(p.hours) * 60 : null;
        let best = Infinity;
        for (const t of candidates) {
          if (!lines.some((b) => b.shiftId === t.id && b.positionId === slot)) continue;
          const d = Math.abs(inMin - toMin(t.startTime));
          const diff = Math.min(d, 1440 - d);
          if (diff > MATCH_WINDOW_MIN) continue;
          const len = paidHours(t.startTime, t.endTime, t.unpaidBreakMinutes) * 60;
          const cost = diff + (worked === null ? 0 : Math.abs(worked - len) * 0.5);
          if (cost < best) {
            best = cost;
            shiftId = t.id;
          }
        }
      }
      const r = row(shiftId, slot);
      if (p.hours === null || !p.punchOut) r.openPunches++;
      else r.workedHours += Number(p.hours);
      r.people.add(p.employeeId ?? `#${p.key}`);
    }
    if (!rows.size) continue;
    const order = new Map(tpls.map((t, i) => [t.id, i]));
    const list = [...rows.values()]
      .map(({ people, ...r }) => ({ ...r, budgetHours: r2(r.budgetHours), workedHours: r2(r.workedHours), workedPeople: people.size, variance: r2(r.workedHours - r.budgetHours) }))
      .sort((a, b) => (a.shiftId ? (order.get(a.shiftId) ?? 98) : 99) - (b.shiftId ? (order.get(b.shiftId) ?? 98) : 99) || a.job.localeCompare(b.job));
    const byJob = new Map<string, { jobId: string; job: string; budgetHours: number; workedHours: number; variance: number }>();
    for (const r of list) {
      const j = byJob.get(r.jobId) ?? { jobId: r.jobId, job: r.job, budgetHours: 0, workedHours: 0, variance: 0 };
      j.budgetHours = r2(j.budgetHours + r.budgetHours);
      j.workedHours = r2(j.workedHours + r.workedHours);
      j.variance = r2(j.workedHours - j.budgetHours);
      byJob.set(r.jobId, j);
    }
    out.push({ id: f.id, code: f.code, name: f.name, rows: list, totals: sumRows(list), byJob: [...byJob.values()].sort((a, b) => a.job.localeCompare(b.job)) });
  }
  return { date, yesterday, facilities: out, totals: sumRows(out.flatMap((f) => f.rows)), timekeepingAvailable: tk.length > 0 };
}
export type DailyLaborReport = Awaited<ReturnType<typeof dailyLaborReport>>;

function emptyTotals() {
  return { budgetPeople: 0, budgetHours: 0, workedPeople: 0, workedHours: 0, variance: 0, openPunches: 0 };
}
function sumRows(rows: Omit<DailyRow, "shiftId" | "shift" | "time" | "jobId" | "job">[]) {
  const t = emptyTotals();
  for (const r of rows) {
    t.budgetPeople += r.budgetPeople;
    t.budgetHours += r.budgetHours;
    t.workedPeople += r.workedPeople;
    t.workedHours += r.workedHours;
    t.openPunches += r.openPunches;
  }
  t.budgetHours = r2(t.budgetHours);
  t.workedHours = r2(t.workedHours);
  t.variance = r2(t.workedHours - t.budgetHours);
  return t;
}
