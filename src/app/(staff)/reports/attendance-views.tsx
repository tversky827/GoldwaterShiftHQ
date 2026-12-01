import { Badge, Card, CardHeader, EmptyState, Stat, Table, Td, Th } from "@/components/ui/primitives";
import type { AttendanceReport } from "@/server/report-attendance";

const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: d }));
const usd = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD" });

function When({ iso, tz, dateOnly }: { iso: string | null; tz: string; dateOnly?: boolean }) {
  if (!iso) return <span className="text-faint">—</span>;
  const d = new Date(iso);
  return <span className="tabular whitespace-nowrap">{new Intl.DateTimeFormat("en-US", dateOnly ? { weekday: "short", month: "short", day: "numeric", timeZone: tz } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz }).format(d)}</span>;
}

function More({ shown, total }: { shown: number; total: number }) {
  return total > shown ? <p className="px-6 py-3 text-[13px] text-muted">Showing the first {shown} of {total}. Export to Excel for the full list.</p> : null;
}

function Section({ title, description, count, children, empty }: { title: string; description: string; count: number; children: React.ReactNode; empty: string }) {
  return (
    <Card>
      <CardHeader title={`${title}${count ? ` · ${count}` : ""}`} description={description} />
      {count ? children : <p className="px-6 pb-5 pt-1 text-[14px] text-muted">{empty}</p>}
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
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat label="Call-offs" value={a.callOffs.total} />
          <Stat label="Covered" value={a.callOffs.total ? `${covered}/${a.callOffs.total}` : "—"} />
          <Stat label="Median notice" value={medNotice === null ? "—" : `${n(medNotice, 1)} h`} hint="Before the shift started" />
          <Stat label="Most call-offs" value={a.callOffsByPerson[0]?.count ?? "—"} hint={a.callOffsByPerson[0]?.employee ?? "No call-offs"} />
        </div>
        <Section title="Call-offs" description="Recorded in Shift HQ (“I can’t make it”, or by staff)." count={a.callOffs.total} empty="No call-offs in this period.">
          <Table>
            <thead>
              <tr>
                <Th>Shift</Th>
                <Th>Facility</Th>
                <Th>Employee</Th>
                <Th>Job</Th>
                <Th>Reason</Th>
                <Th className="text-right">Notice</Th>
                <Th>Outcome</Th>
              </tr>
            </thead>
            <tbody>
              {a.callOffs.rows.map((c) => (
                <tr key={c.id}>
                  <Td>
                    <When iso={c.startsAt} tz={tz} />
                  </Td>
                  <Td>{c.facility}</Td>
                  <Td className="font-medium">{c.employee}</Td>
                  <Td>{c.job}</Td>
                  <Td className="text-ink-2">{c.reason || "—"}</Td>
                  <Td className="tabular text-right">{n(c.noticeHours, 1)} h</Td>
                  <Td>{c.status === "covered" ? <Badge tone="positive">Covered{c.minutesToCover !== null ? ` in ${c.minutesToCover} min` : ""}</Badge> : <Badge tone={c.status === "open" ? "caution" : "critical"}>{c.status === "open" ? "Open" : "Not covered"}</Badge>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <More shown={a.callOffs.rows.length} total={a.callOffs.total} />
        </Section>
        {a.callOffsByPerson.length > 1 && (
          <Section title="Who called off most" description="Top 10 in this period." count={a.callOffsByPerson.length} empty="">
            <Table>
              <tbody>
                {a.callOffsByPerson.map((p) => (
                  <tr key={p.employee}>
                    <Td className="font-medium">{p.employee}</Td>
                    <Td className="tabular text-right">{p.count}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Section>
        )}
      </div>
    );
  }

  if (view === "attendance") {
    if (!a.timekeepingAvailable) return <EmptyState title="No punches for this period" description="Attendance appears once punches come in from Attendance on Demand." />;
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <Stat label="Clocked, not scheduled" value={a.unscheduled.total} tone={a.unscheduled.total ? "caution" : undefined} hint="CNA and Nurse" />
          <Stat label="Scheduled, no punch" value={a.noShows.total} tone={a.noShows.total ? "critical" : undefined} hint="No call-off recorded" />
          <Stat label={`Late (${a.lateMinutes}+ min)`} value={a.late.total} />
          <Stat label={`Left early (${a.lateMinutes}+ min)`} value={a.leftEarly.total} />
          <Stat label="Missed punches" value={a.missedPunches.total} tone={a.missedPunches.total ? "caution" : undefined} hint="No clock-out after 16 h" />
        </div>
        {a.unmatchedNursingPunches > 0 && <p className="rounded-xl bg-caution-soft px-4 py-3 text-[13px] text-caution">{a.unmatchedNursingPunches} CNA/Nurse punches aren’t matched to an employee yet, so they can’t be checked against the schedule (see Settings → Integrations → Reconciliation).</p>}
        <Section title="Clocked in, not on the schedule" description="CNA and Nurse punches with no matching shift for that person at that building." count={a.unscheduled.total} empty="Every CNA and Nurse punch matched a scheduled shift.">
          <Table>
            <thead>
              <tr>
                <Th>In</Th>
                <Th>Out</Th>
                <Th>Facility</Th>
                <Th>Employee</Th>
                <Th>Job</Th>
                <Th className="text-right">Hours</Th>
              </tr>
            </thead>
            <tbody>
              {a.unscheduled.rows.map((u, i) => (
                <tr key={i}>
                  <Td>
                    <When iso={u.punchIn} tz={tz} />
                  </Td>
                  <Td>
                    <When iso={u.punchOut} tz={tz} />
                  </Td>
                  <Td>{u.facility}</Td>
                  <Td className="font-medium">{u.employee}</Td>
                  <Td>{u.job}</Td>
                  <Td className="tabular text-right">{n(u.hours, 1)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <More shown={a.unscheduled.rows.length} total={a.unscheduled.total} />
        </Section>
        <Section title="Scheduled, never clocked in" description="Shifts that ended with no punch from the scheduled person and no call-off recorded." count={a.noShows.total} empty="Everyone scheduled clocked in (or called off).">
          <Table>
            <thead>
              <tr>
                <Th>Shift</Th>
                <Th>Facility</Th>
                <Th>Employee</Th>
                <Th>Job</Th>
              </tr>
            </thead>
            <tbody>
              {a.noShows.rows.map((s, i) => (
                <tr key={i}>
                  <Td>
                    <When iso={s.startsAt} tz={tz} />
                  </Td>
                  <Td>{s.facility}</Td>
                  <Td className="font-medium">{s.employee}</Td>
                  <Td>{s.job}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <More shown={a.noShows.rows.length} total={a.noShows.total} />
        </Section>
        <div className="grid gap-6 xl:grid-cols-2">
          <Section title="Late" description={`First punch ${a.lateMinutes}+ minutes after the scheduled start.`} count={a.late.total} empty="Nobody was late.">
            <Table>
              <tbody>
                {a.late.rows.map((s, i) => (
                  <tr key={i}>
                    <Td className="font-medium">{s.employee}</Td>
                    <Td>{s.facility}</Td>
                    <Td>
                      <When iso={s.startsAt} tz={tz} />
                    </Td>
                    <Td className="tabular text-right">{s.minutes} min</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <More shown={a.late.rows.length} total={a.late.total} />
          </Section>
          <Section title="Left early" description={`Last punch ${a.lateMinutes}+ minutes before the scheduled end.`} count={a.leftEarly.total} empty="Nobody left early.">
            <Table>
              <tbody>
                {a.leftEarly.rows.map((s, i) => (
                  <tr key={i}>
                    <Td className="font-medium">{s.employee}</Td>
                    <Td>{s.facility}</Td>
                    <Td>
                      <When iso={s.endsAt} tz={tz} />
                    </Td>
                    <Td className="tabular text-right">{s.minutes} min</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <More shown={a.leftEarly.rows.length} total={a.leftEarly.total} />
          </Section>
        </div>
        <Section title="Missed punches" description="Clocked in with no clock-out after 16 hours. Fix these in Attendance on Demand." count={a.missedPunches.total} empty="No missed punches.">
          <Table>
            <tbody>
              {a.missedPunches.rows.map((m, i) => (
                <tr key={i}>
                  <Td>
                    <When iso={m.punchIn} tz={tz} />
                  </Td>
                  <Td>{m.facility}</Td>
                  <Td className="font-medium">{m.employee}</Td>
                  <Td>{m.job}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <More shown={a.missedPunches.rows.length} total={a.missedPunches.total} />
        </Section>
      </div>
    );
  }

  if (view === "jobs") {
    if (!a.hoursByJob.length) return <EmptyState title="No punches for this period" description="Hours by job type appear once punches come in from Attendance on Demand." />;
    return (
      <Card>
        <CardHeader title="Clocked hours by job type" description="Every job, from Attendance on Demand. Nursing = the job types you schedule (CNA, Nurse) and those that fill them (RN, LPN)." />
        <div className="overflow-x-auto">
          <Table>
            <thead>
              <tr>
                <Th>Job</Th>
                {a.facilityCodes.map((c) => (
                  <Th key={c} className="text-right">
                    {c}
                  </Th>
                ))}
                <Th className="text-right">Total</Th>
              </tr>
            </thead>
            <tbody>
              {a.hoursByJob.map((j) => (
                <tr key={j.job}>
                  <Td className="font-medium">
                    {j.job} {j.nursing && <Badge tone="accent">Nursing</Badge>}
                  </Td>
                  {a.facilityCodes.map((c) => (
                    <Td key={c} className="tabular text-right">
                      {j.byFacility[c] ? n(j.byFacility[c]) : "—"}
                    </Td>
                  ))}
                  <Td className="tabular text-right font-medium">{n(j.total)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </Card>
    );
  }

  if (view === "cost") {
    if (!a.laborCost) return <EmptyState title="Labor cost is for corporate administrators" description="It uses pay rates, which only corporate administrators can see." />;
    const t = a.laborCost.totals;
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat label="Estimated labor cost" value={usd(t.total)} />
          <Stat label="Overtime premium" value={usd(t.overtimePremium)} tone={t.overtimePremium ? "caution" : undefined} hint="Half-time on hours over the weekly threshold" />
          <Stat label="Clocked hours" value={n(t.hours)} />
          <Stat label="Hours with a pay rate" value={t.hours ? `${Math.floor((t.ratedHours / t.hours) * 100)}%` : "—"} hint="Others aren’t costed" />
        </div>
        <Card>
          <CardHeader title="Labor cost by facility (estimate)" description="Clocked hours × each person’s base hourly rate from Paycor, plus half-time for weekly hours over the overtime threshold. Payroll remains the official record." />
          <Table>
            <thead>
              <tr>
                <Th>Facility</Th>
                <Th className="text-right">Hours</Th>
                <Th className="text-right">With a rate</Th>
                <Th className="text-right">Regular</Th>
                <Th className="text-right">OT premium</Th>
                <Th className="text-right">Total</Th>
              </tr>
            </thead>
            <tbody>
              {a.laborCost.facilities.map((f) => (
                <tr key={f.facility}>
                  <Td className="font-medium">{f.facility}</Td>
                  <Td className="tabular text-right">{n(f.hours)}</Td>
                  <Td className="tabular text-right">{n(f.ratedHours)}</Td>
                  <Td className="tabular text-right">{usd(f.regular)}</Td>
                  <Td className="tabular text-right">{usd(f.overtimePremium)}</Td>
                  <Td className="tabular text-right font-medium">{usd(f.total)}</Td>
                </tr>
              ))}
              {a.laborCost.facilities.length > 1 && (
                <tr className="font-medium">
                  <Td>All selected facilities</Td>
                  <Td className="tabular text-right">{n(t.hours)}</Td>
                  <Td className="tabular text-right">{n(t.ratedHours)}</Td>
                  <Td className="tabular text-right">{usd(t.regular)}</Td>
                  <Td className="tabular text-right">{usd(t.overtimePremium)}</Td>
                  <Td className="tabular text-right">{usd(t.total)}</Td>
                </tr>
              )}
            </tbody>
          </Table>
        </Card>
      </div>
    );
  }
  return null;
}
