/**
 * Report exports: an Excel workbook (every report, one sheet each, plus an
 * "About" sheet explaining each figure) or a CSV of one report.
 * Requires `reports.export`; every export is written to the audit log
 * (what, which period, which facility; never the data itself).
 * Spreadsheet safety: text cells that start with = + - @ are prefixed with an
 * apostrophe so a spreadsheet never treats them as formulas.
 */
import type { AttendanceReport } from "./report-attendance";
import type { Db } from "@/db";
import { audit, type AuditContext } from "./audit";
import { AppError, ForbiddenError } from "./errors";
import { facilityScope, type Actor } from "./rbac/access";
import { DIM_LABELS, exploreReport, type ExploreDim } from "./report-explore";
import { laborReport, type LaborReport, type ReportFilter } from "./reports";

export type Cell = string | number | null;
export interface Sheet {
  key: string;
  name: string;
  columns: { header: string; width?: number; numFmt?: string }[];
  rows: Cell[][];
}

export const SHEET_KEYS = ["summary", "coverage", "overtime", "open_shifts", "callouts", "not_scheduled", "no_punch", "late_early", "missed_punches", "hours_by_job", "labor_cost", "explore", "punch_detail", "shift_detail"] as const;
export type SheetKey = (typeof SHEET_KEYS)[number];

