/**
 * The Excel file and the short email summary for each report tab, used by scheduled
 * report emails. Built with the permissions of `actor`; every build is an audited export
 * (`report.exported`), exactly like a download.
 */
import type { Db } from "@/db";
import { audit, type AuditContext } from "./audit";
import { AppError, ForbiddenError } from "./errors";
import { facilityScope, type Actor } from "./rbac/access";
import type { DimensionFilter } from "./report-filters";
import { attendanceSheets, buildSheets, local, toXlsx, type Cell, type Sheet } from "./report-exports";
import type { Grain } from "./report-trends";

export const SCHEDULED_REPORTS = {
  daily: "Daily labor",
  trends: "Trends",
  hours: "Hours & PPD",
  position_days: "Hours by day",
  overtime: "Overtime",
  calloffs: "Call-offs",
  attendance: "Attendance",
  state: "State staffing",
  cost: "Labor cost",
} as const;
export type ScheduledReport = keyof typeof SCHEDULED_REPORTS;
export const isScheduledReport = (k: string): k is ScheduledReport => k in SCHEDULED_REPORTS;

/** The report tab's settings saved with a schedule. */
export interface ScheduleParams extends DimensionFilter {
  /** Hours by day: the positions (one table each). */
  jobIds?: string[];
  /** Trends: daily / weekly / biweekly / monthly. */
  grain?: Grain;
}

