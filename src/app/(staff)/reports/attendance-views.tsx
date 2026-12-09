import { Badge, Card, EmptyState } from "@/components/ui/primitives";
import type { AttendanceReport } from "@/server/report-attendance";
import { Headline, ReportTable } from "./report-ui";

const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: d }));
const usd = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function when(iso: string | null, tz: string, dateOnly = false) {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", dateOnly ? { weekday: "short", month: "short", day: "numeric", timeZone: tz } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz }).format(new Date(iso));
}

/** One titled card with a count, a one-line explanation and a table (or a friendly empty line). */
function Section({ id, title, description, count, shown, children, empty }: { id?: string; title: string; description: string; count: number; shown?: number; children: React.ReactNode; empty: string }) {
  return (
    <Card id={id} className="scroll-mt-6 overflow-hidden">
      <div className="flex flex-col gap-1 px-6 pb-3 pt-5 sm:flex-row sm:items-baseline sm:justify-between">
        <h2 className="text-[19px] font-extrabold tracking-tight">
          {title} <span className="tabular text-muted">· {count}</span>
        </h2>
        <p className="text-[13px] text-muted">{description}</p>
      </div>
      {count ? (
        <>
          <div className="border-t border-line">{children}</div>
          {shown !== undefined && count > shown && <p className="border-t border-line px-6 py-3 text-[13px] text-muted">Showing the first {shown} of {count}. Export to Excel for the full list.</p>}
        </>
      ) : (
        <p className="border-t border-line px-6 py-4 text-[14px] text-muted">{empty}</p>
      )}
    </Card>
  );
}