export const local = (d: Date | null | undefined, tz: string) => {
  if (!d) return "";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour === "24" ? "00" : p.hour}:${p.minute}`;
};
const pctCell = (v: number | null) => (v === null ? null : Math.round(v * 10) / 1000);

export function buildSheets(r: LaborReport): Sheet[] {
  const H = "0.0";
  const P = "0.0%";
  const summary: Sheet = {
    key: "summary",
    name: "Summary",
    columns: [
      { header: "Facility", width: 34 },
      { header: "Code", width: 8 },
      { header: "Budget hours", numFmt: H },
      { header: "Required hours", numFmt: H },
      { header: "Scheduled hours", numFmt: H },
      { header: "Clocked hours", numFmt: H },
      { header: "Approved clocked hours", numFmt: H },
      { header: "Scheduled vs budget", numFmt: P },
      { header: "Clocked vs scheduled", numFmt: P },
      { header: "Resident days (census)" },
      ...r.hppdJobs.map((j) => ({ header: `${j.code} hours per patient day`, numFmt: "0.00" })),
      { header: "Nursing hours per patient day", numFmt: "0.00" },
      { header: "Required openings" },
      { header: "Filled openings" },
      { header: "Fill rate", numFmt: P },
      { header: "Overtime hours (estimate)", numFmt: H },
      { header: "Regional pool hours", numFmt: H },
      { header: "Open shifts published" },
      { header: "Open shifts filled" },
      { header: "Median hours to fill", numFmt: H },
      { header: "Callouts" },
      { header: "Callouts covered" },
      { header: "Median minutes to cover" },
    ],
    rows: [...r.facilities.map((f) => ({ ...f, label: f.name })), { ...r.totals, label: "All selected facilities", code: "" }].map((f) => [
      f.label,
      "code" in f ? (f.code as string) : "",
      f.budgetHours,
      f.requiredHours,
      f.scheduledHours,
      f.clockedHours,
      f.approvedHours,
      pctCell(f.scheduledVsBudget),
      pctCell(f.clockedVsScheduled),
      f.residentDays,
      ...r.hppdJobs.map((j) => f.hppdByJob[j.id] ?? null),
      f.nursingHppd,
      f.requiredSlots,
      f.filledSlots,
      pctCell(f.fillRate),
      f.overtimeHours,
      f.poolHours,
      f.listingsPublished,
      f.listingsFilled,
      f.medianHoursToFill,
      f.callouts,
      f.calloutsCovered,
      f.medianMinutesToCover,
    ]),
  };
  const coverage: Sheet = {
    key: "coverage",
    name: "Coverage",
    columns: [{ header: "Facility", width: 8 }, { header: "Date", width: 12 }, { header: "Starts", width: 17 }, { header: "Ends", width: 17 }, { header: "Position" }, { header: "Required" }, { header: "Filled" }, { header: "Open" }, { header: "Regional pool" }, { header: "Paid hours", numFmt: H }, { header: "Source" }],
    rows: r.detail.shifts.map((s) => [s.facility.code, s.workDate, local(s.startsAt, s.facility.timezone), local(s.endsAt, s.facility.timezone), s.positionCode, s.required, Math.min(s.filled, s.required), Math.max(0, s.required - s.filled), s.poolFilled, s.paid, s.source]),
  };
  const overtime: Sheet = {
    key: "overtime",
    name: "Overtime",
    columns: [{ header: "Employee", width: 26 }, { header: "Employee #" }, { header: "Workweek starting", width: 16 }, { header: "Hours (all facilities)", numFmt: H }, { header: "Overtime hours (estimate)", numFmt: H }, { header: "Facilities", width: 20 }],
    rows: r.overtime.map((o) => [o.name, o.employeeNumber, o.weekStart, o.hours, o.overtime, o.facilities]),
  };
  const open: Sheet = {
    key: "open_shifts",
    name: "Open shifts",
    columns: [{ header: "Facility", width: 8 }, { header: "Published", width: 17 }, { header: "Shift starts", width: 17 }, { header: "Position" }, { header: "Status" }],
    rows: r.detail.listings.map((l) => [l.facility.code, local(l.publishAt, l.facility.timezone), local(l.shiftStart, l.facility.timezone), l.positionCode, l.status]),
  };
  const cos: Sheet = {
    key: "callouts",
    name: "Callouts",
    columns: [{ header: "Facility", width: 8 }, { header: "Reported", width: 17 }, { header: "Shift starts", width: 17 }, { header: "Position" }, { header: "Employee", width: 24 }, { header: "Reason", width: 30 }, { header: "Outcome" }, { header: "Escalation level" }, { header: "Minutes to cover" }],
    rows: r.detail.callouts.map((c) => [c.facility.code, local(c.createdAt, c.facility.timezone), local(c.startsAt, c.facility.timezone), c.positionCode, `${c.first} ${c.last}`, c.reason ?? "", c.status, c.escalationLevel, c.status === "covered" && c.resolvedAt ? Math.round((c.resolvedAt.getTime() - c.createdAt.getTime()) / 60_000) : null]),
  };
  return [summary, coverage, overtime, open, cos];
}

export function aboutRows(r: LaborReport, actor: Actor): Cell[][] {
  return [
    ["Shift HQ labor report"],
    ["Period", r.period.label],
    ["Facilities", r.scope.selected ? (r.facilities[0]?.name ?? "") : `${r.facilities.length} (all you have access to)`],
    ["Generated", local(new Date(), r.timeZone)],
    ["Generated by", actor.displayName],
    [],
    ["Budget hours", "Hours planned in the facility's staffing budget for each day of the period."],
    ["Required hours", "Hours of the shifts actually built for the period (budget plus any extra or callout shifts)."],
    ["Scheduled hours", "Hours of people assigned to those shifts."],
    ["Clocked hours", "Hours punched in timekeeping (Attendance on Demand). Approved = marked approved there."],
    ["Hours per patient day", "Clocked hours on days with a census, divided by residents in house (ending census) summed over those days. Nursing = CNA and Nurse (RN, LPN) hours; Total = every job. Census comes from the daily corporate census email."],
    ["Fill rate", "Filled openings divided by required openings."],
    ["Clocked, not scheduled", "CNA and Nurse punches with no matching shift for that person at that building (people matched to an employee record only)."],
    ["Scheduled, no punch", "Shifts that ended with no punch from the scheduled person and no call-off recorded."],
    ["Late / left early", "First punch more than 7 minutes after the scheduled start / last punch more than 7 minutes before the scheduled end."],
    ["Missed punches", "Clocked in with no clock-out after 16 hours."],
    ["Labor cost (estimate)", "Clocked hours x base hourly rate from Paycor, plus half-time for weekly hours over the overtime threshold. Only for corporate administrators. Payroll remains the official record."],
    ["Overtime (estimate)", `Per person per workweek across ALL facilities: hours over ${r.overtimeThreshold ?? "the overtime threshold"} (clocked hours for past days, scheduled for later), split across facilities by where they worked. ${r.rulesConfirmed ? "" : "The overtime rule is still an example value until confirmed in Settings → Rules. "}Payroll (Paycor) remains the official source.`],
    ["Median hours to fill", "From when an open shift was published to when a pick-up was approved."],
    ["Median minutes to cover", "From when a callout was recorded to when someone picked up the shift."],
  ];
}

const safe = (v: Cell) => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function toCsv(sheet: Sheet): string {
  const esc = (v: Cell) => {
    const s = v === null || v === undefined ? "" : String(safe(v));
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const isPct = sheet.columns.map((c) => c.numFmt === "0.0%");
  const lines = [sheet.columns.map((c) => esc(c.header)).join(","), ...sheet.rows.map((r) => r.map((v, i) => esc(isPct[i] && typeof v === "number" ? Math.round(v * 1000) / 10 : v)).join(","))];
  // Byte-order mark so Excel opens UTF-8 (names with accents) correctly.
  return `﻿${lines.join("\r\n")}\r\n`;
}

export async function toXlsx(sheets: Sheet[], about: Cell[][]): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Shift HQ";
  wb.created = new Date();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = s.columns.map((c) => ({ header: c.header, width: c.width ?? Math.max(10, Math.min(28, c.header.length + 2)), style: c.numFmt ? { numFmt: c.numFmt } : {} }));
    ws.getRow(1).font = { bold: true };
    for (const r of s.rows) ws.addRow(r.map(safe));
    if (s.key === "summary" && s.rows.length) ws.getRow(s.rows.length + 1).font = { bold: true };
    if (s.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
  }
  const a = wb.addWorksheet("About");
  a.columns = [{ width: 26 }, { width: 110 }];
  for (const r of about) a.addRow(r.map(safe));
  a.getRow(1).font = { bold: true, size: 14 };
  a.getColumn(2).alignment = { wrapText: true, vertical: "top" };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Attendance sheets (and labor cost when the report includes it, i.e. pay.view). */
export function attendanceSheets(a: AttendanceReport): Sheet[] {
  const t = (iso: string | null) => local(iso ? new Date(iso) : null, a.timeZone);
  const sheets: Sheet[] = [
    { key: "not_scheduled", name: "Clocked, not scheduled", columns: [{ header: "In", width: 18 }, { header: "Out", width: 18 }, { header: "Facility" }, { header: "Employee", width: 26 }, { header: "Job" }, { header: "Hours", numFmt: "0.0" }], rows: a.unscheduled.rows.map((u) => [t(u.punchIn), t(u.punchOut), u.facility, u.employee, u.job, u.hours]) },
    { key: "no_punch", name: "Scheduled, no punch", columns: [{ header: "Shift start", width: 18 }, { header: "Shift end", width: 18 }, { header: "Facility" }, { header: "Employee", width: 26 }, { header: "Job" }], rows: a.noShows.rows.map((s) => [t(s.startsAt), t(s.endsAt), s.facility, s.employee, s.job]) },
    { key: "late_early", name: "Late and left early", columns: [{ header: "Type" }, { header: "Scheduled", width: 18 }, { header: "Punch", width: 18 }, { header: "Facility" }, { header: "Employee", width: 26 }, { header: "Job" }, { header: "Minutes" }], rows: [...a.late.rows.map((s) => ["Late", t(s.startsAt), t(s.punchIn), s.facility, s.employee, s.job, s.minutes] as Cell[]), ...a.leftEarly.rows.map((s) => ["Left early", t(s.endsAt), t(s.punchOut), s.facility, s.employee, s.job, s.minutes] as Cell[])] },
    { key: "missed_punches", name: "Missed punches", columns: [{ header: "Clocked in", width: 18 }, { header: "Facility" }, { header: "Employee", width: 26 }, { header: "Job" }], rows: a.missedPunches.rows.map((m) => [t(m.punchIn), m.facility, m.employee, m.job]) },
    { key: "hours_by_job", name: "Hours by job type", columns: [{ header: "Job", width: 26 }, { header: "Nursing" }, ...a.facilityCodes.map((c) => ({ header: c, numFmt: "0.0" })), { header: "Total", numFmt: "0.0" }], rows: a.hoursByJob.map((j) => [j.job, j.nursing ? "Yes" : "", ...a.facilityCodes.map((c) => j.byFacility[c] ?? null), j.total]) },
  ];
  if (a.laborCost)
    sheets.push({
      key: "labor_cost",
      name: "Labor cost (estimate)",
      columns: [{ header: "Facility" }, { header: "Hours", numFmt: "0.0" }, { header: "Hours with a pay rate", numFmt: "0.0" }, { header: "Regular $", numFmt: "$#,##0.00" }, { header: "Overtime premium $", numFmt: "$#,##0.00" }, { header: "Agency hours", numFmt: "0.0" }, { header: "Agency charges $", numFmt: "$#,##0.00" }, { header: "Total $", numFmt: "$#,##0.00" }],
      rows: [...a.laborCost.facilities.map((f) => [f.facility, f.hours, f.ratedHours, f.regular, f.overtimePremium, f.agencyHours, f.agency, f.total] as Cell[]), ["All", a.laborCost.totals.hours, a.laborCost.totals.ratedHours, a.laborCost.totals.regular, a.laborCost.totals.overtimePremium, a.laborCost.totals.agencyHours, a.laborCost.totals.agency, a.laborCost.totals.total]],
    });
  return sheets;
}

/** Explore sheets: the current grouping, plus every punch and assigned shift behind it. */
export async function exploreSheets(db: Db, actor: Actor, filter: ReportFilter, by: ExploreDim): Promise<Sheet[]> {
  const H = "0.0";
  const g = await exploreReport(db, actor, filter, by);
  const d = await exploreReport(db, actor, filter, "records", new Date(), { maxRecords: 200_000 });
  const t = (iso: string | null) => local(iso ? new Date(iso) : null, d.timeZone);
  return [
    {
      key: "explore",
      name: `By ${DIM_LABELS[by].toLowerCase()}`.slice(0, 31),
      columns: [{ header: DIM_LABELS[by], width: 30 }, { header: "Budget hours", numFmt: H }, { header: "Scheduled hours", numFmt: H }, { header: "Open hours", numFmt: H }, { header: "Clocked hours", numFmt: H }, { header: "People clocked" }, { header: "Punches" }, { header: "Resident days" }, { header: "Hours per patient day", numFmt: "0.00" }],
      rows: [...g.rows.map((r) => [r.sub ? `${r.label} (${r.sub})` : r.label, r.budget, r.scheduled, r.open, r.clocked, r.people, r.punches, r.residentDays || null, r.hppd] as Cell[]), ["Total", g.totals.budget, g.totals.scheduled, g.totals.open, g.totals.clocked, g.totals.people, g.totals.punches, g.totals.residentDays || null, g.totals.hppd]],
    },
    {
      key: "punch_detail",
      name: "Punches",
      columns: [{ header: "Work date", width: 12 }, { header: "Facility" }, { header: "Employee", width: 26 }, { header: "Job", width: 18 }, { header: "Department", width: 18 }, { header: "In", width: 18 }, { header: "Out", width: 18 }, { header: "Hours", numFmt: "0.00" }, { header: "Approved" }],
      rows: d.records!.punches.rows.map((p) => [p.date, p.facility, p.employee, p.job, p.dept, t(p.punchIn), t(p.punchOut), p.hours, p.approved === null ? "" : p.approved ? "Yes" : "No"]),
    },
    {
      key: "shift_detail",
      name: "Scheduled shifts",
      columns: [{ header: "Work date", width: 12 }, { header: "Facility" }, { header: "Shift", width: 16 }, { header: "Job" }, { header: "Department", width: 18 }, { header: "Employee", width: 26 }, { header: "Starts", width: 18 }, { header: "Ends", width: 18 }, { header: "Paid hours", numFmt: "0.00" }],
      rows: d.records!.assignments.rows.map((a) => [a.date, a.facility, a.shift, a.job, a.dept, a.employee, t(a.startsAt), t(a.endsAt), a.hours]),
    },
  ];
}

export async function exportReport(db: Db, actor: Actor, ctx: AuditContext, input: { filter: ReportFilter; format: "xlsx" | "csv"; sheet?: SheetKey; by?: ExploreDim }) {
  const scope = facilityScope(actor, "reports.export");
  if (scope !== "all" && !scope.length) throw new ForbiddenError();
  const chosen = [...(input.filter.facilityIds ?? []), ...(input.filter.facilityId ? [input.filter.facilityId] : [])];
  if (scope !== "all" && chosen.some((id) => !scope.includes(id))) throw new ForbiddenError();
  // Without org-wide export rights, an "all facilities" export is limited to the facilities you can export.
  const report = await laborReport(db, actor, input.filter);
  if (scope !== "all" && report.facilities.some((f) => !scope.includes(f.id))) throw new ForbiddenError("You can export reports only for your own facilities. Choose one facility.");
  const { attendanceReport } = await import("./report-attendance");
  const exploreOnly = input.format === "csv" && ["explore", "punch_detail", "shift_detail"].includes(input.sheet ?? "");
  const sheets = exploreOnly
    ? await exploreSheets(db, actor, input.filter, input.by ?? "facility")
    : [...buildSheets(report), ...attendanceSheets(await attendanceReport(db, actor, input.filter, new Date(), { maxRows: 100_000 })), ...(await exploreSheets(db, actor, input.filter, input.by ?? "facility"))];
  const stamp = `${report.period.from}_to_${report.period.to}`;
  const where = chosen.length === 1 ? (report.facilities[0]?.code ?? "facility") : chosen.length > 1 ? `${report.facilities.length}-facilities` : "all-facilities";
  let out: { filename: string; contentType: string; body: Buffer | string };
  if (input.format === "csv") {
    const s = sheets.find((x) => x.key === (input.sheet ?? "summary"));
    if (!s) throw new AppError("Unknown report.");
    out = { filename: `shifthq-${s.key.replace("_", "-")}-${where}-${stamp}.csv`, contentType: "text/csv; charset=utf-8", body: toCsv(s) };
  } else {
    out = { filename: `shifthq-labor-report-${where}-${stamp}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: await toXlsx(sheets, aboutRows(report, actor)) };
  }
  await audit(db, ctx, { action: "report.exported", entityType: "report", facilityId: report.facilities.length === 1 ? report.facilities[0].id : null, after: { format: input.format, sheet: input.format === "csv" ? (input.sheet ?? "summary") : "all", period: { from: report.period.from, to: report.period.to }, facilities: report.facilities.length, filters: { departments: input.filter.departments ?? [], jobs: input.filter.jobs?.length ?? 0, weekdays: input.filter.weekdays ?? [], employee: !!input.filter.employeeId } } });
  return out;
}

