import { BarChart3, Download } from "lucide-react";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db";
import { cn } from "@/lib/utils";
import { requirePermission } from "@/server/context";
import { can } from "@/server/rbac/access";
import { listFacilities } from "@/server/facilities";
import { laborReport } from "@/server/reports";
import { DateRange, ExportMenu, ReportBuildings, ReportFilters } from "./filters";
import { AttendanceViews } from "./attendance-views";
import { attendanceReport, type AttendanceReport } from "@/server/report-attendance";
import { filterOptions } from "@/server/report-explore";
import { parseDimensionFilter } from "@/server/report-filters";
import { DailyView } from "./daily-view";
import { dailyLaborReport } from "@/server/report-daily";
import { reportHref, type FilterState } from "./href";
import { Big, Headline, ReportTable, toneFor } from "./report-ui";
import { trendsReport, type Grain, type TrendsReport } from "@/server/report-trends";
import { TrendsView } from "./trends-view";
import { positionDaysReport, type PositionDaysReport } from "@/server/report-position-days";
import { PositionDaysView, PositionPicker } from "./position-days-view";
import { configuredChannels } from "@/server/notifications";
import { ScheduleEmailButton, type ScheduleValues } from "./schedule-email";
import { facilityScope } from "@/server/rbac/access";
import { quarterOf, stateStaffingReport, stateStaffingToday } from "@/server/report-state-staffing";
import { addDaysStr, isDateStr } from "@/lib/tz";
import { StateDayPicker, StateView } from "./state-view";
import { WEEKDAY_NAMES } from "@/server/report-filters";

/** Tabs, in the order people use them. Daily labor is the default. */
const VIEWS = [
  { key: "daily", label: "Daily labor", title: "Staffing vs budget", subtitle: "" },
  { key: "trends", label: "Trends", title: "Labor trends", subtitle: "Labor dollars and hours per building, period by period. Tap a building for the detail by job." },
  { key: "hours", label: "Hours & PPD", title: "Hours vs budget", subtitle: "CNA and Nurse clocked hours against the staffing budget, and hours per patient day, for each building." },
  { key: "daybyday", label: "Hours by day", title: "Hours by day", subtitle: "Clocked hours for every day, building by building, with overtime. Pick one or more positions; each gets its own table." },
  { key: "overtime", label: "Overtime", title: "Overtime", subtitle: "People over the weekly overtime threshold, counting every building they worked in." },
  { key: "calloffs", label: "Call-offs", title: "Call-offs", subtitle: "Shifts people called off from, how much notice they gave, and whether the shift got covered." },
  { key: "attendance", label: "Attendance", title: "Attendance", subtitle: "Punches that don't match the schedule: no-shows, unscheduled clock-ins, late, left early and missed punches." },
  { key: "state", label: "State staffing", title: "State minimum staffing", subtitle: "Illinois direct-care hours per resident, building by building: days you fell short, and how the schedule compares for the days ahead." },
  { key: "cost", label: "Labor cost", title: "Labor cost", subtitle: "Estimated dollars from clocked hours and each person's Paycor pay rate." },
] as const;
type ViewKey = (typeof VIEWS)[number]["key"];

