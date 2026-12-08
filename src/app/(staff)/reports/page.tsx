import { BarChart3 } from "lucide-react";
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, Stat, Table, Td, Th } from "@/components/ui/primitives";
import { getDb } from "@/db";
import { cn } from "@/lib/utils";
import { requirePermission } from "@/server/context";
import { can } from "@/server/rbac/access";
import { laborReport, type PeriodPreset } from "@/server/reports";
import { DailyControls, ExportMenu, ReportFilters } from "./filters";
import { HoursChart } from "./hours-chart";
import { AttendanceViews } from "./attendance-views";
import { attendanceReport, type AttendanceReport } from "@/server/report-attendance";
import { EXPLORE_DIMS, exploreReport, filterOptions, type ExploreDim, type ExploreReport } from "@/server/report-explore";
import { parseDimensionFilter } from "@/server/report-filters";
import { ExploreView } from "./explore-view";
import { DailyView } from "./daily-view";
import { dailyLaborReport } from "@/server/report-daily";
import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";
import { reportHref, type FilterState } from "./href";

const VIEWS = [
  { key: "hours", label: "Hours & PPD" },
  { key: "daily", label: "Daily labor" },
  { key: "explore", label: "Explore" },
  { key: "calloffs", label: "Call-offs" },
  { key: "attendance", label: "Attendance" },
  { key: "jobs", label: "By job type" },
  { key: "cost", label: "Labor cost" },
] as const;
type ViewKey = (typeof VIEWS)[number]["key"];