/** Daily labor (CNA/Nurse worked vs budget for one day) as Excel or CSV. Audited like every export. */
export async function exportDailyLabor(db: Db, actor: Actor, ctx: AuditContext, input: { date?: string; facilityIds?: string[]; format: "xlsx" | "csv" }) {
  const scope = facilityScope(actor, "reports.export");
  if (scope !== "all" && !scope.length) throw new ForbiddenError();
  if (scope !== "all" && (input.facilityIds ?? []).some((id) => !scope.includes(id))) throw new ForbiddenError();
  const { dailyLaborReport } = await import("./report-daily");
  const r = await dailyLaborReport(db, actor, input);
  if (scope !== "all" && r.sections.some((x) => x.rows.some((f) => !scope.includes(f.facilityId)))) throw new ForbiddenError("You can export reports only for your own facilities. Choose one facility.");
  const B = ["AM", "PM", "6–10", "NOC"];
  const line = (section: string, name: string, cells: { actual: number; budget: number; variance: number; shiftEq: number; notRun: boolean }[], day: { actual: number; budget: number; variance: number; shiftEq: number }, week: { actual: number; budget: number; variance: number; shiftEq: number }): Cell[] => [
    section,
    name,
    ...cells.flatMap((c): Cell[] => (c.notRun && !c.actual ? ["", "", ""] : [c.actual, c.budget, c.variance])),
    day.actual,
    day.budget,
    day.variance,
    day.shiftEq,
    week.actual,
    week.budget,
    week.variance,
  ];
  const sheet: Sheet = {
    key: "daily",
    name: "Daily labor audit",
    columns: [{ header: "Group", width: 18 }, { header: "Building", width: 18 }, ...B.flatMap((b) => [{ header: `${b} actual h`, numFmt: "0.0" }, { header: `${b} budget h`, numFmt: "0.0" }, { header: `${b} over/under h`, numFmt: "+0.0;-0.0;0" }]), { header: "Day actual h", numFmt: "0.0" }, { header: "Day budget h", numFmt: "0.0" }, { header: "Day over/under h", numFmt: "+0.0;-0.0;0" }, { header: "Day shift-equivalents", numFmt: "+0.0;-0.0;0" }, { header: "7-day actual h", numFmt: "0.0" }, { header: "7-day budget h", numFmt: "0.0" }, { header: "7-day over/under h", numFmt: "+0.0;-0.0;0" }],
    rows: r.sections.flatMap((s) => [...s.rows.map((x) => line(s.title, x.name, x.cells, x.day, x.week)), line(s.title, "All buildings", s.total.cells, s.total.day, s.total.week)]),
  };
  const people: Sheet = {
    key: "daily_people",
    name: "Who worked",
    columns: [{ header: "Group", width: 18 }, { header: "Building", width: 18 }, { header: "Shift" }, { header: "Name", width: 24 }, { header: "Role", width: 14 }, { header: "In" }, { header: "Out" }, { header: "Hours", numFmt: "0.00" }],
    rows: r.sections.flatMap((s) => s.rows.flatMap((x) => x.people.map((p) => [s.title, x.name, B[p.bucket], p.name, p.role, p.in, p.out, p.hours] as Cell[]))),
  };
  const facilitiesShown = [...new Map(r.sections.flatMap((s) => s.rows.map((x) => [x.facilityId, x.code] as const))).entries()];
  const where = facilitiesShown.length === 1 ? facilitiesShown[0][1] : "all-facilities";
  const out =
    input.format === "csv"
      ? { filename: `shifthq-daily-labor-${where}-${r.date}.csv`, contentType: "text/csv; charset=utf-8", body: toCsv(sheet) as Buffer | string }
      : { filename: `shifthq-daily-labor-${where}-${r.date}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: (await toXlsx([sheet, people], [["Shift HQ daily labor"], ["Date", r.date], ["Generated by", actor.displayName], [], ["Actual hours", "Clocked hours from Attendance on Demand for the job types in each building's staffing budget (RN and LPN count as Nurse). Shifts bucket by clock-in: AM 5-11:59a, PM 12-4:59p, evening/overnight 6-10 (6 h or less) or NOC; hours in a shift a building doesn't run fold into its nearest real shift."], ["Budget hours", "People in the staffing budget for that day x paid hours of the shift."], ["Shift-equivalents", "Over/under hours / the building's shift length."], ["7-day", `Net over/under for ${r.weekFrom} to ${r.date}.`]])) as Buffer | string };
  await audit(db, ctx, { action: "report.exported", entityType: "report", facilityId: facilitiesShown.length === 1 ? facilitiesShown[0][0] : null, after: { format: input.format, sheet: "daily", date: r.date, facilities: facilitiesShown.length } });
  return out;
}

/** Hours by day (one or more positions, every day, per building, with overtime) as Excel. Positions are never added together. Audited like every export. */
export async function exportPositionDays(db: Db, actor: Actor, ctx: AuditContext, input: { jobIds?: string[]; from?: string; to?: string; facilityIds?: string[] }) {
  const scope = facilityScope(actor, "reports.export");
  if (scope !== "all" && !scope.length) throw new ForbiddenError();
  if (scope !== "all" && (input.facilityIds ?? []).some((id) => !scope.includes(id))) throw new ForbiddenError();
  const jobIds = [...new Set(input.jobIds ?? [])].slice(0, 12);
  if (!jobIds.length) throw new AppError("Choose a position first.");
  if (!input.from || !input.to) throw new AppError("Choose a From and To date first.");
  const { positionDaysReport } = await import("./report-position-days");
  type R = Awaited<ReturnType<typeof positionDaysReport>>;
  const reports: (R & { job: NonNullable<R["job"]> })[] = [];
  for (const jobId of jobIds) {
    const r = await positionDaysReport(db, actor, { jobId, from: input.from, to: input.to, facilityIds: input.facilityIds });
    if (!r.job) throw new AppError("That position wasn't found.");
    if (scope !== "all" && r.rows.some((x) => !scope.includes(x.facilityId))) throw new ForbiddenError("You can export reports only for your own facilities. Choose one facility.");
    reports.push(r as R & { job: NonNullable<R["job"]> });
  }
  const first = reports[0];
  const dayLabel = (d: string) => `${new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })} ${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const grid = (key: string, name: string, pick: (c: { hours: number; overtime: number }) => number): Sheet => ({
    key,
    name,
    columns: [{ header: "Position", width: 16 }, { header: "Building", width: 22 }, ...first.days.map((d) => ({ header: dayLabel(d), width: 10, numFmt: "0.0" })), { header: "Total", width: 11, numFmt: "0.0" }],
    rows: reports.flatMap((r) => [...r.rows.map((x): Cell[] => [r.job.code, x.name, ...x.cells.map(pick), pick(x.total)]), ...(r.rows.length > 1 ? [[r.job.code, "All buildings", ...r.totals.cells.map(pick), pick(r.totals.total)] as Cell[]] : [])]),
  });
  const people: Sheet = {
    key: "position_days_people",
    name: "Who worked",
    columns: [{ header: "Position", width: 16 }, { header: "Date", width: 12 }, { header: "Building", width: 22 }, { header: "Name", width: 26 }, { header: "Punch job", width: 16 }, { header: "In", width: 17 }, { header: "Out", width: 17 }, { header: "Hours", numFmt: "0.00" }, { header: "Overtime", numFmt: "0.00" }],
    rows: reports.flatMap((r) => r.rows.flatMap((x) => x.cells.flatMap((c, i) => c.people.map((p): Cell[] => [r.job.code, r.days[i], x.name, p.name, p.job, local(p.punchIn ? new Date(p.punchIn) : null, r.timeZone), local(p.punchOut ? new Date(p.punchOut) : null, r.timeZone), p.hours, p.overtime])))),
  };
  const where = first.rows.length === 1 ? first.rows[0].code : "all-facilities";
  const job = reports.length === 1 ? first.job.code.toLowerCase().replace(/[^a-z0-9]+/g, "-") : `${reports.length}-positions`;
  const about: Cell[][] = [
    ["Shift HQ hours by day"],
    ["Positions", reports.map((r) => r.job.name || r.job.code).join(", ")],
    ["Dates", `${first.from} to ${first.to}`],
    ["Generated by", actor.displayName],
    [],
    ["Hours", "Clocked hours from Attendance on Demand for punches of each position (a slot type such as Nurse includes the job types that fill it, e.g. RN and LPN). Each position has its own rows; positions are never added together."],
    ["Overtime", `Hours past the weekly overtime threshold${first.threshold ? ` (${first.threshold} h)` : ""}. Each person's punches at every building and in every job are added up in time order through the workweek; the hours after the threshold count as overtime on the day, building and position they were worked. An estimate; payroll is the record.`],
  ];
  const out = { filename: `shifthq-hours-by-day-${job}-${where}-${first.from}-to-${first.to}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: (await toXlsx([grid("position_days", "Hours", (c) => c.hours), grid("position_days_ot", "Overtime", (c) => c.overtime), people], about)) as Buffer | string };
  await audit(db, ctx, { action: "report.exported", entityType: "report", facilityId: first.rows.length === 1 ? first.rows[0].facilityId : null, after: { format: "xlsx", sheet: "position_days", jobs: reports.map((r) => r.job.code), period: { from: first.from, to: first.to }, facilities: first.rows.length } });
  return out;
}

/** State staffing (Illinois minimum direct-care hours) as Excel: a summary, every day, and the hours behind each day. Audited. */
export async function exportStateStaffing(db: Db, actor: Actor, ctx: AuditContext, input: { mode?: "past" | "future"; from?: string; to?: string; days?: number; basisDays?: number; facilityIds?: string[]; both?: boolean }) {
  const scope = facilityScope(actor, "reports.export");
  if (scope !== "all" && !scope.length) throw new ForbiddenError();
  if (scope !== "all" && (input.facilityIds ?? []).some((id) => !scope.includes(id))) throw new ForbiddenError();
  const { stateStaffingReport } = await import("./report-state-staffing");
  const { STATE_CATEGORY_LABEL } = await import("@/lib/state-staffing");
  const facilityIds = input.facilityIds?.length ? input.facilityIds : scope === "all" ? undefined : scope;
  const reports = input.both
    ? [await stateStaffingReport(db, actor, { mode: "past", from: input.from, to: input.to, facilityIds }), await stateStaffingReport(db, actor, { mode: "future", days: input.days ?? 14, basisDays: input.basisDays, facilityIds })]
    : [await stateStaffingReport(db, actor, { mode: input.mode, from: input.from, to: input.to, days: input.days, basisDays: input.basisDays, facilityIds })];
  const label = (m: string) => (m === "past" ? "Past" : "Coming");
  const pct = (v: number | null) => (v === null ? null : v / 100);
  const summary: Sheet = {
    key: "state_summary",
    name: "Summary",
    columns: [{ header: "Days", width: 10 }, { header: "Building", width: 24 }, { header: "Days with data" }, { header: "Days short" }, { header: "Hours per resident", numFmt: "0.00" }, { header: "Required per resident", numFmt: "0.00" }, ...["Total", "Licensed", "RN"].flatMap((c) => [{ header: `${c}: days short` }, { header: `${c}: missing h`, numFmt: "0.0" }, { header: `${c}: % short on those days`, numFmt: "0.0%" }, { header: `${c}: over 10%?` }])],
    rows: reports.flatMap((r) => r.facilities.map((f): Cell[] => [label(r.mode), f.name, f.summary.days, f.summary.daysShort, f.summary.avgHprd, f.summary.avgRequiredHprd, ...[f.summary.total, f.summary.licensed, f.summary.rn].flatMap((s): Cell[] => [s.daysShort, s.missing, pct(s.deviation), s.fineRisk ? "Yes" : "No"])])),
  };
  const byDay: Sheet = {
    key: "state_days",
    name: "By day",
    columns: [{ header: "Days", width: 10 }, { header: "Building", width: 24 }, { header: "Date", width: 12 }, { header: "Status", width: 10 }, { header: "Residents", numFmt: "0.0" }, { header: "Skilled", numFmt: "0.0" }, { header: "Intermediate", numFmt: "0.0" }, { header: "Required h", numFmt: "0.0" }, { header: "Counted h", numFmt: "0.0" }, { header: "Over / short h", numFmt: "0.0" }, { header: "Licensed required h", numFmt: "0.0" }, { header: "Licensed counted h", numFmt: "0.0" }, { header: "RN required h", numFmt: "0.0" }, { header: "RN counted h", numFmt: "0.0" }, { header: "If all filled h", numFmt: "0.0" }, { header: "Note", width: 34 }],
    rows: reports.flatMap((r) => r.facilities.flatMap((f) => f.days.map((d): Cell[] => [label(r.mode), f.name, d.date, d.status === "nodata" ? "No data" : d.status === "short" ? "Short" : "Met", d.residents, d.skilled, d.intermediate, d.required, d.status === "nodata" ? null : d.actual.total, d.status === "nodata" ? null : Math.round((d.actual.total - d.required) * 10) / 10, d.licensedRequired, d.status === "nodata" ? null : d.actual.licensed, d.rnRequired, d.status === "nodata" ? null : d.actual.rn, d.ifFilled ? d.ifFilled.total : null, d.note ?? (d.assumedSkilled ? "No Medicare count in census: all counted as skilled" : null)]))),
  };
  const SOURCE: Record<string, string> = { scheduled: "Schedule", agency: "Agency", open: "Open slot", average: "Weekday average" };
  const jobs: Sheet = {
    key: "state_jobs",
    name: "Hours by job",
    columns: [{ header: "Days", width: 10 }, { header: "Building", width: 24 }, { header: "Date", width: 12 }, { header: "Job", width: 26 }, { header: "Counts as", width: 30 }, { header: "From", width: 16 }, { header: "Hours", numFmt: "0.0" }, { header: "Counted h", numFmt: "0.0" }],
    rows: reports.flatMap((r) => r.facilities.flatMap((f) => f.days.flatMap((d) => d.jobs.map((j): Cell[] => [label(r.mode), f.name, d.date, j.job, STATE_CATEGORY_LABEL[j.category], j.source ? SOURCE[j.source] : "Punches", j.hours, j.counted])))),
  };
  const first = reports[0];
  const about: Cell[][] = [
    ["Shift HQ state staffing (Illinois minimum direct-care hours)"],
    ...reports.map((r): Cell[] => [label(r.mode), r.mode === "past" ? `${r.from} to ${r.to}` : `${r.from} to ${r.to} (census = average of the last ${r.basisDays} census days)`]),
    ["Generated by", actor.displayName],
    [],
    ["Requirement", "3.8 h per skilled resident + 2.5 h per intermediate resident each day; at least 25% by licensed nurses (RN/LPN) and 10% by RNs (210 ILCS 45/3-202.05, 77 Ill. Adm. Code 300.1230)."],
    ["Skilled", "Straight Medicare A residents (census MCR column); everyone else in house is intermediate. Days without an MCR count count everyone as skilled."],
    ["Counted", "RN, LPN, CNA and other direct care at 100%, Director of Nursing at 50%, social services / activities director at 30% (Settings > Classifications). Agency shifts count."],
    ["Past", "Clocked hours from Attendance on Demand (meals clocked out) + agency paid hours. Days without a census or punches are 'No data'."],
    ["Coming", `Filled schedule slots at paid hours less ${first.mealMinutes} min meal (shifts 6 h+), plus job types not on the schedule at their weekday average over the last 4 weeks.`],
    ["% short", "Missing hours / required hours on the days that fell short only; the state fines a category only when this is over 10%. An estimate; the state uses PBJ and your self-reported census."],
  ];
  const where = first.facilities.length === 1 ? first.facilities[0].code : "all-facilities";
  const out = { filename: `shifthq-state-staffing-${input.both ? "past-and-coming" : first.mode}-${where}-${first.from}-to-${reports.at(-1)!.to}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: (await toXlsx([summary, byDay, jobs], about)) as Buffer | string };
  await audit(db, ctx, { action: "report.exported", entityType: "report", facilityId: first.facilities.length === 1 ? first.facilities[0].id : null, after: { format: "xlsx", sheet: "state", modes: reports.map((r) => r.mode), period: { from: first.from, to: reports.at(-1)!.to }, facilities: first.facilities.length } });
  return { ...out, reports };
}
