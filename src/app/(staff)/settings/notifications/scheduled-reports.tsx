import { CalendarClock } from "lucide-react";
import { ActionButton } from "@/components/ui/action-form";
import { Card, CardBody, CardHeader } from "@/components/ui/primitives";
import { deleteReportSubscriptionAction, sendReportNowAction, toggleReportSubscriptionAction } from "../../reports/actions";
import type { listMySubscriptions } from "@/server/report-subscriptions";
import { ScheduleEmailButton } from "../../reports/schedule-email";

const when = (iso: string, tz: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });

/** Settings → My notifications: the person's scheduled report emails. */
export function ScheduledReports({ rows, timeZone, canSchedule, emailReady, anyAddress, payView }: { rows: Awaited<ReturnType<typeof listMySubscriptions>>; timeZone: string; canSchedule: boolean; emailReady: boolean; anyAddress: boolean; payView: boolean }) {
  if (!rows.length && !canSchedule) return null;
  return (
    <Card className="max-w-2xl">
      <CardHeader title="Scheduled report emails" description="Reports Shift HQ emails automatically, with the Excel file attached. Only you can see and change the ones you set up." />
      <CardBody>
        {!rows.length ? (
          <p className="text-[15px] text-muted">
            None yet. To set one up, open any tab in <b className="text-ink-2">Reports</b>, choose your buildings and filters, then click <b className="text-ink-2">Schedule email</b>.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-4 first:pt-0 last:pb-0">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-coral text-white">
                  <CalendarClock className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[16px] font-bold text-ink">
                    {r.report}
                    {r.detail.length ? <span className="font-semibold text-ink-2">: {r.detail.join(" · ")}</span> : null}
                    {!r.enabled && <span className="ml-1.5 rounded-full bg-fill px-2 py-0.5 align-middle text-[12px] font-semibold text-muted">Paused</span>}
                  </div>
                  <div className="text-[14px] text-ink-2">
                    {r.buildings ? r.buildings.join(", ") : "All buildings"} · {r.schedule} · covers {r.covers.charAt(0).toLowerCase() + r.covers.slice(1)}
                  </div>
                  <div className="text-[14px] text-ink-2">To: {r.recipients.join(", ") || "nobody"}</div>
                  <div className="mt-0.5 text-[13px] text-muted">
                    {r.nextRunAt ? `Next: ${when(r.nextRunAt, timeZone)}` : "Not scheduled while paused"}
                    {r.lastRunAt && ` · Last: ${when(r.lastRunAt, timeZone)} ${r.lastStatus === "sent" ? "(sent)" : r.lastStatus === "stopped" ? "(stopped)" : "(didn't send)"}`}
                  </div>
                  {r.lastError && <div className="mt-1 text-[13px] text-critical">{r.lastError}</div>}
                </div>
                <div className="flex basis-full flex-wrap items-center gap-2 pl-14">
                  <ScheduleEmailButton
                    label="Edit"
                    values={{ id: r.id, report: r.edit.report === "position_days" ? "position_days" : r.edit.report, reportName: r.report, params: r.edit.params as Record<string, unknown>, summary: [["Buildings", r.buildings ? r.buildings.join(", ") : "All buildings"], ...r.detail.map((d) => ["", d] as [string, string])], frequency: r.edit.frequency, weekday: r.edit.weekday, dayOfMonth: r.edit.dayOfMonth, hour: r.edit.hour, range: r.edit.range, rangeDays: r.edit.rangeDays, recipients: r.edit.recipients }}
                    emailReady={emailReady}
                    anyAddress={anyAddress}
                    showsPay={r.reportKey === "cost" || (r.reportKey === "trends" && payView)}
                  />
                  <ActionButton action={toggleReportSubscriptionAction} label={r.enabled ? "Pause" : "Resume"} variant="outline" hidden={{ id: r.id, enabled: String(!r.enabled) }} />
                  <ActionButton action={deleteReportSubscriptionAction} label="Delete" pendingLabel="Deleting…" variant="quiet" hidden={{ id: r.id }} />
                  <ActionButton action={sendReportNowAction} label="Send one now" pendingLabel="Sending…" variant="outline" hidden={{ id: r.id }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
