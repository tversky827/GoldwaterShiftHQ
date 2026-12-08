import { ChevronRight } from "lucide-react";
import { Card, CardHeader, EmptyState, Stat, Table, Td, Th } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { DIM_LABELS, EXPLORE_DIMS, type ExploreDim, type ExploreReport } from "@/server/report-explore";
import { reportHref, type FilterState } from "./filters";

const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: d }));
const fmt = (iso: string | null, tz: string, opts: Intl.DateTimeFormatOptions) => (iso ? new Intl.DateTimeFormat("en-US", { ...opts, timeZone: tz }).format(new Date(iso)) : "—");
const time = (iso: string | null, tz: string) => fmt(iso, tz, { hour: "numeric", minute: "2-digit" });
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** Applies a row's drill filter on top of the current state. */
function drillState(drill: Record<string, string>): Partial<FilterState> {
  const p: Partial<FilterState> = {};
  if (drill.fac) p.fac = [drill.fac];
  if (drill.job) p.job = [drill.job];
  if (drill.dept) p.dept = [drill.dept];
  if (drill.emp) p.emp = { id: drill.emp, name: "" };
  if (drill.dow) p.dow = [Number(drill.dow)];
  if (drill.preset) Object.assign(p, { preset: drill.preset, from: drill.from, to: drill.to });
  return p;
}

export function ExploreView({ state, e, csvQuery, canExport }: { state: FilterState; e: ExploreReport; csvQuery: string; canExport: boolean }) {
  const tz = e.timeZone;
  const t = e.totals;
  const by = e.by;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Budget h" value={n(t.budget)} hint={e.departmentFilterSkipsBudget ? "Only budgets set for a department" : undefined} />
        <Stat label="Scheduled h" value={n(t.scheduled)} hint={t.open ? `${n(t.open)} h still open` : "Every opening filled"} />
        <Stat label="Clocked h" value={n(t.clocked)} hint={`${n(t.punches)} punches · ${n(t.people)} people`} />
        <Stat label="Clocked vs budget" value={t.budget ? `${n((t.clocked / t.budget) * 100, 1)}%` : "—"} tone={t.budget && t.clocked > t.budget * 1.05 ? "critical" : undefined} />
        <Stat label="Hours per patient day" value={t.hppd ?? "—"} hint={t.residentDays ? `${n(t.residentDays)} resident days` : "No census in this period"} />
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Group by">
        <span className="mr-1 text-[13px] text-muted">Group by</span>
        {EXPLORE_DIMS.map((d) => (
          <a key={d} href={reportHref(state, { view: "explore", by: d })} aria-current={by === d ? "true" : undefined} className={cn("rounded-full border px-3 py-1 text-[13px]", by === d ? "border-accent bg-accent font-semibold text-white" : "border-line bg-surface text-ink-2 hover:text-ink")}>
            {DIM_LABELS[d]}
          </a>
        ))}
        <a href={reportHref(state, { view: "explore", by: "records" })} aria-current={by === "records" ? "true" : undefined} className={cn("rounded-full border px-3 py-1 text-[13px]", by === "records" ? "border-accent bg-accent font-semibold text-white" : "border-line bg-surface text-ink-2 hover:text-ink")}>
          Every punch & shift
        </a>
      </div>

      {by !== "records" ? <Groups state={state} e={e} by={by as ExploreDim} /> : <Records e={e} tz={tz} csvQuery={csvQuery} canExport={canExport} />}

      {e.departmentFilterSkipsBudget && <p className="text-[12px] text-faint">With a department chosen, budget hours count only staffing budgets set up for that department; building-wide budgets (like the CNA and Nurse grid) aren’t split by department.</p>}
      <p className="text-[12px] leading-relaxed text-faint">Tap a row to narrow to it and see the next level (building → job type → department → person → day → every punch). Clocked hours come from Attendance on Demand; the department is the one worked on that punch, or the person’s home department. Hours per patient day = clocked hours on days with a census ÷ residents in house.</p>
    </div>
  );
}