export const metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(Math.round(v)).toLocaleString("en-US")}`;
const pctOf = (v: number, of: number) => (of > 0 ? `${v >= 0 ? "+" : "−"}${Math.abs(Math.round((v / of) * 1000) / 10)}%` : "");

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("reports.view");
  const raw = await searchParams;
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) usp.append(k, x);
  const view = (VIEWS.some((v) => v.key === usp.get("view")) ? usp.get("view") : "daily") as ViewKey;
  const payView = can(actor, "pay.view");
  const meta = VIEWS.find((v) => v.key === view)!;
  const dims = parseDimensionFilter(usp);
  delete dims.employeeId;
  const db = await getDb();

  if (view === "daily") {
    let d;
    try {
      d = await dailyLaborReport(db, actor, { date: usp.get("day") || undefined, facilityIds: dims.facilityIds });
    } catch (err) {
      return <EmptyState icon={<BarChart3 />} title="Couldn't build this report" description={(err as Error).message} />;
    }
    const dq = new URLSearchParams({ day: d.date });
    for (const f of dims.facilityIds ?? []) dq.append("fac", f);
    const tabState: FilterState = { preset: "custom", from: usp.get("from") ?? "", to: usp.get("to") ?? "", fac: dims.facilityIds ?? [], dept: [], job: [], dow: [], emp: null, view: "daily" };
    const facs = (await listFacilities(db, actor)).filter((f) => f.isActive && can(actor, "reports.view", { facilityId: f.id }));
    const buildings = facs.length > 1 ? <ReportBuildings state={{ ...tabState, day: usp.get("day") || undefined }} options={{ facilities: facs.map((f) => ({ id: f.id, code: f.code, name: f.name })), departments: [], jobs: [] }} /> : null;
    const names = dims.facilityIds?.length ? facs.filter((f) => dims.facilityIds!.includes(f.id)).map((f) => f.name).join(", ") : "All buildings";
    const schedule = can(actor, "reports.export") ? (
      <ScheduleEmailButton
        values={{ report: "daily", reportName: "Daily labor", params: { facilityIds: dims.facilityIds }, summary: [["Buildings", names]], frequency: "daily", recipients: [actor.email] }}
        emailReady={configuredChannels().includes("email")}
        anyAddress={facilityScope(actor, "reports.export") === "all"}
      />
    ) : null;
    return <DailyView r={d} buildings={buildings} schedule={schedule} exportHref={can(actor, "reports.export") ? `/api/reports/export?format=xlsx&sheet=daily&${dq}` : null} tabs={<Tabs state={tabState} view={view} payView={payView} />} />;
  }

  if (view === "state") {
    // One day at a time (past = clocked hours, today onward = forecast from the schedule) + the quarter so far.
    const today = await stateStaffingToday(db, actor);
    const yesterday = addDaysStr(today, -1);
    const first = addDaysStr(today, -92);
    const last = addDaysStr(today, 27);
    const asked = usp.get("day") ?? "";
    let day = isDateStr(asked) && asked >= first && asked <= last ? asked : yesterday;
    let dayReport, quarter;
    let q = quarterOf(day < today ? day : yesterday);
    try {
      if (day < today) {
        dayReport = await stateStaffingReport(db, actor, { mode: "past", from: q.from, to: q.to < yesterday ? q.to : yesterday, facilityIds: dims.facilityIds });
        quarter = dayReport;
        // Nothing picked and yesterday's census/punches aren't in yet: open the latest day that has data.
        if (!isDateStr(asked)) {
          const dr = dayReport;
          const has = (i: number) => dr.facilities.some((f) => f.days[i]?.status !== "nodata");
          if (!has(dayReport.dates.indexOf(day))) {
            for (let i = dayReport.dates.length - 1; i >= 0; i--) if (has(i)) { day = dayReport.dates[i]; break; }
          }
        }
      } else {
        const n = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000) + 1;
        dayReport = await stateStaffingReport(db, actor, { mode: "future", days: Math.max(1, n), basisDays: usp.get("basis") ? Number(usp.get("basis")) : undefined, facilityIds: dims.facilityIds });
        quarter = await stateStaffingReport(db, actor, { mode: "past", from: q.from, to: yesterday, facilityIds: dims.facilityIds }).catch(() => null);
        if (!quarter) q = quarterOf(today);
      }
    } catch (err) {
      return <EmptyState icon={<BarChart3 />} title="Couldn't build this report" description={(err as Error).message} />;
    }
    const st: FilterState = { preset: "custom", from: "", to: "", fac: dims.facilityIds ?? [], dept: [], job: [], dow: [], emp: null, view: "state", day };
    const facs = (await listFacilities(db, actor)).filter((f) => f.isActive && can(actor, "reports.view", { facilityId: f.id }));
    const names = dims.facilityIds?.length ? facs.filter((f) => dims.facilityIds!.includes(f.id)).map((f) => f.name).join(", ") : "All buildings";
    const xq = new URLSearchParams(quarter ? { from: quarter.from, to: quarter.to } : { mode: "future", days: "14" });
    for (const f of dims.facilityIds ?? []) xq.append("fac", f);
    const canExport = can(actor, "reports.export");
    return (
      <div>
        {facs.length > 1 && (
          <div className="mb-4">
            <ReportBuildings state={st} options={{ facilities: facs.map((f) => ({ id: f.id, code: f.code, name: f.name })), departments: [], jobs: [] }} />
          </div>
        )}
        <PageHeader
          eyebrow="Reports"
          title={meta.title}
          subtitle="Did each building meet the Illinois minimum direct-care hours? Pick a day: past days use clocked hours, coming days use the schedule."
          action={
            <div className="flex flex-wrap items-start justify-end gap-2">
              {canExport && quarter && (
                <Button asChild variant="secondary">
                  <a href={`/api/reports/export?format=xlsx&sheet=state&${xq}`}>
                    <Download /> Export {q.label} to Excel
                  </a>
                </Button>
              )}
              {canExport && (
                <ScheduleEmailButton
                  values={{ report: "state", reportName: "State staffing", params: { facilityIds: dims.facilityIds }, summary: [["Buildings", names], ["Covers", "Past days for the time frame you choose, plus the next 14 days from the schedule"]], frequency: "weekly", recipients: [actor.email] }}
                  emailReady={configuredChannels().includes("email")}
                  anyAddress={facilityScope(actor, "reports.export") === "all"}
                />
              )}
            </div>
          }
        />
        <Tabs state={st} view={view} payView={payView} />
        <div className="mt-5">
          <StateDayPicker day={day} today={today} first={first} last={last} fac={dims.facilityIds ?? []} />
        </div>
        <div className="mt-5">
          <StateView day={day} dayReport={dayReport} quarter={quarter} today={today} quarterLabel={q.label} fac={dims.facilityIds ?? []} />
        </div>
      </div>
    );
  }

  // No dates picked yet: last complete week (the current week's days haven't all happened).
  const picked = !!(usp.get("from") && usp.get("to"));
  const filter = { preset: picked ? ("custom" as const) : ("last_week" as const), from: usp.get("from") ?? undefined, to: usp.get("to") ?? undefined, ...dims };
  let r, opts;
  let a: AttendanceReport | null = null;
  let tr: TrendsReport | null = null;
  let pd: PositionDaysReport[] | null = null;
  try {
    opts = await filterOptions(db, actor, filter);
    if (view === "trends") {
      tr = await trendsReport(db, actor, { ...filter, grain: (usp.get("grain") as Grain) ?? undefined });
      Object.assign(filter, { preset: "custom", from: tr.from, to: tr.to });
    }
    r = await laborReport(db, actor, filter);
    if (["calloffs", "attendance", "cost"].includes(view)) a = await attendanceReport(db, actor, filter);
    if (view === "daybyday") {
      // One table per chosen position (never added together); up to 12 at once.
      const jobIds = [...new Set(usp.getAll("job").filter(Boolean))].slice(0, 12);
      pd = [];
      for (const jobId of jobIds) pd.push(await positionDaysReport(db, actor, { jobId, from: r.period.from, to: r.period.to, facilityIds: dims.facilityIds }));
    }
  } catch (err) {
    return <EmptyState icon={<BarChart3 />} title="Couldn't build this report" description={(err as Error).message} />;
  }
  const t = r.totals;
  const state: FilterState = { preset: "custom", from: r.period.from, to: r.period.to, fac: dims.facilityIds ?? [], dept: dims.departments ?? [], job: dims.jobs ?? [], dow: dims.weekdays ?? [], emp: null, view, grain: tr?.grain };
  const exportQuery = reportHref(state).split("?")[1];
  const canExport = can(actor, "reports.export");
  // What "Schedule email" saves for this tab: the same buildings and filters.
  const jobName = new Map(opts.jobs.map((j) => [j.id, j.code]));
  const narrowed = view !== "daybyday" && view !== "trends";
  const scheduleValues: ScheduleValues = {
    report: view === "daybyday" ? "position_days" : view,
    reportName: meta.label,
    params: {
      facilityIds: dims.facilityIds,
      ...(pd ? { jobIds: pd.flatMap((x) => (x.job ? [x.job.id] : [])) } : {}),
      ...(narrowed ? { jobs: dims.jobs, departments: dims.departments, weekdays: dims.weekdays } : {}),
      ...(view === "trends" ? { grain: tr?.grain, departments: dims.departments, jobs: dims.jobs } : {}),
    },
    summary: [
      ["Buildings", dims.facilityIds?.length ? opts.facilities.filter((f) => dims.facilityIds!.includes(f.id)).map((f) => f.name).join(", ") : "All buildings"],
      ...(pd ? [["Positions", pd.flatMap((x) => (x.job ? [x.job.code] : [])).join(", ")] as [string, string]] : []),
      ...(view !== "daybyday" && dims.jobs?.length ? [["Job types", dims.jobs.map((id) => jobName.get(id) ?? "?").join(", ")] as [string, string]] : []),
      ...(view !== "daybyday" && dims.departments?.length ? [["Departments", dims.departments.join(", ")] as [string, string]] : []),
      ...(narrowed && dims.weekdays?.length ? [["Days", dims.weekdays.map((d) => WEEKDAY_NAMES[d].slice(0, 3)).join(", ")] as [string, string]] : []),
      ...(tr ? [["Grouped", tr.grain[0].toUpperCase() + tr.grain.slice(1)] as [string, string]] : []),
    ],
    frequency: view === "trends" ? "monthly" : "weekly",
    recipients: [actor.email],
  };

  return (
    <div>
      {(opts.facilities.length > 1 || pd) && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          {opts.facilities.length > 1 && <ReportBuildings state={state} options={opts} />}
          {pd && <PositionPicker value={pd.flatMap((x) => (x.job ? [x.job.id] : []))} jobs={opts.jobs} />}
        </div>
      )}
      <PageHeader
        eyebrow={`Reports · ${r.period.label} · ${r.period.days} ${r.period.days === 1 ? "day" : "days"}`}
        title={meta.title}
        subtitle={meta.subtitle}
        action={
          <div className="flex flex-wrap items-start justify-end gap-2">
            <DateRange key={`${state.from}-${state.to}`} state={state} />
            {canExport && !pd && <ExportMenu query={exportQuery} showCost={payView} />}
            {canExport && (!pd || pd.some((x) => x.job)) && <ScheduleEmailButton values={scheduleValues} emailReady={configuredChannels().includes("email")} anyAddress={facilityScope(actor, "reports.export") === "all"} showsPay={view === "cost" || (view === "trends" && payView)} />}
            {canExport && pd?.some((x) => x.job) && (
              <Button asChild>
                <a href={`/api/reports/export?format=xlsx&sheet=position_days&${exportQuery}`}>
                  <Download /> Export to Excel
                </a>
              </Button>
            )}
          </div>
        }
      />
      <Tabs state={state} view={view} payView={payView} />
      {!pd && (
        <div className="mt-4">
          <ReportFilters state={state} options={opts} />
        </div>
      )}

      <div className="mt-6 space-y-6">
        {view === "hours" && (
          <>
            {t.budgetHours === 0 && r.facilities.length > 0 && <div className="rounded-2xl bg-caution-soft px-4 py-3 text-[13px] text-caution">No staffing budget was in effect for these dates. A budget counts from its start date (see each building&rsquo;s Staffing budget).</div>}
            {r.departmentFilterSkipsBudget && <div className="rounded-2xl bg-fill px-4 py-3 text-[13px] text-ink-2">A department is selected, so budget hours only include budgets set up for that department (the building-wide CNA/Nurse budget isn&rsquo;t split by department).</div>}
            <Headline
              items={[
                { label: "Over / under budget", value: `${signed(t.nursingClockedHours - t.budgetHours)} h`, sub: `${n(t.nursingClockedHours)} clocked${t.agencyHours ? ` (${n(t.agencyHours)} agency)` : ""} / ${n(t.budgetHours)} budgeted h`, tone: toneFor(t.nursingClockedHours - t.budgetHours, t.budgetHours) },
                { label: "Nursing hours per patient day", value: t.nursingHppd === null ? "—" : n(t.nursingHppd, 2), sub: t.nursingHppd === null ? "Needs the daily census" : r.hppdJobs.map((j) => `${j.code} ${t.hppdByJob[j.id] === null ? "—" : n(t.hppdByJob[j.id]!, 2)}`).join(" · ") },
                { label: "Overtime", value: `${n(t.overtimeHours)} h`, sub: `${t.overtimePeople} ${t.overtimePeople === 1 ? "person" : "people"}`, tone: t.overtimeHours ? "over" : "ok" },
                { label: "Schedule filled", value: t.fillRate === null ? "—" : `${n(t.fillRate)}%`, sub: t.requiredSlots ? `${n(t.filledSlots)} of ${n(t.requiredSlots)} openings` : "No schedule built" },
              ]}
            />
            <Card className="overflow-hidden">
              <ReportTable
                head={["Building", "Budget h", "Clocked h", ...(t.agencyHours ? ["of which agency"] : []), "Over / under", ...r.hppdJobs.map((j) => `${j.code} HPPD`), "Nursing HPPD", "Overtime h", "Schedule filled"]}
                rows={r.facilities.map((f) => {
                  const v = f.nursingClockedHours - f.budgetHours;
                  return {
                    key: f.id,
                    cells: [
                      f.name,
                      n(f.budgetHours),
                      n(f.nursingClockedHours),
                      ...(t.agencyHours ? [f.agencyHours ? n(f.agencyHours) : "—"] : []),
                      f.budgetHours || f.nursingClockedHours ? <Big tone={toneFor(v, f.budgetHours)} value={`${signed(v)} h`} sub={pctOf(v, f.budgetHours)} /> : "—",
                      ...r.hppdJobs.map((j) => (f.hppdByJob[j.id] == null ? "—" : n(f.hppdByJob[j.id]!, 2))),
                      f.nursingHppd === null ? "—" : <span className="font-semibold" title={`${f.censusDays} of ${r.period.days} days have a census`}>{n(f.nursingHppd, 2)}</span>,
                      f.overtimeHours ? <span className="font-semibold text-critical">{n(f.overtimeHours, 1)}</span> : "—",
                      f.requiredSlots ? `${n(f.fillRate)}%` : <span className="text-faint">No schedule</span>,
                    ],
                  };
                })}
                foot={r.facilities.length > 1 ? ["All buildings", n(t.budgetHours), n(t.nursingClockedHours), ...(t.agencyHours ? [n(t.agencyHours)] : []), t.budgetHours || t.nursingClockedHours ? <Big tone={toneFor(t.nursingClockedHours - t.budgetHours, t.budgetHours)} value={`${signed(t.nursingClockedHours - t.budgetHours)} h`} sub={pctOf(t.nursingClockedHours - t.budgetHours, t.budgetHours)} /> : "—", ...r.hppdJobs.map((j) => (t.hppdByJob[j.id] == null ? "—" : n(t.hppdByJob[j.id]!, 2))), t.nursingHppd === null ? "—" : n(t.nursingHppd, 2), t.overtimeHours ? n(t.overtimeHours, 1) : "—", t.requiredSlots ? `${n(t.fillRate)}%` : "—"] : undefined}
              />
            </Card>
            <p className="text-[12px] leading-relaxed text-faint">
              Budget = the CNA and Nurse staffing budget for every day in the range. Clocked = CNA, Nurse, RN and LPN hours from Attendance on Demand, plus agency (Clipboard) shifts. <b className="text-critical">Red</b> is 2% or more over budget, <b className="text-accent">blue</b> 2% or more under. Hours per patient day = clocked hours on days with a census ÷ residents in house, for each nursing job (other departments aren&rsquo;t included); Nursing HPPD is their total. Overtime is an estimate; payroll is the official record.
            </p>
          </>
        )}

        {view === "overtime" && (
          <>
            <Headline
              items={[
                { label: "Overtime hours", value: n(t.overtimeHours, 1), sub: `Over ${r.overtimeThreshold ?? 40} h in a workweek`, tone: t.overtimeHours ? "over" : "ok" },
                { label: "People in overtime", value: n(t.overtimePeople), sub: r.rulesConfirmed ? "Counting every building" : "Example rule, not confirmed" },
              ]}
            />
            <Card className="overflow-hidden">
              {r.overtime.length === 0 ? (
                <p className="px-6 py-5 text-[14px] text-muted">No one went over {r.overtimeThreshold ?? 40} hours in a workweek in these dates.</p>
              ) : (
                <ReportTable
                  head={["Employee", "Workweek starting", "Hours (all buildings)", "Overtime h", "Buildings"]}
                  rows={r.overtime.slice(0, 300).map((o) => ({ key: `${o.employeeId}-${o.weekStart}`, cells: [o.name, o.weekStart, n(o.hours, 1), <span key="ot" className="text-[15px] font-bold text-critical">{n(o.overtime, 1)}</span>, <span key="f" className="text-[13px] font-normal text-ink-2">{o.facilities}</span>] }))}
                />
              )}
              {r.overtime.length > 300 && <p className="px-6 py-3 text-[13px] text-muted">Showing 300 of {r.overtime.length}. Export to Excel for the full list.</p>}
            </Card>
            {!r.rulesConfirmed && <Badge tone="caution">The overtime rule hasn&rsquo;t been confirmed in Settings → Rules</Badge>}
          </>
        )}

        {tr && <TrendsView r={tr} />}
        {pd && <PositionDaysView reports={pd} />}
        {a && <AttendanceViews view={view} a={a} />}
      </div>
    </div>
  );
}

function Tabs({ state, view, payView }: { state: FilterState; view: ViewKey; payView: boolean }) {
  return (
    <nav className={cn("flex gap-1 overflow-x-auto border-b border-line", view === "daily" ? "" : "-mt-2")} aria-label="Report">
      {VIEWS.filter((v) => v.key !== "cost" || payView).map((v) => (
        <a
          key={v.key}
          href={v.key === "daily" ? `/reports?view=daily${state.fac.map((f) => `&fac=${f}`).join("")}` : v.key === "trends" || v.key === "state" ? reportHref({ ...state, from: "", to: "", mode: undefined, days: undefined, basis: undefined }, { view: v.key }) : reportHref(view === "daybyday" ? { ...state, job: [] } : state, { view: v.key })}
          aria-current={view === v.key ? "page" : undefined}
          className={cn("-mb-px whitespace-nowrap border-b-2 px-3 pb-2.5 pt-1 text-[14px]", view === v.key ? "border-accent font-semibold text-accent" : "border-transparent text-ink-2 hover:text-ink")}
        >
          {v.label}
        </a>
      ))}
    </nav>
  );
}
