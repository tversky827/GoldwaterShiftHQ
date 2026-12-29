"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useState } from "react";
import { Card } from "@/components/ui/primitives";
import { STATE_CATEGORY_LABEL } from "@/lib/state-staffing";
import { cn } from "@/lib/utils";
import type { CategorySummary, StateDay, StateFacility, StateStaffingReport } from "@/server/report-state-staffing";
import { reportHref, type FilterState } from "./href";
import { Headline } from "./report-ui";

const h = (v: number, d = 0) => v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const signed = (v: number) => `${v > 0.05 ? "+" : v < -0.05 ? "−" : ""}${h(Math.abs(v))}`;
const dow = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Past days / Coming days, plus the choices for each. */
export function StateControls({ r, state }: { r: StateStaffingReport; state: FilterState }) {
  const past = r.mode === "past";
  const chip = (active: boolean, href: string, label: string) => (
    <a key={label} href={href} className={cn("rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors", active ? "border-midnight bg-midnight text-white" : "border-line bg-surface text-ink-2 hover:text-ink")}>
      {label}
    </a>
  );
  const base: FilterState = { ...state, view: "state" };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="inline-flex overflow-hidden rounded-xl border border-line bg-surface text-[14px] shadow-card" role="tablist" aria-label="Days">
        <a href={reportHref({ ...base, mode: "past", from: "", to: "" })} className={cn("px-4 py-2 font-semibold", past ? "bg-midnight text-white" : "text-ink-2 hover:bg-fill")} aria-current={past ? "page" : undefined}>
          Past days
        </a>
        <a href={reportHref({ ...base, mode: "future", from: "", to: "", days: 14 })} className={cn("px-4 py-2 font-semibold", !past ? "bg-midnight text-white" : "text-ink-2 hover:bg-fill")} aria-current={!past ? "page" : undefined}>
          Coming days
        </a>
      </div>
      {!past && (
        <>
          <span className="text-[12px] font-semibold uppercase tracking-wide text-faint">Show</span>
          {[7, 14, 28].map((n) => chip(r.dates.length === n, reportHref({ ...base, mode: "future", days: n, basis: r.basisDays }), `Next ${n} days`))}
          <span className="ml-2 text-[12px] font-semibold uppercase tracking-wide text-faint">Census = average of last</span>
          {[7, 14, 28].map((n) => chip(r.basisDays === n, reportHref({ ...base, mode: "future", days: r.dates.length, basis: n }), `${n} days`))}
        </>
      )}
    </div>
  );
}

type Pick = { f: StateFacility; d: StateDay };