function Groups({ state, e, by }: { state: FilterState; e: ExploreReport; by: ExploreDim }) {
  if (!e.rows.length) return <EmptyState title="Nothing in this period" description="No budget, schedule or punches match these filters. Try a longer period or clear a filter." />;
  const next = e.next ?? "records";
  const nextLabel = next === "records" ? "every punch" : DIM_LABELS[next as ExploreDim].toLowerCase();
  const max = Math.max(...e.rows.map((r) => Math.max(r.budget, r.clocked, r.scheduled)), 1);
  return (
    <Card>
      <CardHeader title={`By ${DIM_LABELS[by].toLowerCase()}`} description={`${e.rows.length} ${e.rows.length === 1 ? "row" : "rows"}. Tap one to see it by ${nextLabel}.`} />
      <Table className="mt-3">
        <thead>
          <tr>
            <Th>{DIM_LABELS[by]}</Th>
            <Th className="text-right">Budget h</Th>
            <Th className="text-right">Scheduled h</Th>
            <Th className="text-right">Open h</Th>
            <Th className="text-right">Clocked h</Th>
            <Th className="w-40">Clocked vs budget</Th>
            <Th className="text-right">People</Th>
            <Th className="text-right">HPPD</Th>
            <Th className="w-6" />
          </tr>
        </thead>
        <tbody>
          {e.rows.map((r) => {
            const canDrill = Object.keys(r.drill).length > 0;
            const href = canDrill ? reportHref(state, { ...drillState(r.drill), view: "explore", by: next }) : undefined;
            const pct = r.budget ? (r.clocked / r.budget) * 100 : null;
            return (
              <tr key={r.key} className={cn(canDrill && "cursor-pointer hover:bg-fill/60")}>
                <Td>
                  {href ? (
                    <a href={href} className="font-medium text-ink hover:text-accent">
                      {r.label}
                    </a>
                  ) : (
                    <span className="font-medium">{r.label}</span>
                  )}
                  {r.sub && <span className="ml-1.5 text-[12px] text-muted">{r.sub}</span>}
                </Td>
                <Td className="tabular text-right">{r.budget ? n(r.budget) : "—"}</Td>
                <Td className="tabular text-right">{r.scheduled ? n(r.scheduled) : "—"}</Td>
                <Td className={cn("tabular text-right", r.open && "text-caution")}>{r.open ? n(r.open) : "—"}</Td>
                <Td className="tabular text-right font-medium">{r.clocked ? n(r.clocked, 1) : "—"}</Td>
                <Td>
                  <div className="flex items-center gap-2">
                    <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-fill" aria-hidden>
                      <div className="absolute inset-y-0 left-0 rounded-full bg-accent/25" style={{ width: `${(r.budget / max) * 100}%` }} />
                      <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${(r.clocked / max) * 100}%` }} />
                    </div>
                    <span className={cn("tabular w-12 text-right text-[12px]", pct !== null && pct > 105 ? "text-critical" : "text-muted")}>{pct === null ? "" : `${n(pct)}%`}</span>
                  </div>
                </Td>
                <Td className="tabular text-right">{r.people || "—"}</Td>
                <Td className="tabular text-right">{r.hppd ?? "—"}</Td>
                <Td>{href && <a href={href} aria-label={`Open ${r.label}`}><ChevronRight className="size-4 text-faint" /></a>}</Td>
              </tr>
            );
          })}
          {e.rows.length > 1 && (
            <tr className="font-medium">
              <Td>Total</Td>
              <Td className="tabular text-right">{n(e.totals.budget)}</Td>
              <Td className="tabular text-right">{n(e.totals.scheduled)}</Td>
              <Td className="tabular text-right">{n(e.totals.open)}</Td>
              <Td className="tabular text-right">{n(e.totals.clocked, 1)}</Td>
              <Td />
              <Td className="tabular text-right">{e.totals.people || "—"}</Td>
              <Td className="tabular text-right">{e.totals.hppd ?? "—"}</Td>
              <Td />
            </tr>
          )}
        </tbody>
      </Table>
    </Card>
  );
}

function Records({ e, tz, csvQuery, canExport }: { e: ExploreReport; tz: string; csvQuery: string; canExport: boolean }) {
  const r = e.records!;
  const dl = (sheet: string) => (canExport ? <a className="text-[13px] font-medium text-accent hover:underline" href={`/api/reports/export?format=csv&sheet=${sheet}&${csvQuery}`}>Download CSV</a> : undefined);
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title={`Punches · ${n(r.punches.total)}`} description="Every clock-in and clock-out from Attendance on Demand behind the clocked hours." action={dl("punch_detail")} />
        {r.punches.total ? (
          <Table className="mt-3">
            <thead>
              <tr>
                <Th>Day</Th>
                <Th>Person</Th>
                <Th>Building</Th>
                <Th>Job</Th>
                <Th>Department</Th>
                <Th>In</Th>
                <Th>Out</Th>
                <Th className="text-right">Hours</Th>
              </tr>
            </thead>
            <tbody>
              {r.punches.rows.map((p) => (
                <tr key={p.id}>
                  <Td className="tabular whitespace-nowrap">{day(p.date)}</Td>
                  <Td className={cn("font-medium", !p.employeeId && "text-caution")}>{p.employee}</Td>
                  <Td>{p.facility}</Td>
                  <Td>{p.job}</Td>
                  <Td className="text-[13px] text-ink-2">{p.dept ?? "—"}</Td>
                  <Td className="tabular whitespace-nowrap">{time(p.punchIn, tz)}</Td>
                  <Td className={cn("tabular whitespace-nowrap", !p.punchOut && "text-caution")}>{p.punchOut ? time(p.punchOut, tz) : "No clock-out"}</Td>
                  <Td className="tabular text-right">{p.hours === null ? "—" : n(p.hours, 2)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className="px-6 pb-5 pt-1 text-[14px] text-muted">No punches match these filters.</p>
        )}
        {r.punches.total > r.punches.rows.length && <p className="px-6 py-3 text-[13px] text-muted">Showing the first {r.punches.rows.length} of {n(r.punches.total)}. Download the CSV for all of them, or narrow the filters.</p>}
      </Card>
      <Card>
        <CardHeader title={`Scheduled shifts · ${n(r.assignments.total)}`} description="Every person assigned to a shift behind the scheduled hours." action={dl("shift_detail")} />
        {r.assignments.total ? (
          <Table className="mt-3">
            <thead>
              <tr>
                <Th>Day</Th>
                <Th>Person</Th>
                <Th>Building</Th>
                <Th>Job</Th>
                <Th>Shift</Th>
                <Th>Time</Th>
                <Th className="text-right">Paid h</Th>
              </tr>
            </thead>
            <tbody>
              {r.assignments.rows.map((a) => (
                <tr key={a.id}>
                  <Td className="tabular whitespace-nowrap">{day(a.date)}</Td>
                  <Td className="font-medium">{a.employee}</Td>
                  <Td>{a.facility}</Td>
                  <Td>{a.job}</Td>
                  <Td>{a.shift}</Td>
                  <Td className="tabular whitespace-nowrap">
                    {time(a.startsAt, tz)}–{time(a.endsAt, tz)}
                  </Td>
                  <Td className="tabular text-right">{n(a.hours, 2)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className="px-6 pb-5 pt-1 text-[14px] text-muted">No scheduled shifts match these filters.</p>
        )}
        {r.assignments.total > r.assignments.rows.length && <p className="px-6 py-3 text-[13px] text-muted">Showing the first {r.assignments.rows.length} of {n(r.assignments.total)}. Download the CSV for all of them.</p>}
      </Card>
    </div>
  );
}