export function AttendanceViews({ view, a }: { view: string; a: AttendanceReport }) {
  const tz = a.timeZone;
  if (view === "calloffs") {
    const covered = a.callOffs.rows.filter((c) => c.status === "covered").length;
    const notice = a.callOffs.rows.map((c) => c.noticeHours).sort((x, y) => x - y);
    const medNotice = notice.length ? notice[Math.floor(notice.length / 2)] : null;
    return (
      <div className="space-y-6">
        <Headline
          items={[
            { label: "Call-offs", value: a.callOffs.total, tone: a.callOffs.total ? "over" : "ok" },
            { label: "Covered", value: a.callOffs.total ? `${covered} of ${a.callOffs.total}` : "—" },
            { label: "Typical notice", value: medNotice === null ? "—" : `${n(medNotice, 1)} h`, sub: "Before the shift started (median)" },
            { label: "Most call-offs", value: a.callOffsByPerson[0]?.count ?? "—", sub: a.callOffsByPerson[0]?.employee ?? "No call-offs" },
          ]}
        />
        <Section title="Call-offs" description="Recorded in Shift HQ (“I can’t make it”, or entered by staff)." count={a.callOffs.total} shown={a.callOffs.rows.length} empty="No call-offs in these dates.">
          <ReportTable
            head={["Employee", "Shift", "Building", "Job", "Reason", "Notice", "Outcome"]}
            rows={a.callOffs.rows.map((c) => ({
              key: c.id,
              cells: [c.employee, when(c.startsAt, tz), c.facility, c.job, c.reason || "—", `${n(c.noticeHours, 1)} h`, c.status === "covered" ? <Badge key="s" tone="positive">Covered{c.minutesToCover !== null ? ` in ${c.minutesToCover} min` : ""}</Badge> : <Badge key="s" tone={c.status === "open" ? "caution" : "critical"}>{c.status === "open" ? "Open" : "Not covered"}</Badge>],
            }))}
          />
        </Section>
        {a.callOffsByPerson.length > 1 && (
          <Section title="Who called off most" description="Top 10 in these dates." count={a.callOffsByPerson.length} empty="">
            <ReportTable head={["Employee", "Call-offs"]} rows={a.callOffsByPerson.map((p) => ({ key: p.employee, cells: [p.employee, <span key="c" className="font-bold text-critical">{p.count}</span>] }))} />
          </Section>
        )}
      </div>
    );
  }

  if (view === "attendance") {
    if (!a.timekeepingAvailable) return <EmptyState title="No punches for these dates" description="Attendance appears once punches come in from Attendance on Demand." />;
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          {[
            { id: "no-show", label: "Scheduled, no punch", v: a.noShows.total, sub: "No call-off recorded" },
            { id: "unscheduled", label: "Clocked, not scheduled", v: a.unscheduled.total, sub: "CNA and Nurse" },
            { id: "late", label: "Late", v: a.late.total, sub: `${a.lateMinutes}+ min after start` },
            { id: "early", label: "Left early", v: a.leftEarly.total, sub: `${a.lateMinutes}+ min before end` },
            { id: "missed", label: "Missed punches", v: a.missedPunches.total, sub: "No clock-out after 16 h" },
          ].map((x) => (
            <a key={x.id} href={`#${x.id}`} className="block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
              <Card className="h-full px-5 py-4 transition-shadow hover:shadow-pop">
                <div className="text-[12px] font-semibold uppercase tracking-wide text-faint">{x.label}</div>
                <div className={`tabular mt-1 text-[30px] font-extrabold leading-tight ${x.v ? "text-critical" : "text-ink"}`}>{x.v}</div>
                <div className="mt-0.5 text-[13px] text-muted">{x.sub}</div>
              </Card>
            </a>
          ))}
        </div>
        {a.unmatchedNursingPunches > 0 && <p className="rounded-2xl bg-caution-soft px-4 py-3 text-[13px] text-caution">{a.unmatchedNursingPunches} CNA/Nurse punches aren’t matched to an employee yet, so they can’t be checked against the schedule (Settings → Integrations → Reconciliation).</p>}
        <Section id="no-show" title="Scheduled, never clocked in" description="Shifts that ended with no punch from the scheduled person and no call-off." count={a.noShows.total} shown={a.noShows.rows.length} empty="Everyone scheduled clocked in (or called off).">
          <ReportTable head={["Employee", "Shift", "Building", "Job"]} rows={a.noShows.rows.map((s, i) => ({ key: String(i), cells: [s.employee, when(s.startsAt, tz), s.facility, s.job] }))} />
        </Section>
        <Section id="unscheduled" title="Clocked in, not on the schedule" description="CNA and Nurse punches with no matching shift for that person at that building." count={a.unscheduled.total} shown={a.unscheduled.rows.length} empty="Every CNA and Nurse punch matched a scheduled shift.">
          <ReportTable head={["Employee", "In", "Out", "Building", "Job", "Hours"]} rows={a.unscheduled.rows.map((u, i) => ({ key: String(i), cells: [u.employee, when(u.punchIn, tz), when(u.punchOut, tz), u.facility, u.job, n(u.hours, 1)] }))} />
        </Section>
        <Section id="late" title="Late" description={`First punch ${a.lateMinutes}+ minutes after the scheduled start.`} count={a.late.total} shown={a.late.rows.length} empty="Nobody was late.">
          <ReportTable head={["Employee", "Shift start", "Building", "Minutes late"]} rows={a.late.rows.map((s, i) => ({ key: String(i), cells: [s.employee, when(s.startsAt, tz), s.facility, <span key="m" className="font-bold text-critical">{s.minutes}</span>] }))} />
        </Section>
        <Section id="early" title="Left early" description={`Last punch ${a.lateMinutes}+ minutes before the scheduled end.`} count={a.leftEarly.total} shown={a.leftEarly.rows.length} empty="Nobody left early.">
          <ReportTable head={["Employee", "Shift end", "Building", "Minutes early"]} rows={a.leftEarly.rows.map((s, i) => ({ key: String(i), cells: [s.employee, when(s.endsAt, tz), s.facility, <span key="m" className="font-bold text-critical">{s.minutes}</span>] }))} />
        </Section>
        <Section id="missed" title="Missed punches" description="Clocked in with no clock-out after 16 hours. Fix these in Attendance on Demand." count={a.missedPunches.total} shown={a.missedPunches.rows.length} empty="No missed punches.">
          <ReportTable head={["Employee", "Clocked in", "Building", "Job"]} rows={a.missedPunches.rows.map((m, i) => ({ key: String(i), cells: [m.employee, when(m.punchIn, tz), m.facility, m.job] }))} />
        </Section>
      </div>
    );
  }

  if (view === "jobs") {
    if (!a.hoursByJob.length) return <EmptyState title="No punches for these dates" description="Hours by job type appear once punches come in from Attendance on Demand." />;
    const total = a.hoursByJob.reduce((s, j) => s + j.total, 0);
    const nursing = a.hoursByJob.filter((j) => j.nursing).reduce((s, j) => s + j.total, 0);
    return (
      <div className="space-y-6">
        <Headline
          items={[
            { label: "Clocked hours, all jobs", value: n(total) },
            { label: "Nursing hours", value: n(nursing), sub: total ? `${Math.round((nursing / total) * 100)}% of all hours · CNA, Nurse, RN, LPN` : undefined },
            { label: "Biggest job", value: a.hoursByJob[0]?.job ?? "—", sub: a.hoursByJob[0] ? `${n(a.hoursByJob[0].total)} h` : undefined },
          ]}
        />
        <Card className="overflow-hidden">
          <ReportTable
            head={["Job", ...a.facilityCodes, "Total"]}
            rows={a.hoursByJob.map((j) => ({
              key: j.job,
              cells: [
                <span key="j">
                  {j.job} {j.nursing && <Badge tone="accent">Nursing</Badge>}
                </span>,
                ...a.facilityCodes.map((c) => (j.byFacility[c] ? n(j.byFacility[c]) : "—")),
                <span key="t" className="font-bold text-ink">
                  {n(j.total)}
                </span>,
              ],
            }))}
          />
        </Card>
      </div>
    );
  }

  if (view === "cost") {
    if (!a.laborCost) return <EmptyState title="Labor cost is for corporate administrators" description="It uses pay rates, which only corporate administrators can see." />;
    const t = a.laborCost.totals;
    return (
      <div className="space-y-6">
        <Headline
          items={[
            { label: "Estimated labor cost", value: usd(t.total) },
            { label: "Overtime premium", value: usd(t.overtimePremium), sub: "Half-time on weekly hours over the threshold", tone: t.overtimePremium ? "over" : "ok" },
            { label: "Clocked hours", value: n(t.hours) },
            { label: "Hours with a pay rate", value: t.hours ? `${Math.floor((t.ratedHours / t.hours) * 100)}%` : "—", sub: "Others aren’t costed" },
          ]}
        />
        <Card className="overflow-hidden">
          <ReportTable
            head={["Building", "Hours", "With a rate", "Regular", "OT premium", "Total"]}
            rows={a.laborCost.facilities.map((f) => ({ key: f.facility, cells: [f.facility, n(f.hours), n(f.ratedHours), usd(f.regular), f.overtimePremium ? <span key="o" className="font-semibold text-critical">{usd(f.overtimePremium)}</span> : "—", <span key="t" className="font-bold text-ink">{usd(f.total)}</span>] }))}
            foot={a.laborCost.facilities.length > 1 ? ["All buildings", n(t.hours), n(t.ratedHours), usd(t.regular), usd(t.overtimePremium), usd(t.total)] : undefined}
          />
        </Card>
        <p className="text-[12px] leading-relaxed text-faint">Clocked hours × each person&rsquo;s base hourly rate from Paycor, plus half-time for weekly hours over the overtime threshold. An estimate: payroll remains the official record.</p>
      </div>
    );
  }
  return null;
}