export function StateView({ r }: { r: StateStaffingReport }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const past = r.mode === "past";
  const withData = r.facilities.filter((f) => f.summary.days > 0);
  const shortBuildings = withData.filter((f) => f.summary.daysShort > 0);
  const fineRisk = withData.filter((f) => f.summary.total.fineRisk || f.summary.licensed.fineRisk || f.summary.rn.fineRisk);
  const dayCount = withData.reduce((a, f) => a + f.summary.days, 0);
  const shortDays = withData.reduce((a, f) => a + f.summary.daysShort, 0);
  const missing = withData.reduce((a, f) => a + f.summary.total.missing, 0);
  // Leave out leading days that no building has data for (e.g. before punches were first imported).
  const firstData = r.dates.findIndex((_, i) => r.facilities.some((f) => f.days[i]?.status !== "nodata"));
  const skip = past && firstData > 0 ? firstData : 0;
  const dates = r.dates.slice(skip);

  return (
    <div className="space-y-6">
      <Headline
        items={[
          { label: past ? "Building-days short" : "Projected short", value: `${h(shortDays)} of ${h(dayCount)}`, sub: `${shortBuildings.length} of ${withData.length} buildings ${past ? "fell short at least once" : "will fall short at least once"}`, tone: shortDays ? "over" : "ok" },
          { label: past ? "Missing direct-care hours" : "Hours still needed", value: `${h(missing)} h`, sub: past ? "On the days that fell short (total requirement)" : "With today\u2019s schedule, before open slots are filled", tone: missing ? "over" : "ok" },
          { label: "More than 10% short", value: h(fineRisk.length), sub: fineRisk.length ? fineRisk.map((f) => f.code).join(", ") : past ? "No building is past the 10% line" : "None projected past the 10% line", tone: fineRisk.length ? "over" : "ok" },
        ]}
      />

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse text-[14px]">
            <thead>
              <tr className="border-b border-line text-[12px] font-medium uppercase tracking-wide text-faint">
                <th className="px-6 py-3 text-left font-medium">Building</th>
                <th className="px-3 py-3 text-center font-medium">Days short</th>
                <th className="px-3 py-3 text-center font-medium">Hours per resident</th>
                <th className="px-3 py-3 text-center font-medium">Total hours</th>
                <th className="px-3 py-3 text-center font-medium">Licensed (25%)</th>
                <th className="px-3 py-3 text-center font-medium">RN (10%)</th>
              </tr>
            </thead>
            <tbody>
              {r.facilities.map((f) => (
                <tr key={f.id} className="border-b border-line/70 last:border-0">
                  <td className="px-6 py-2.5 font-semibold text-ink">{f.name}</td>
                  <td className="tabular px-3 py-2.5 text-center">{f.summary.days ? <span className={cn("font-bold", f.summary.daysShort ? "text-critical" : "text-positive")}>{`${f.summary.daysShort} of ${f.summary.days}`}</span> : <span className="text-faint">No data</span>}</td>
                  <td className="tabular px-3 py-2.5 text-center">{f.summary.avgHprd === null ? "—" : <span title="Counted hours ÷ residents, vs required">{`${h(f.summary.avgHprd, 2)} vs ${h(f.summary.avgRequiredHprd ?? 0, 2)}`}</span>}</td>
                  <Check s={f.summary.total} has={!!f.summary.days} />
                  <Check s={f.summary.licensed} has={!!f.summary.days} />
                  <Check s={f.summary.rn} has={!!f.summary.days} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <section>
        <h2 className="text-[13px] font-bold uppercase tracking-wide text-accent">{past ? "Day by day" : "Coming days"}</h2>
        <p className="mt-0.5 text-[13px] text-muted">
          {skip > 0 && <>Starts {md(dates[0] ?? r.to)}: no building has a census and punches before then. </>}
          Each box is counted hours minus required hours for that building and day. <b className="text-critical">Red</b> = short; <b className="text-positive">green</b> = met. A red <b>L</b> or <b>RN</b> means the licensed-nurse (25%) or RN (10%) share was short{past ? "" : "; “if filled” is the result once every open slot is filled"}. Tap a day for the breakdown.
        </p>
        <Card className="mt-3 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wide text-faint">
                  <th className="sticky left-0 z-10 min-w-[170px] bg-surface px-4 py-2 text-left font-medium">Building</th>
                  {dates.map((d) => (
                    <th key={d} className="min-w-[66px] border-l border-line/60 px-1 py-2 text-center font-medium">
                      <div>{dow(d)}</div>
                      <div className="text-[12px] font-semibold normal-case text-ink-2">{md(d)}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.facilities.map((f) => (
                  <tr key={f.id} className="border-b border-line/70 last:border-0">
                    <td className="sticky left-0 z-10 bg-surface px-4 py-2 font-semibold text-ink">
                      {f.name}
                      <div className="text-[11px] font-medium text-faint">{f.code}</div>
                    </td>
                    {f.days.slice(skip).map((d) => (
                      <DayCell key={d.date} d={d} past={past} onClick={() => setPick({ f, d })} />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </section>

      {(r.notCounted.length > 0 || r.assumedSkilledDays > 0) && (
        <Card className="space-y-2 px-5 py-4 text-[13px] text-ink-2">
          {r.assumedSkilledDays > 0 && (
            <p>
              <b>{r.assumedSkilledDays}</b> census {r.assumedSkilledDays === 1 ? "day had" : "days had"} no Medicare / insurance counts, so every resident was counted as skilled (3.8 hours, the stricter reading).
            </p>
          )}
          {r.notCounted.length > 0 && (
            <p>
              <b>Not counted</b> (check these are right in{" "}
              <a href="/settings/classifications" className="font-semibold text-accent underline">
                Settings → Classifications
              </a>
              ): {r.notCounted.map((j) => `${j.job} (${h(j.hours)} h)`).join(", ")}.
            </p>
          )}
        </Card>
      )}

      <p className="text-[12px] leading-relaxed text-faint">
        Illinois minimum staffing (210 ILCS 45/3-202.05; 77 Ill. Adm. Code 300.1230): 3.8 hours of direct care per skilled resident and 2.5 per intermediate resident each day, at least 25% of it by licensed nurses (RN or LPN) and at least 10% by RNs. Skilled = straight Medicare A residents (the census&rsquo;s MCR column); everyone else in house is intermediate. Counted: RNs, LPNs, CNAs and other direct-care staff in full, the Director of Nursing at 50% and social services / activities directors at 30% (each job type&rsquo;s setting is in Settings → Classifications). Agency (Clipboard) shifts count.{" "}
        {past
          ? "Hours are clocked hours from Attendance on Demand (staff clock out for meals, so meals are already left out). Days without a census or without imported punches are grey and not counted. "
          : `Coming days use each building\u2019s average census over its last ${r.basisDays} census days, the filled schedule slots (staff, agency and fill-ins) at their paid hours less ${r.mealMinutes} minutes for meals on shifts of 6 hours or more, and the job types that aren\u2019t on the schedule (DON, therapy, social services\u2026) at their average for that weekday over the last 4 weeks. `}
        The state judges each quarter and only fines a category that&rsquo;s more than 10% short, counting only the days that fell short; that&rsquo;s the % shown above. This is an estimate to act on early; the state uses your payroll-based journal (PBJ) and self-reported census.
      </p>

      <Detail pick={pick} past={past} onClose={() => setPick(null)} />
    </div>
  );
}

function Check({ s, has }: { s: CategorySummary; has: boolean }) {
  if (!has) return <td className="px-3 py-2.5 text-center text-faint">—</td>;
  if (!s.daysShort)
    return (
      <td className="px-3 py-2.5 text-center">
        <span className="font-semibold text-positive">Met every day</span>
      </td>
    );
  return (
    <td className="px-3 py-2.5 text-center">
      <div className={cn("-mx-2 rounded-lg px-2 py-1.5 leading-tight", s.fineRisk ? "bg-critical-soft text-critical" : "bg-caution-soft text-caution")}>
        <div className="tabular text-[14px] font-bold">{s.fineRisk ? `${h(s.deviation ?? 0, 1)}% short · fine risk` : `${h(s.deviation ?? 0, 1)}% short · within 10%`}</div>
        <div className="tabular mt-0.5 text-[11px] font-medium opacity-80">
          {s.daysShort} {s.daysShort === 1 ? "day" : "days"} · {h(s.missing)} h missing
        </div>
      </div>
    </td>
  );
}

function DayCell({ d, past, onClick }: { d: StateDay; past: boolean; onClick: () => void }) {
  if (d.status === "nodata")
    return (
      <td className="h-14 border-l border-line/60 bg-fill/50 px-1 text-center text-[11px] text-faint" title={d.note}>
        —
      </td>
    );
  const gap = d.actual.total - d.required;
  const filled = d.ifFilled ? d.ifFilled.total - d.required : null;
  return (
    <td onClick={onClick} className={cn("tabular h-14 cursor-pointer border-l border-line/60 px-1 text-center align-middle hover:shadow-[inset_0_0_0_2px_var(--color-accent)]", d.status === "short" ? "bg-critical-soft" : "bg-positive-soft/60")}>
      <div className={cn("text-[15px] font-bold leading-tight", d.short.total > 0 ? "text-critical" : "text-positive")}>{signed(gap)}</div>
      <div className="mt-0.5 flex items-center justify-center gap-1 text-[10px] font-bold">
        {d.short.licensed > 0 && <span className="rounded bg-critical px-1 text-white">L</span>}
        {d.short.rn > 0 && <span className="rounded bg-critical px-1 text-white">RN</span>}
      </div>
      {!past && filled !== null && filled !== gap && <div className={cn("text-[10px] font-semibold leading-tight", filled < 0 ? "text-critical" : "text-positive")}>if filled {signed(filled)}</div>}
    </td>
  );
}

function Detail({ pick, past, onClose }: { pick: Pick | null; past: boolean; onClose: () => void }) {
  const d = pick?.d;
  const row = (label: string, req: number, act: number, filled?: number) => (
    <tr className="border-b border-line/70">
      <td className="py-2 pr-3 font-medium">{label}</td>
      <td className="tabular px-2 py-2 text-right">{h(req, 1)}</td>
      <td className="tabular px-2 py-2 text-right font-semibold">{h(act, 1)}</td>
      <td className={cn("tabular px-2 py-2 text-right font-bold", act + 1e-9 < req ? "text-critical" : "text-positive")}>{signed(act - req)}</td>
      {filled !== undefined && <td className={cn("tabular px-2 py-2 text-right", filled + 1e-9 < req ? "text-critical" : "text-positive")}>{signed(filled - req)}</td>}
    </tr>
  );
  const SOURCE: Record<string, string> = { scheduled: "On the schedule", agency: "Agency", open: "Open slot (not filled yet)", average: "Usual for this weekday" };
  return (
    <Dialog.Root open={!!pick} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(760px,94vw)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
          {pick && d && (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Dialog.Title className="text-[22px] font-extrabold tracking-tight">{pick.f.name}</Dialog.Title>
                  <Dialog.Description className="mt-0.5 text-[14px] text-muted">
                    {longDay(d.date)}
                    {past ? "" : " · projected"}
                  </Dialog.Description>
                </div>
                <Dialog.Close className="rounded-full p-1.5 text-muted hover:bg-fill" aria-label="Close">
                  <X className="size-5" />
                </Dialog.Close>
              </div>
              <div className="mt-4 rounded-2xl bg-fill px-4 py-3 text-[14px] text-ink-2">
                <b>{h(d.residents, past ? 0 : 1)}</b> residents{past ? "" : " (recent average)"}: <b>{h(d.skilled, past ? 0 : 1)}</b> skilled × 3.8 h + <b>{h(d.intermediate, past ? 0 : 1)}</b> intermediate × 2.5 h = <b>{h(d.required, 1)} h</b> required
                {d.assumedSkilled && <span className="text-caution"> (no Medicare count in the census: all counted as skilled)</span>}
                {d.hprd !== null && (
                  <>
                    {" "}
                    · <b>{h(d.hprd, 2)}</b> counted hours per resident
                  </>
                )}
              </div>
              <table className="mt-4 w-full border-collapse text-[14px]">
                <thead>
                  <tr className="border-b border-line-strong text-[12px] font-medium uppercase tracking-wide text-faint">
                    <th className="py-2 pr-3 text-left font-medium">Check</th>
                    <th className="px-2 py-2 text-right font-medium">Required h</th>
                    <th className="px-2 py-2 text-right font-medium">{past ? "Counted h" : "Scheduled h"}</th>
                    <th className="px-2 py-2 text-right font-medium">Over / short</th>
                    {!past && <th className="px-2 py-2 text-right font-medium">If all filled</th>}
                  </tr>
                </thead>
                <tbody>
                  {row("Total direct care", d.required, d.actual.total, d.ifFilled?.total)}
                  {row("Licensed nurses (25%)", d.licensedRequired, d.actual.licensed, d.ifFilled?.licensed)}
                  {row("RNs (10%)", d.rnRequired, d.actual.rn, d.ifFilled?.rn)}
                </tbody>
              </table>
              <h3 className="mt-6 text-[13px] font-bold uppercase tracking-wide text-accent">Where the hours come from</h3>
              <table className="mt-2 w-full border-collapse text-[14px]">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium uppercase tracking-wide text-faint">
                    <th className="py-2 pr-3 text-left font-medium">Job</th>
                    <th className="px-2 py-2 text-left font-medium">Counts as</th>
                    {!past && <th className="px-2 py-2 text-left font-medium">From</th>}
                    <th className="px-2 py-2 text-right font-medium">Hours</th>
                    <th className="px-2 py-2 text-right font-medium">Counted</th>
                  </tr>
                </thead>
                <tbody>
                  {d.jobs.map((j) => (
                    <tr key={`${j.job}|${j.source ?? ""}`} className={cn("border-b border-line/60", j.counted === 0 && "text-faint", j.source === "open" && "italic text-muted")}>
                      <td className="py-1.5 pr-3">{j.job}</td>
                      <td className="px-2 py-1.5 text-[13px]">{STATE_CATEGORY_LABEL[j.category]}</td>
                      {!past && <td className="px-2 py-1.5 text-[13px]">{SOURCE[j.source ?? ""] ?? ""}</td>}
                      <td className="tabular px-2 py-1.5 text-right">{h(j.hours, 1)}</td>
                      <td className="tabular px-2 py-1.5 text-right font-semibold">{h(j.counted, 1)}</td>
                    </tr>
                  ))}
                  {!d.jobs.length && (
                    <tr>
                      <td colSpan={5} className="py-3 text-muted">
                        No hours.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