export const metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const p = (v: number | null) => (v === null ? "—" : `${v.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`);
const dur = (h: number | null) => (h === null ? "—" : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${n(h, 1)} h` : `${n(h / 24, 1)} days`);

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("reports.view");
  const raw = await searchParams;
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) usp.append(k, x);
  const sp = { preset: usp.get("preset") ?? undefined, from: usp.get("from") ?? undefined, to: usp.get("to") ?? undefined, view: usp.get("view") ?? undefined, by: usp.get("by") ?? undefined };
  const preset = (["this_week", "last_week", "last_4_weeks", "last_3_months", "custom"].includes(sp.preset ?? "") ? sp.preset : "this_week") as PeriodPreset;
  const view = (VIEWS.some((v) => v.key === sp.view) ? sp.view : "hours") as ViewKey;
  const dims = parseDimensionFilter(usp);
  // The person filter only applies in Explore; other tabs ignore it.
  if (view !== "explore") delete dims.employeeId;
  const by = (sp.by === "records" || EXPLORE_DIMS.includes(sp.by as ExploreDim) ? sp.by : "facility") as ExploreDim | "records";
  const db = await getDb();
  if (view === "daily") {
    let d, o;
    try {
      o = await filterOptions(db, actor, { preset: "this_week" });
      d = await dailyLaborReport(db, actor, { date: usp.get("day") || undefined, facilityIds: dims.facilityIds });
    } catch (err) {
      return <EmptyState icon={<BarChart3 />} title="Couldn't build this report" description={(err as Error).message} />;
    }
    const dq = new URLSearchParams({ day: d.date });
    for (const f of dims.facilityIds ?? []) dq.append("fac", f);
    const tabState: FilterState = { preset: "this_week", from: "", to: "", fac: dims.facilityIds ?? [], dept: [], job: [], dow: [], emp: null, view: "daily" };
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow={new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}
          title="Reports"
          subtitle="Daily labor: CNA and Nurse hours worked against the staffing budget, by building, shift and job type."
          action={
            can(actor, "reports.export") ? (
              <Button asChild>
                <a href={`/api/reports/export?format=xlsx&sheet=daily&${dq}`}>
                  <Download /> Export to Excel
                </a>
              </Button>
            ) : undefined
          }
        />
        <DailyControls day={d.date} yesterday={d.yesterday} fac={dims.facilityIds ?? []} facilities={o.facilities} />
        <Tabs state={tabState} view={view} payView={can(actor, "pay.view")} />
        <DailyView r={d} />
      </div>
    );
  }
  let r;
  let a: AttendanceReport | null = null;
  let e: ExploreReport | null = null;
  let opts;
  const filter = { preset, from: sp.from, to: sp.to, ...dims };
  try {
    opts = await filterOptions(db, actor, filter);
    r = await laborReport(db, actor, filter);
    if (view === "explore") e = await exploreReport(db, actor, filter, by);
    else if (view !== "hours") a = await attendanceReport(db, actor, filter);
  } catch (err) {
    return <EmptyState icon={<BarChart3 />} title="Couldn't build this report" description={(err as Error).message} />;
  }
  const t = r.totals;
  const state: FilterState = {
    preset: r.period.preset,
    from: r.period.from,
    to: r.period.to,
    fac: dims.facilityIds ?? [],
    dept: dims.departments ?? [],
    job: dims.jobs ?? [],
    dow: dims.weekdays ?? [],
    emp: opts.employee,
    view,
    by: view === "explore" ? by : undefined,
  };
  const q = reportHref({ ...state, view: "hours", by: undefined }).split("?")[1];
  const exportQuery = view === "explore" ? `${q}${state.emp ? `&emp=${state.emp.id}` : ""}&by=${by === "records" ? "facility" : by}` : q;
  const canExport = can(actor, "reports.export");
  const variance = (a: number | null) => (a === null ? "" : a < 90 ? "text-caution" : a > 110 ? "text-critical" : "");
  const exploreHref = (patch: Partial<FilterState>) => reportHref(state, { view: "explore", ...patch });

  return (
    <div className="space-y-8">
      <PageHeader eyebrow={r.period.label} title="Reports" subtitle="Budget, schedule and timekeeping side by side, with overtime and how quickly shifts get covered." action={canExport ? <ExportMenu query={exportQuery} showCost={can(actor, "pay.view")} /> : undefined} />
      <ReportFilters state={state} options={opts} />
      <Tabs state={state} view={view} payView={can(actor, "pay.view")} />

      {view === "hours" && (
        <>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
        <Stat label="Fill rate" value={p(t.fillRate)} hint={`${n(t.filledSlots)} of ${n(t.requiredSlots)} openings`} />
        <Stat label="Assigned vs budget" value={p(t.scheduledVsBudget)} hint={t.facilitiesScheduled < t.facilitiesTotal ? `${n(t.scheduledHours)} of ${n(t.budgetHoursScheduledFacilities)} budgeted h assigned · week built at ${t.facilitiesScheduled} of ${t.facilitiesTotal} facilities` : `${n(t.scheduledHours)} of ${n(t.budgetHours)} budgeted h assigned`} />
        <Stat label="Clocked vs scheduled" value={r.timekeepingAvailable ? p(t.clockedVsScheduled) : "—"} hint={r.timekeepingAvailable ? `${n(t.clockedHoursScheduledFacilities)} h clocked where scheduled` : "No timekeeping for this period"} />
        <Stat label="Overtime (estimate)" value={`${n(t.overtimeHours, 1)} h`} tone={t.overtimeHours ? "caution" : undefined} hint={`${t.overtimePeople} ${t.overtimePeople === 1 ? "person" : "people"}${r.rulesConfirmed ? "" : " · example rule"}`} />
        <Stat label="Time to fill (median)" value={dur(t.medianHoursToFill)} hint={`${n(t.listingsFilled)} of ${n(t.listingsPublished)} open shifts filled`} />
        <Stat label="Callouts covered" value={t.callouts ? `${t.calloutsCovered}/${t.callouts}` : "—"} hint={t.medianMinutesToCover !== null ? `Median ${dur(t.medianMinutesToCover / 60)} to cover` : "No callouts"} />
      </div>

      <Card>
        <CardHeader title="Hours per patient day" description="Clocked hours on days with a census ÷ residents in house. Nursing = CNA and Nurse (RN, LPN); Total = every job. Census comes from the daily census email." />
        {t.residentDays ? (
          <Table>
            <thead>
              <tr>
                <Th>Facility</Th>
                <Th className="text-right">Avg census</Th>
                <Th className="text-right">Census days</Th>
                <Th className="text-right">Nursing HPPD</Th>
                <Th className="text-right">Total HPPD</Th>
              </tr>
            </thead>
            <tbody>
              {r.facilities.map((f) => (
                <tr key={f.id}>
                  <Td>
                    <span className="font-medium">{f.code}</span> <span className="text-[13px] text-muted">{f.name}</span>
                  </Td>
                  <Td className="tabular text-right">{f.avgCensus ?? "—"}</Td>
                  <Td className={cn("tabular text-right", f.censusDays < r.period.days && "text-caution")}>{f.censusDays ? `${f.censusDays} of ${r.period.days}` : "—"}</Td>
                  <Td className="tabular text-right font-medium">{f.nursingHppd ?? "—"}</Td>
                  <Td className="tabular text-right">{f.totalHppd ?? "—"}</Td>
                </tr>
              ))}
              {r.facilities.length > 1 && (
                <tr className="font-medium">
                  <Td>All selected facilities</Td>
                  <Td />
                  <Td />
                  <Td className="tabular text-right">{t.nursingHppd ?? "—"}</Td>
                  <Td className="tabular text-right">{t.totalHppd ?? "—"}</Td>
                </tr>
              )}
            </tbody>
          </Table>
        ) : (
          <EmptyState title="No census for this period" description="Hours per patient day appear once the daily census is coming in (Settings → Integrations → Daily census)." />
        )}
      </Card>

      <Card>
        <CardHeader title="Hours by facility" description="Budget from staffing budgets, scheduled from assignments, clocked from timekeeping. Tap a facility to see what's behind its hours." />
        {r.departmentFilterSkipsBudget && <div className="mx-6 mt-2 rounded-xl bg-fill px-4 py-3 text-[13px] text-ink-2">A department is selected, so budget hours only include staffing budgets set up for that department (the building-wide CNA/Nurse budget isn&rsquo;t split by department).</div>}
        {t.budgetHours === 0 && r.facilities.length > 0 && (
          <div className="mx-6 mb-2 rounded-xl bg-caution-soft px-4 py-3 text-[13px] text-caution">No staffing budget was in effect for {r.period.label}. A budget counts from its start date (see each facility’s Staffing budget), so earlier periods show no budget hours.</div>
        )}
        {r.facilities.length && r.facilities.some((f) => f.budgetHours || f.scheduledHours || f.clockedHours) ? <HoursChart rows={r.facilities.map((f) => ({ code: f.code, name: f.name, budget: f.budgetHours, scheduled: f.scheduledHours, clocked: f.clockedHours }))} showClocked={r.timekeepingAvailable} /> : <EmptyState title={r.facilities.length ? "No hours to chart for this period" : "No facilities in scope"} description={r.facilities.length ? "There's no budget, schedule or timekeeping for these dates yet." : undefined} />}
        <Table>
          <thead>
            <tr>
              <Th>Facility</Th>
              <Th className="text-right">Budget h</Th>
              <Th className="text-right">Scheduled h</Th>
              <Th className="text-right">vs budget</Th>
              <Th className="text-right">Clocked h</Th>
              <Th className="text-right">Fill rate</Th>
              <Th className="text-right">Overtime h</Th>
              <Th className="text-right">Pool h</Th>
              <Th className="text-right">Time to fill</Th>
              <Th className="text-right">Callouts</Th>
            </tr>
          </thead>
          <tbody>
            {r.facilities.map((f) => (
              <tr key={f.id}>
                <Td>
                  <a href={exploreHref({ fac: [f.id], by: "job" })} className="hover:text-accent" title="See what's behind these hours">
                    <span className="font-medium">{f.code}</span> <span className="text-[13px] text-muted">{f.name}</span>
                  </a>
                </Td>
                <Td className="tabular text-right">{n(f.budgetHours)}</Td>
                <Td className="tabular text-right">{n(f.scheduledHours)}</Td>
                <Td className={cn("tabular text-right", variance(f.scheduledVsBudget))}>{f.requiredSlots ? p(f.scheduledVsBudget) : <span className="text-[12px] text-faint">No schedule</span>}</Td>
                <Td className="tabular text-right">{r.timekeepingAvailable ? n(f.clockedHours) : "—"}</Td>
                <Td className="tabular text-right">{p(f.fillRate)}</Td>
                <Td className="tabular text-right">{f.overtimeHours ? n(f.overtimeHours, 1) : "—"}</Td>
                <Td className="tabular text-right">{f.poolHours ? n(f.poolHours) : "—"}</Td>
                <Td className="tabular text-right">{dur(f.medianHoursToFill)}</Td>
                <Td className="tabular text-right">{f.callouts ? `${f.calloutsCovered}/${f.callouts}` : "—"}</Td>
              </tr>
            ))}
            {r.facilities.length > 1 && (
              <tr className="font-medium">
                <Td>All selected facilities</Td>
                <Td className="tabular text-right">{n(t.budgetHours)}</Td>
                <Td className="tabular text-right">{n(t.scheduledHours)}</Td>
                <Td className={cn("tabular text-right", variance(t.scheduledVsBudget))}>{p(t.scheduledVsBudget)}</Td>
                <Td className="tabular text-right">{r.timekeepingAvailable ? n(t.clockedHours) : "—"}</Td>
                <Td className="tabular text-right">{p(t.fillRate)}</Td>
                <Td className="tabular text-right">{t.overtimeHours ? n(t.overtimeHours, 1) : "—"}</Td>
                <Td className="tabular text-right">{t.poolHours ? n(t.poolHours) : "—"}</Td>
                <Td className="tabular text-right">{dur(t.medianHoursToFill)}</Td>
                <Td className="tabular text-right">{t.callouts ? `${t.calloutsCovered}/${t.callouts}` : "—"}</Td>
              </tr>
            )}
          </tbody>
        </Table>
      </Card>

      <Card>
        <CardHeader title="Overtime" description={`People over ${r.overtimeThreshold ?? "the threshold"} hours in a workweek, counting every facility. An estimate: payroll remains the official record.`} action={!r.rulesConfirmed ? <Badge tone="caution">Example rule, not confirmed</Badge> : undefined} />
        {r.overtime.length === 0 ? (
          <CardBody className="text-[14px] text-muted">No one went over the threshold in this period.</CardBody>
        ) : (
          <Table className="mt-3">
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th>Workweek starting</Th>
                <Th className="text-right">Hours (all facilities)</Th>
                <Th className="text-right">Overtime h</Th>
                <Th>Facilities</Th>
              </tr>
            </thead>
            <tbody>
              {r.overtime.slice(0, 15).map((o) => (
                <tr key={`${o.employeeId}-${o.weekStart}`}>
                  <Td className="font-medium">{o.name}</Td>
                  <Td className="tabular">{o.weekStart}</Td>
                  <Td className="tabular text-right">{n(o.hours, 1)}</Td>
                  <Td className="tabular text-right font-medium">{n(o.overtime, 1)}</Td>
                  <Td className="text-[13px] text-ink-2">{o.facilities}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {r.overtime.length > 15 && <CardBody className="text-[13px] text-muted">{r.overtime.length - 15} more in the Excel export.</CardBody>}
      </Card>

      <p className="text-[12px] leading-relaxed text-faint">
        How these are measured: budget hours come from each facility's staffing budget for every day in the period; scheduled hours count people assigned to shifts; clocked hours come from timekeeping. Fill rate is filled openings ÷ required openings. Time to fill runs from when an open shift was published to when a pick-up was approved. Every export is recorded in the audit log.
      </p>
        </>
      )}
      {view === "explore" && e && <ExploreView state={state} e={e} csvQuery={exportQuery} canExport={canExport} />}
      {view !== "hours" && view !== "explore" && a && <AttendanceViews view={view} a={a} />}
    </div>
  );
}

function Tabs({ state, view, payView }: { state: FilterState; view: ViewKey; payView: boolean }) {
  return (
      <nav className="-mt-2 flex gap-1 overflow-x-auto border-b border-line" aria-label="Report">
        {VIEWS.filter((v) => v.key !== "cost" || payView).map((v) => (
          <a key={v.key} href={v.key === "daily" ? `/reports?view=daily${state.fac.map((f) => `&fac=${f}`).join("")}` : reportHref({ ...state, preset: state.preset || "this_week" }, { view: v.key, by: v.key === "explore" ? "facility" : undefined })} aria-current={view === v.key ? "page" : undefined} className={cn("-mb-px whitespace-nowrap border-b-2 px-3 pb-2.5 pt-1 text-[14px]", view === v.key ? "border-accent font-medium text-accent" : "border-transparent text-ink-2 hover:text-ink")}>
            {v.label}
          </a>
        ))}
      </nav>
  );
}
