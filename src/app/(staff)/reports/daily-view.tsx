import { ChevronDown } from "lucide-react";
import { Card, CardHeader, EmptyState, Stat, Table, Td, Th } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import type { DailyLaborReport } from "@/server/report-daily";

const h = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "+5.5 h over" in red, "3 h under" muted, "On budget". */
function Variance({ v, budget, strong }: { v: number; budget: number; strong?: boolean }) {
  if (!budget && !v) return <span className="text-faint">—</span>;
  if (Math.abs(v) < 0.05) return <span className="text-muted">On budget</span>;
  return v > 0 ? <span className={cn("tabular whitespace-nowrap text-critical", strong && "font-semibold")}>+{h(v)} h over</span> : <span className="tabular whitespace-nowrap text-ink-2">{h(-v)} h under</span>;
}

export function DailyView({ r }: { r: DailyLaborReport }) {
  if (!r.facilities.length)
    return <EmptyState title={r.timekeepingAvailable ? "No CNA or Nurse hours for this day" : "No punches for this day yet"} description={r.timekeepingAvailable ? "There's no staffing budget or CNA/Nurse punches for this day." : "Attendance on Demand punches arrive every few hours. Try the day before, or check Settings → Integrations."} />;
  const t = r.totals;
  const jobs = [...new Map(r.facilities.flatMap((f) => f.byJob.map((j) => [j.jobId, j.job] as const))).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const over = r.facilities.filter((f) => f.totals.variance >= 0.05).length;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Worked h" value={h(t.workedHours)} hint={`${t.workedPeople} people clocked in`} />
        <Stat label="Budget h" value={h(t.budgetHours)} hint={`${t.budgetPeople} people in the budget`} />
        <Stat label="Over / under" value={Math.abs(t.variance) < 0.05 ? "On budget" : `${t.variance > 0 ? "+" : "−"}${h(Math.abs(t.variance))} h`} tone={t.variance >= 0.05 ? "critical" : undefined} hint={t.budgetHours ? `${h((t.workedHours / t.budgetHours) * 100)}% of budget` : undefined} />
        <Stat label="Buildings over budget" value={`${over} of ${r.facilities.length}`} tone={over ? "caution" : undefined} hint={t.openPunches ? `${t.openPunches} still clocked in (not counted yet)` : undefined} />
      </div>

      <Card>
        <CardHeader title={`All buildings · ${longDay(r.date)}`} description="Worked (clocked) hours against the staffing budget. RN and LPN count as Nurse." />
        <Table className="mt-3">
          <thead>
            <tr>
              <Th>Building</Th>
              {jobs.map(([id, name]) => (
                <Th key={id} className="text-right">
                  {name} worked / budget
                </Th>
              ))}
              <Th className="text-right">Total worked / budget</Th>
              <Th className="text-right">Over / under</Th>
            </tr>
          </thead>
          <tbody>
            {r.facilities.map((f) => (
              <tr key={f.id}>
                <Td>
                  <a href={`#daily-${f.code}`} className="hover:text-accent" title="Show this building's shifts below">
                    <span className="font-medium">{f.code}</span> <span className="text-[13px] text-muted">{f.name}</span>
                  </a>
                </Td>
                {jobs.map(([id]) => {
                  const j = f.byJob.find((x) => x.jobId === id);
                  return (
                    <Td key={id} className={cn("tabular text-right", j && j.variance >= 0.05 && "text-critical")}>
                      {j ? `${h(j.workedHours)} / ${h(j.budgetHours)}` : "—"}
                    </Td>
                  );
                })}
                <Td className="tabular text-right font-medium">
                  {h(f.totals.workedHours)} / {h(f.totals.budgetHours)}
                </Td>
                <Td className="text-right">
                  <Variance v={f.totals.variance} budget={f.totals.budgetHours} strong />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      {r.facilities.map((f) => (
        <Card key={f.id} id={`daily-${f.code}`}>
          <details open={r.facilities.length === 1} className="group">
          <summary className="cursor-pointer list-none pb-5 [&::-webkit-details-marker]:hidden">
            <CardHeader title={<span className="inline-flex items-center gap-2">{f.name}<ChevronDown className="size-4 text-faint transition-transform group-open:rotate-180" /></span>} description={`${h(f.totals.workedHours)} h worked of ${h(f.totals.budgetHours)} h budgeted · tap for each shift`} action={<Variance v={f.totals.variance} budget={f.totals.budgetHours} strong />} />
          </summary>
          <Table className="mt-3">
            <thead>
              <tr>
                <Th>Shift</Th>
                <Th>Job type</Th>
                <Th className="text-right">People (worked / budget)</Th>
                <Th className="text-right">Worked h</Th>
                <Th className="text-right">Budget h</Th>
                <Th className="text-right">Over / under</Th>
              </tr>
            </thead>
            <tbody>
              {f.rows.map((x, i) => (
                <tr key={`${x.shiftId}-${x.jobId}`} className={cn(i > 0 && f.rows[i - 1].shiftId === x.shiftId && "[&>td]:border-t-0")}>
                  <Td>
                    {i === 0 || f.rows[i - 1].shiftId !== x.shiftId ? (
                      <>
                        <span className="font-medium">{x.shift}</span> {x.time && <span className="tabular text-[12px] text-muted">{x.time}</span>}
                      </>
                    ) : null}
                  </Td>
                  <Td>{x.job}</Td>
                  <Td className={cn("tabular text-right", x.workedPeople > x.budgetPeople && x.budgetPeople > 0 && "text-critical")}>
                    {x.workedPeople} / {x.budgetPeople}
                    {x.openPunches ? <span className="ml-1 text-[12px] text-caution">({x.openPunches} still in)</span> : null}
                  </Td>
                  <Td className="tabular text-right font-medium">{h(x.workedHours)}</Td>
                  <Td className="tabular text-right">{h(x.budgetHours)}</Td>
                  <Td className="text-right">
                    <Variance v={x.variance} budget={x.budgetHours} />
                  </Td>
                </tr>
              ))}
              <tr className="font-medium">
                <Td>Total</Td>
                <Td />
                <Td className="tabular text-right">
                  {f.totals.workedPeople} / {f.totals.budgetPeople}
                </Td>
                <Td className="tabular text-right">{h(f.totals.workedHours)}</Td>
                <Td className="tabular text-right">{h(f.totals.budgetHours)}</Td>
                <Td className="text-right">
                  <Variance v={f.totals.variance} budget={f.totals.budgetHours} strong />
                </Td>
              </tr>
            </tbody>
          </Table>
          </details>
        </Card>
      ))}
      <p className="text-[12px] leading-relaxed text-faint">
        Worked hours are clocked hours from Attendance on Demand for that work date, for the job types in each building’s staffing budget (CNA and Nurse; RN and LPN count as Nurse). Each punch is matched to the shift whose start is closest to the clock-in; punches more than 3 hours from any shift start show as “Other times”. People still clocked in aren’t counted until they clock out. Budget = people in the staffing budget × paid hours of the shift.
      </p>
    </div>
  );
}