export interface ScheduledFile {
  filename: string;
  contentType: string;
  body: Buffer;
  /** A few lines for the email body. */
  summary: string[];
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const n = (v: number, d = 1) => v.toLocaleString("en-US", { maximumFractionDigits: d });
const signed = (v: number) => `${v > 0 ? "+" : ""}${n(v)}`;
const money = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const plural = (k: number, one: string, many = `${one}s`) => `${n(k, 0)} ${k === 1 ? one : many}`;

function checkScope(actor: Actor, facilityIds: string[] | undefined) {
  const scope = facilityScope(actor, "reports.export");
  if (scope !== "all" && !scope.length) throw new ForbiddenError("You need permission to export reports.");
  if (scope !== "all" && (facilityIds ?? []).some((id) => !scope.includes(id))) throw new ForbiddenError("That includes buildings you can't export.");
}

/** Builds one report tab for `from`–`to` (Daily labor: the day `to`). */
export async function buildScheduledFile(db: Db, actor: Actor, ctx: AuditContext, report: ScheduledReport, p: ScheduleParams, from: string, to: string): Promise<ScheduledFile> {
  checkScope(actor, p.facilityIds);
  const dims: DimensionFilter = { facilityIds: p.facilityIds, departments: p.departments, jobs: p.jobs, weekdays: p.weekdays };

  if (report === "daily") {
    const { exportDailyLabor } = await import("./report-exports");
    const { dailyLaborReport } = await import("./report-daily");
    const f = await exportDailyLabor(db, actor, ctx, { date: to, facilityIds: p.facilityIds, format: "xlsx" });
    const r = await dailyLaborReport(db, actor, { date: to, facilityIds: p.facilityIds });
    const summary = r.sections.map((s) => `${s.title}: ${n(s.total.day.actual)} h worked vs ${n(s.total.day.budget)} h budget (${signed(s.total.day.variance)} h, ${signed(s.total.day.shiftEq)} shifts)`);
    return { filename: f.filename, contentType: f.contentType, body: f.body as Buffer, summary: summary.length ? summary : ["No budgeted job types for these buildings."] };
  }

  if (report === "state") {
    // The chosen time frame (past days) and the next 14 days, in one file.
    const { exportStateStaffing } = await import("./report-exports");
    const f = await exportStateStaffing(db, actor, ctx, { both: true, from, to, days: 14, facilityIds: p.facilityIds });
    const [past, coming] = f.reports;
    const line = (r: typeof past, word: string) => {
      const data = r.facilities.filter((x) => x.summary.days);
      const short = data.filter((x) => x.summary.daysShort);
      const risk = data.filter((x) => x.summary.total.fineRisk || x.summary.licensed.fineRisk || x.summary.rn.fineRisk);
      return `${word}: ${plural(data.reduce((a, x) => a + x.summary.daysShort, 0), "building-day")} short of ${n(data.reduce((a, x) => a + x.summary.days, 0), 0)}${short.length ? ` (${short.map((x) => x.code).join(", ")})` : ""}${risk.length ? `; more than 10% short: ${risk.map((x) => x.code).join(", ")}` : ""}.`;
    };
    return { filename: f.filename, contentType: f.contentType, body: f.body as Buffer, summary: [line(past, `Past days (${past.from} to ${past.to})`), line(coming, `Coming ${coming.dates.length} days (with today's schedule)`)] };
  }

  if (report === "position_days") {
    if (!p.jobIds?.length) throw new AppError("Choose at least one position.");
    const { exportPositionDays } = await import("./report-exports");
    const { positionDaysReport } = await import("./report-position-days");
    const f = await exportPositionDays(db, actor, ctx, { jobIds: p.jobIds, from, to, facilityIds: p.facilityIds });
    const summary: string[] = [];
    for (const jobId of p.jobIds) {
      const r = await positionDaysReport(db, actor, { jobId, from, to, facilityIds: p.facilityIds });
      if (r.job) summary.push(`${r.job.code}: ${n(r.totals.total.hours)} hours${r.totals.total.overtime ? `, ${n(r.totals.total.overtime)} overtime` : ", no overtime"}`);
    }
    return { filename: f.filename, contentType: f.contentType, body: f.body as Buffer, summary };
  }

  if (report === "trends") {
    const { trendsReport } = await import("./report-trends");
    const r = await trendsReport(db, actor, { ...dims, from, to, grain: p.grain });
    const dollars = r.dollarsAvailable;
    const point = (x: { hours: number; dollars: number | null; agencyHours: number; agencyDollars: number | null; residentDays: number }) => [x.hours, x.agencyHours, ...(dollars ? [x.dollars, x.agencyDollars] : []), x.residentDays || null, x.residentDays ? Math.round((x.hours / x.residentDays) * 100) / 100 : null] as Cell[];
    const head = [{ header: "Hours", numFmt: "0.0" }, { header: "of which agency hours", numFmt: "0.0" }, ...(dollars ? [{ header: "Dollars (estimate)", numFmt: "$#,##0" }, { header: "of which agency $", numFmt: "$#,##0" }] : []), { header: "Resident days" }, { header: "Hours per patient day", numFmt: "0.00" }];
    const company: Sheet = { key: "trends_company", name: "Company", columns: [{ header: "Period", width: 22 }, { header: "From", width: 12 }, { header: "To", width: 12 }, ...head], rows: r.periods.map((x, i) => [x.label + (x.partial ? " (partial)" : ""), x.from, x.to, ...point(r.company[i])]) };
    const buildings: Sheet = { key: "trends_buildings", name: "By building", columns: [{ header: "Building", width: 24 }, { header: "Period", width: 22 }, { header: "From", width: 12 }, { header: "To", width: 12 }, ...head], rows: r.facilities.flatMap((f) => f.periods.map((x, i) => [f.name, x.label + (x.partial ? " (partial)" : ""), x.from, x.to, ...point(f.points[i])])) };
    const jobs: Sheet = { key: "trends_jobs", name: "By job type", columns: [{ header: "Building", width: 24 }, { header: "Job", width: 18 }, { header: "Period", width: 22 }, { header: "Hours", numFmt: "0.0" }, ...(dollars ? [{ header: "Dollars (estimate)", numFmt: "$#,##0" }] : [])], rows: r.facilities.flatMap((f) => f.jobs.flatMap((j) => f.periods.map((x, i) => [f.name, j.job, x.label, j.points[i].hours, ...(dollars ? [j.points[i].dollars] : [])] as Cell[]))) };
    const body = await toXlsx([company, buildings, jobs], [["Shift HQ trends"], ["Grouped by", r.grain], ["Dates", `${r.from} to ${r.to}`], ["Generated by", actor.displayName], [], ["Hours", "Clocked hours from Attendance on Demand."], ...(dollars ? [["Dollars", "Estimate: base pay rate x hours, plus half-time for hours past the weekly overtime threshold. Payroll is the record."] as Cell[]] : [])]);
    await audit(db, ctx, { action: "report.exported", entityType: "report", after: { format: "xlsx", sheet: "trends", grain: r.grain, period: { from: r.from, to: r.to }, facilities: r.facilities.length } });
    const last = r.periods.length - 1;
    const summary = [`${r.periods.length} ${r.grain} periods, ${r.label}.`];
    if (last >= 0) {
      const cur = r.company[last].hours;
      const prev = last > 0 ? r.company[last - 1].hours : null;
      summary.push(`${r.periods[last].label}: ${n(cur)} hours${prev ? ` (${prev ? signed(Math.round(((cur - prev) / prev) * 1000) / 10) : ""}% vs ${r.periods[last - 1].label})` : ""}${dollars && r.company[last].dollars !== null ? `, about ${money(r.company[last].dollars!)}` : ""}`);
    }
    return { filename: `shifthq-trends-${r.grain}-${r.from}-to-${r.to}.xlsx`, contentType: XLSX, body, summary };
  }

  // The tabs built on the labor and attendance reports.
  const { laborReport } = await import("./reports");
  const { attendanceReport } = await import("./report-attendance");
  const filter = { ...dims, preset: "custom" as const, from, to };
  const scope = facilityScope(actor, "reports.export");
  const r = await laborReport(db, actor, filter);
  if (scope !== "all" && r.facilities.some((f) => !scope.includes(f.id))) throw new ForbiddenError("That includes buildings you can't export.");
  const t = r.totals;
  let sheets: Sheet[] = [];
  let summary: string[] = [];
  const needsAttendance = report === "calloffs" || report === "attendance" || report === "cost";
  const a = needsAttendance ? await attendanceReport(db, actor, filter, new Date(), { maxRows: 100_000 }) : null;
  const tt = (iso: string | null) => local(iso ? new Date(iso) : null, a?.timeZone ?? "America/Chicago");

  if (report === "hours") {
    sheets = buildSheets(r).filter((s) => s.key === "summary" || s.key === "overtime");
    summary = [`Budget ${n(t.budgetHours)} h · clocked (CNA/Nurse) ${n(t.nursingClockedHours)} h · ${signed(t.nursingClockedHours - t.budgetHours)} h`, `Nursing hours per patient day: ${t.nursingHppd === null ? "no census" : `${n(t.nursingHppd, 2)} (${r.hppdJobs.map((j) => `${j.code} ${t.hppdByJob[j.id] == null ? "—" : n(t.hppdByJob[j.id]!, 2)}`).join(", ")})`} · overtime ${n(t.overtimeHours)} h`];
  } else if (report === "overtime") {
    sheets = buildSheets(r).filter((s) => s.key === "overtime");
    summary = [`${n(t.overtimeHours)} overtime hours (estimate), ${plural(new Set(r.overtime.map((o) => o.employeeNumber ?? o.name)).size, "person", "people")}.`];
  } else if (report === "calloffs") {
    sheets = [{ key: "calloffs", name: "Call-offs", columns: [{ header: "Facility" }, { header: "Shift starts", width: 18 }, { header: "Employee", width: 26 }, { header: "Job" }, { header: "Reason", width: 30 }, { header: "Outcome" }, { header: "Notice (hours)", numFmt: "0.0" }, { header: "Minutes to cover" }], rows: a!.callOffs.rows.map((c) => [c.facility, tt(c.startsAt), c.employee, c.job, c.reason ?? "", c.status, c.noticeHours, c.minutesToCover]) }];
    const covered = a!.callOffs.rows.filter((c) => c.status === "covered").length;
    summary = [`${plural(a!.callOffs.total, "call-off")}, ${n(covered, 0)} covered.`, ...(a!.callOffsByPerson.length ? [`Most: ${a!.callOffsByPerson.slice(0, 3).map((x) => `${x.employee} (${x.count})`).join(", ")}`] : [])];
  } else if (report === "attendance") {
    sheets = attendanceSheets(a!).filter((s) => ["not_scheduled", "no_punch", "late_early", "missed_punches"].includes(s.key));
    summary = [`Scheduled, no punch: ${n(a!.noShows.total, 0)} · clocked, not scheduled: ${n(a!.unscheduled.total, 0)}`, `Late: ${n(a!.late.total, 0)} · left early: ${n(a!.leftEarly.total, 0)} · missed punches: ${n(a!.missedPunches.total, 0)}`];
  } else if (report === "cost") {
    if (!a!.laborCost) throw new ForbiddenError("Labor cost needs permission to see pay.");
    sheets = attendanceSheets(a!).filter((s) => s.key === "labor_cost");
    const c = a!.laborCost.totals;
    summary = [`About ${money(c.total)} (regular ${money(c.regular)} + overtime premium ${money(c.overtimePremium)}${c.agency ? ` + agency ${money(c.agency)}` : ""}), estimate.`, `${n(c.ratedHours)} of ${n(c.hours)} hours had a pay rate.`];
  }
  const body = await toXlsx(sheets, [[`Shift HQ ${SCHEDULED_REPORTS[report].toLowerCase()}`], ["Dates", `${from} to ${to}`], ["Generated by", actor.displayName], ["Buildings", r.facilities.map((f) => f.name).join(", ")]]);
  await audit(db, ctx, { action: "report.exported", entityType: "report", facilityId: r.facilities.length === 1 ? r.facilities[0].id : null, after: { format: "xlsx", sheet: report, period: { from, to }, facilities: r.facilities.length } });
  const where = r.facilities.length === 1 ? r.facilities[0].code : "all-facilities";
  return { filename: `shifthq-${report}-${where}-${from}-to-${to}.xlsx`, contentType: XLSX, body, summary };
}
